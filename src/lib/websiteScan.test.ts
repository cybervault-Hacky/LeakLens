// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PENDING_VERIFICATION_KEY,
  VERIFICATION_PREFIX,
  createVerificationNonce,
  dohQuery,
  getPendingVerification,
  getVerifiedSite,
  parseWebsiteUrl,
  runWebsiteScan,
  setPendingVerification,
  setVerifiedSite,
  verificationRecordName,
  verifyDomainOwnership,
  type DnsResponse,
} from './websiteScan'

// --------------------------------------------------------------- helpers --

type Route = (url: string) => DnsResponse | 'opaque' | 'reject'

function installFetch(route: Route) {
  const mock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const out = route(url)
    if (out === 'reject') throw new TypeError('network error')
    if (out === 'opaque') return { ok: true, status: 0 } // no-cors probe
    return { ok: true, status: 200, json: async () => out }
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

function dnsUrl(params: Record<string, string>): string {
  return `https://dns.google/resolve?${new URLSearchParams(params).toString()}`
}

/** Route DNS queries by name+type; everything else is an opaque probe. */
function dnsRoute(records: Record<string, DnsResponse>): Route {
  return (url) => {
    if (url.includes('no-cors') || !url.includes('dns.google') && !url.includes('cloudflare-dns')) {
      return 'opaque'
    }
    const u = new URL(url)
    const name = (u.searchParams.get('name') ?? '').replace(/\.$/, '')
    const type = u.searchParams.get('type') ?? 'A'
    const key = `${name}:${type}`
    if (records[key]) return records[key]!
    return { Status: 3 } // NXDOMAIN default
  }
}

const OK = (extra: Partial<DnsResponse> = {}): DnsResponse => ({ Status: 0, ...extra })

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// ----------------------------------------------------------------- URLs --

describe('parseWebsiteUrl', () => {
  it('accepts a full https URL and extracts the domain', () => {
    const r = parseWebsiteUrl('https://www.Example.com/path?q=1')
    expect(r).toMatchObject({ ok: true, domain: 'www.example.com' })
    if (r.ok) expect(r.url).toContain('https://www.example.com/')
  })

  it('prepends https:// when the scheme is missing', () => {
    const r = parseWebsiteUrl('example.com')
    expect(r).toMatchObject({ ok: true, url: 'https://example.com/', domain: 'example.com' })
  })

  it('allows http:// (reported later by the HTTPS check)', () => {
    const r = parseWebsiteUrl('http://example.com')
    expect(r).toMatchObject({ ok: true, domain: 'example.com' })
    if (r.ok) expect(r.url.startsWith('http://')).toBe(true)
  })

  it('rejects empty, garbage, non-http schemes, and dotless hosts', () => {
    expect(parseWebsiteUrl('')).toMatchObject({ ok: false })
    expect(parseWebsiteUrl('   ')).toMatchObject({ ok: false })
    expect(parseWebsiteUrl('not a url??')).toMatchObject({ ok: false })
    expect(parseWebsiteUrl('ftp://example.com')).toMatchObject({ ok: false })
    expect(parseWebsiteUrl('localhost:3000')).toMatchObject({ ok: false })
    expect(parseWebsiteUrl('hello')).toMatchObject({ ok: false })
  })
})

// ------------------------------------------------------- ownership proof --

describe('ownership verification', () => {
  it('creates a hex nonce and the standard record name', () => {
    const nonce = createVerificationNonce()
    expect(nonce).toMatch(/^[0-9a-f]{32}$/)
    expect(createVerificationNonce()).not.toBe(nonce)
    expect(verificationRecordName('example.com')).toBe('_leaklens.example.com')
    expect(VERIFICATION_PREFIX).toBe('leaklens-verify=')
  })

  it('verifies when the TXT record contains the nonce (quoted or plain)', async () => {
    const nonce = 'abc123'
    installFetch(
      dnsRoute({
        [`_leaklens.example.com:TXT`]: OK({
          Answer: [{ name: '_leaklens.example.com.', type: 16, TTL: 60, data: `"${VERIFICATION_PREFIX}${nonce}"` }],
        }),
      }),
    )
    await expect(verifyDomainOwnership('example.com', nonce)).resolves.toEqual({ verified: true })
  })

  it('fails when the record is missing or the nonce differs', async () => {
    installFetch(
      dnsRoute({
        [`_leaklens.example.com:TXT`]: OK({
          Answer: [{ name: 'x', type: 16, TTL: 60, data: 'leaklens-verify=other' }],
        }),
      }),
    )
    await expect(verifyDomainOwnership('example.com', 'abc')).resolves.toEqual({ verified: false })

    installFetch(dnsRoute({})) // NXDOMAIN everywhere
    await expect(verifyDomainOwnership('example.com', 'abc')).resolves.toEqual({ verified: false })
  })

  it('surfaces a real error when DNS is unreachable', async () => {
    installFetch(() => 'reject')
    const res = await verifyDomainOwnership('example.com', 'abc')
    expect(res.verified).toBe(false)
    expect(res.error).toBeTruthy()
  })

  it('persists pending and verified records per domain', () => {
    setPendingVerification('example.com', 'nonce-1')
    expect(getPendingVerification('example.com')).toBe('nonce-1')
    expect(getPendingVerification('other.com')).toBeNull()

    setVerifiedSite('example.com', 'nonce-1')
    expect(getVerifiedSite('example.com')).toBe('nonce-1')
    expect(getPendingVerification('example.com')).toBeNull() // moved to verified
    expect(window.localStorage.getItem(PENDING_VERIFICATION_KEY)).toBeTruthy()
  })
})

// ------------------------------------------------------------------ DoH --

describe('dohQuery', () => {
  it('uses Google first', async () => {
    const mock = installFetch(dnsRoute({ 'example.com:A': OK({ AD: true }) }))
    const res = await dohQuery('example.com', 'A', { dnssec: true })
    expect(res.AD).toBe(true)
    expect(String(mock.mock.calls[0]![0])).toContain('dns.google')
    const called = String(mock.mock.calls[0]![0])
    expect(called).toContain('do=1') // AD is meaningless without DO
  })

  it('falls back to Cloudflare when Google is unreachable', async () => {
    const mock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('dns.google')) throw new TypeError('blocked')
      return { ok: true, status: 200, json: async () => OK() }
    })
    vi.stubGlobal('fetch', mock)
    const res = await dohQuery('example.com', 'TXT')
    expect(res.Status).toBe(0)
    expect(String(mock.mock.calls[1]![0])).toContain('cloudflare-dns.com')
  })

  it('throws when both resolvers fail', async () => {
    installFetch(() => 'reject')
    await expect(dohQuery('example.com', 'A')).rejects.toThrow()
  })
})

// -------------------------------------------------------------- scanning --

describe('runWebsiteScan', () => {
  it('produces a fully passing report for a well-configured https site', async () => {
    installFetch(
      dnsRoute({
        'example.com:A': OK({ AD: true, Answer: [{ name: 'example.com.', type: 1, TTL: 60, data: '1.2.3.4' }] }),
        'example.com:CAA': OK({ Answer: [{ name: 'example.com.', type: 257, TTL: 60, data: '0 issue "letsencrypt.org"' }] }),
        'example.com:MX': OK({ Answer: [{ name: 'example.com.', type: 15, TTL: 60, data: '10 mail.example.com.' }] }),
        'example.com:TXT': OK({ Answer: [{ name: 'example.com.', type: 16, TTL: 60, data: '"v=spf1 -all"' }] }),
        '_dmarc.example.com:TXT': OK({ Answer: [{ name: '_dmarc.example.com.', type: 16, TTL: 60, data: '"v=DMARC1; p=reject"' }] }),
      }),
    )

    const result = await runWebsiteScan('https://example.com')
    expect(result.domain).toBe('example.com')
    expect(result.checks.map((c) => c.id)).toEqual([
      'https', 'reachability', 'dnssec', 'caa', 'mx', 'spf', 'dmarc',
    ])
    expect(result.checks.every((c) => c.status === 'pass' || c.status === 'info')).toBe(true)
    expect(result.counts).toEqual({ passed: 6, warnings: 0, failed: 0, info: 1 })
    const spf = result.checks.find((c) => c.id === 'spf')!
    expect(spf.status).toBe('pass')
    const dmarc = result.checks.find((c) => c.id === 'dmarc')!
    expect(dmarc.status).toBe('pass')
  })

  it('fails HTTPS for plain http sites and skips the probe honestly', async () => {
    installFetch(dnsRoute({}))
    const result = await runWebsiteScan('http://example.com')
    const https = result.checks.find((c) => c.id === 'https')!
    expect(https.status).toBe('fail')
    expect(https.severity).toBe('high')
    expect(https.remediation).toBeTruthy()
    const reach = result.checks.find((c) => c.id === 'reachability')!
    expect(reach.status).toBe('info')
    expect(reach.detail).toMatch(/mixed-content/)
    // https fails + DMARC fails (the mock domain has no _dmarc record).
    expect(result.counts.failed).toBe(2)
  })

  it('warns on missing DNSSEC/CAA and fails missing DMARC', async () => {
    installFetch(
      dnsRoute({
        'bare.test:A': OK({ AD: false, Answer: [{ name: 'bare.test.', type: 1, TTL: 60, data: '1.2.3.4' }] }),
        'bare.test:CAA': OK({ Answer: [] }), // exists, but no CAA records
        'bare.test:MX': OK({ Answer: [{ name: 'bare.test.', type: 15, TTL: 60, data: '10 mail.bare.test.' }] }),
        'bare.test:TXT': OK({ Answer: [] }), // SPF missing while MX exists
      }),
    )
    const result = await runWebsiteScan('https://bare.test')
    expect(result.checks.find((c) => c.id === 'dnssec')!.status).toBe('warn')
    expect(result.checks.find((c) => c.id === 'caa')!.status).toBe('warn')
    expect(result.checks.find((c) => c.id === 'spf')!.status).toBe('fail')
    expect(result.checks.find((c) => c.id === 'dmarc')!.status).toBe('fail')
    expect(result.counts).toMatchObject({ warnings: 2, failed: 2 })
  })

  it('marks SPF not-applicable when there is no mail, and p=none as a warning', async () => {
    installFetch(
      dnsRoute({
        'nomail.test:A': OK({ AD: true, Answer: [{ name: 'nomail.test.', type: 1, TTL: 60, data: '1.2.3.4' }] }),
        'nomail.test:MX': OK({ Answer: [] }),
        'nomail.test:TXT': OK({ Answer: [] }),
        '_dmarc.nomail.test:TXT': OK({ Answer: [{ name: 'x', type: 16, TTL: 60, data: '"v=DMARC1; p=none"' }] }),
      }),
    )
    const result = await runWebsiteScan('https://nomail.test')
    expect(result.checks.find((c) => c.id === 'spf')!.status).toBe('info')
    const dmarc = result.checks.find((c) => c.id === 'dmarc')!
    expect(dmarc.status).toBe('warn')
    expect(dmarc.detail).toMatch(/p=none/)
  })

  it('reports unreachable https sites as a failed probe', async () => {
    installFetch((url) => {
      if (url.includes('dns.google') || url.includes('cloudflare-dns')) return { Status: 3 }
      return 'reject' // reachability probe fails
    })
    const result = await runWebsiteScan('https://down.example')
    expect(result.checks.find((c) => c.id === 'reachability')!.status).toBe('fail')
    // DNS NXDOMAIN surfaces honestly as info, not as fake passes.
    expect(result.checks.find((c) => c.id === 'dnssec')!.status).toBe('info')
  })

  it('never rejects — total DNS outage still yields a report with real errors', async () => {
    let calls = 0
    installFetch((url) => {
      if (url.includes('dns.google') || url.includes('cloudflare-dns')) {
        calls += 1
        return 'reject'
      }
      return 'opaque'
    })
    const result = await runWebsiteScan('https://example.com')
    expect(result.checks).toHaveLength(7)
    const dnssec = result.checks.find((c) => c.id === 'dnssec')!
    expect(dnssec.status).toBe('info')
    expect(dnssec.detail).toMatch(/failed/i)
    expect(calls).toBeGreaterThan(0)
  })

  it('throws only for invalid URLs', async () => {
    await expect(runWebsiteScan('not a url??')).rejects.toThrow()
  })
})
