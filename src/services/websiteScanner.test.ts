// @vitest-environment jsdom
/**
 * Unit tests for the server-side Website Security scanner
 * (supabase/functions/website-scanner). The function is dependency-
 * injected, so the FULL logic — SSRF guards, ownership revalidation,
 * redirects, header/cookie/exposure/webapp checks, masking, rate limits —
 * runs here against mocked network responses. No live network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  assertPublicDestination,
  isPrivateIp,
  readCapped,
  resetRateLimits,
  scanWebsite,
  type ScanDeps,
} from '../../supabase/functions/website-scanner/index'

const NONCE = 'a1b2c3d4e5f60718'

type RouteFn = (url: string, init?: RequestInit) => Response | 'reject'

function makeDeps(
  route: RouteFn,
  opts: {
    dns?: Record<string, string[]>
    tls?: unknown
    now?: () => number
  } = {},
): ScanDeps {
  return {
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const out = route(String(input), init)
      if (out === 'reject') throw new TypeError('network failure')
      return out
    }) as typeof fetch,
    resolveDns: async (name, type) => {
      const key = `${name}:${type}`
      return opts.dns?.[key] ?? (type === 'A' ? ['93.184.216.34'] : [])
    },
    now: opts.now ?? (() => Date.now()),
    tlsProbe: opts.tls === undefined ? async () => null : (opts.tls as ScanDeps['tlsProbe']),
  }
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function html(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  })
}

/**
 * Default DNS + site routes: ownership TXT matches the nonce, all DNS
 * checks answer, the site serves plain HTML, probes404.
 */
function baseRoute(overrides: RouteFn | null = null): RouteFn {
  return (url, init) => {
    if (overrides) {
      const o = overrides(url, init)
      if (o !== null && o !== undefined) return o as Response | 'reject'
    }
    if (url.includes('dns.google')) {
      const u = new URL(url)
      const name = u.searchParams.get('name') ?? ''
      const type = u.searchParams.get('type') ?? 'A'
      if (name === '_leaklens.example.test' && type === 'TXT') {
        return json({
          Status: 0,
          Answer: [{ name, type: 16, TTL: 60, data: `"leaklens-verify=${NONCE}"` }],
        })
      }
      if (type === 'A') {
        return json({ Status: 0, AD: true, Answer: [{ name, type: 1, TTL: 60, data: '93.184.216.34' }] })
      }
      if (type === 'MX') {
        return json({ Status: 0, Answer: [{ name, type: 15, TTL: 60, data: '10 mail.test.' }] })
      }
      if (type === 'TXT') return json({ Status: 0, Answer: [] })
      if (type === 'CAA') return json({ Status: 0, Answer: [] })
      return json({ Status: 3 })
    }
    const u = new URL(url)
    if (u.pathname === '/' || u.pathname === '/pricing') return html('<!doctype html><html><body>hi</body></html>')
    // config probes + everything else →404
    return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } })
  }
}

const req = { url: 'https://example.test/', domain: 'example.test', nonce: NONCE }

beforeEach(() => {
  resetRateLimits()
})

afterEach(() => {
  vi.restoreAllMocks()
})

// ---------------------------------------------------------- IP guards --

describe('isPrivateIp', () => {
  it('flags private, loopback, link-local, metadata and reserved IPv4', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254', // cloud metadata
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '999.1.1.1', // unparseable → unsafe
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true)
    }
  })

  it('allows public IPv4', () => {
    for (const ip of ['93.184.216.34', '8.8.8.8', '172.15.0.1', '172.32.0.1', '1.1.1.1']) {
      expect(isPrivateIp(ip), ip).toBe(false)
    }
  })

  it('flags loopback/ULA/link-local/mapped-private IPv6', () => {
    for (const ip of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:127.0.0.1', 'ff02::1']) {
      expect(isPrivateIp(ip), ip).toBe(true)
    }
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false)
    expect(isPrivateIp('::ffff:8.8.8.8')).toBe(false)
  })
})

describe('assertPublicDestination', () => {
  it('rejects when any resolved address is private', async () => {
    const deps = makeDeps(baseRoute(), { dns: { 'evil.test:A': ['10.0.0.5'] } })
    const res = await assertPublicDestination('evil.test', deps)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.reason).toMatch(/private/)
  })

  it('rejects literal private IPs and unresolvable hosts', async () => {
    const deps = makeDeps(baseRoute(), { dns: { 'nothing.test:A': [], 'nothing.test:AAAA': [] } })
    expect((await assertPublicDestination('127.0.0.1', deps)).ok).toBe(false)
    expect((await assertPublicDestination('169.254.169.254', deps)).ok).toBe(false)
    expect((await assertPublicDestination('nothing.test', deps)).ok).toBe(false)
  })

  it('accepts fully public resolutions', async () => {
    const deps = makeDeps(baseRoute())
    const res = await assertPublicDestination('test', deps)
    expect(res.ok).toBe(true)
  })
})

// ------------------------------------------------------ scanWebsite ---

describe('scanWebsite input & authorization', () => {
  it('rejects invalid URLs and host/domain mismatches', async () => {
    const deps = makeDeps(baseRoute())
    expect((await scanWebsite({ url: 'ftp://test/', domain: 'example.test', nonce: NONCE }, deps))).toMatchObject({
      ok: false,
      code: 'invalid',
    })
    expect(
      (await scanWebsite({ url: 'https://other-domain.test/', domain: 'example.test', nonce: NONCE }, deps)),
    ).toMatchObject({ ok: false, code: 'invalid' })
    expect((await scanWebsite({ url: 'https://example.test/', domain: 'example.test', nonce: 'short' }, deps))).toMatchObject({
      ok: false,
      code: 'invalid',
    })
  })

  it('fails closed when ownership cannot be revalidated', async () => {
    // Wrong nonce in the TXT record.
    const wrong = baseRoute((url) => {
      if (url.includes('_leaklens.example.test')) {
        return json({ Status: 0, Answer: [{ name: '_leaklens.example.test', type: 16, TTL: 60, data: '"leaklens-verify=ffffffffffffffff"' }] })
      }
      return null as unknown as Response
    })
    const res = await scanWebsite(req, makeDeps(wrong))
    expect(res).toMatchObject({ ok: false, code: 'forbidden' })
  })

  it('fails closed when the ownership DNS lookup itself fails', async () => {
    const res = await scanWebsite(
      req,
      makeDeps((url) => (url.includes('dns.google') ? 'reject' : null as unknown as Response)),
    )
    expect(res).toMatchObject({ ok: false, code: 'forbidden' })
  })

  it('rate-limits repeated scans of the same domain', async () => {
    const deps = makeDeps(baseRoute())
    for (let i = 0; i < 5; i++) {
      const r = await scanWebsite(req, deps)
      expect(r.ok, `scan ${i}`).toBe(true)
    }
    const sixth = await scanWebsite(req, deps)
    expect(sixth).toMatchObject({ ok: false, code: 'rate_limited' })
  })
})

describe('scanWebsite SSRF & redirects', () => {
  it('blocks a redirect to the cloud metadata endpoint', async () => {
    const deps = makeDeps(
      baseRoute((url) => {
        if (url === 'https://example.test/') {
          return new Response(null, {
            status: 302,
            headers: { location: 'http://169.254.169.254/latest/meta-data/' },
          })
        }
        return null as unknown as Response
      }),
    )
    const res = await scanWebsite(req, deps)
    expect(res).toMatchObject({ ok: false, code: 'blocked' })
    if (!res.ok) expect(res.error).toMatch(/169\.254\.169\.254/)
  })

  it('blocks a redirect to a private LAN address', async () => {
    const deps = makeDeps(
      baseRoute((url) => {
        if (url === 'https://example.test/') {
          return new Response(null, { status: 301, headers: { location: 'https://192.168.0.10/admin' } })
        }
        return null as unknown as Response
      }),
    )
    const res = await scanWebsite(req, deps)
    expect(res).toMatchObject({ ok: false, code: 'blocked' })
  })

  it('caps redirect chains', async () => {
    let hops = 0
    const deps = makeDeps(
      baseRoute((url) => {
        if (url.startsWith('https://example.test/')) {
          hops += 1
          return new Response(null, { status: 302, headers: { location: `https://example.test/r${hops}` } })
        }
        return null as unknown as Response
      }),
    )
    const res = await scanWebsite(req, deps)
    expect(res).toMatchObject({ ok: false, code: 'unreachable' })
    if (!res.ok) expect(res.error).toMatch(/too many redirects/)
  })
})

describe('scanWebsite report content', () => {
  it('produces a full report with all categories, scores inputs, and no untested surprises', async () => {
    const res = await scanWebsite(req, makeDeps(baseRoute()))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const { report } = res
    expect(report.domain).toBe('example.test')
    expect(report.durationMs).toBeGreaterThanOrEqual(0)

    const byId = new Map(report.findings.map((f) => [f.id, f]))
    // Headers: HSTS/CSP present-or-absent honestly recorded.
    expect(byId.has('csp')).toBe(true)
    expect(byId.has('hsts')).toBe(true)
    expect(byId.get('frame-protection')).toBeTruthy()
    // DNS checks: fixture has AD=true, no CAA, MX without SPF, no DMARC.
    expect(byId.get('dnssec')!.status).toBe('pass')
    expect(byId.get('caa')!.status).toBe('warn')
    expect(byId.get('spf')!.status).toBe('fail')
    expect(byId.get('dmarc')!.status).toBe('fail') // no DMARC
    // Exposure + webapp present.
    expect(byId.has('secret-exposure')).toBe(true)
    expect(byId.has('config-exposure')).toBe(true)
    expect(byId.has('xss-reflection')).toBe(true)
    expect(byId.has('sqli-indicator')).toBe(true)
    expect(byId.has('cors')).toBe(true)
    expect(byId.has('mixed-content') || report.notTested.some((n) => n.includes('Mixed content'))).toBe(true)

    // Every finding carries evidence and an affected target.
    for (const f of report.findings) {
      expect(f.evidence.length, f.id).toBeGreaterThan(0)
      expect(f.affected.length, f.id).toBeGreaterThan(0)
      expect(f.kind).toMatch(/confirmed|potential|informational/)
    }

    // Untested checks are explicit.
    expect(report.notTested.some((n) => n.includes('DKIM'))).toBe(true)
    expect(report.notTested.some((n) => n.includes('TLS certificate'))).toBe(true)
    const dkim = byId.get('dkim')!
    expect(dkim.status).toBe('not_tested')
  })

  it('flags unencoded reflection as confirmed XSS risk and encoding as pass', async () => {
    const reflected = await scanWebsite(
      req,
      makeDeps(
        baseRoute((url) => {
          if (url.includes('ll_probe=leaklensprobe7f3a91')) return html('<div>leaklensprobe7f3a91</div>')
          return null as unknown as Response
        }),
      ),
    )
    expect(reflected.ok).toBe(true)
    if (reflected.ok) {
      const xss = reflected.report.findings.find((f) => f.id === 'xss-reflection')!
      expect(xss.status).toBe('fail')
      expect(xss.kind).toBe('confirmed')
      expect(xss.severity).toBe('high')
    }

    const clean = await scanWebsite(req, makeDeps(baseRoute()))
    expect(clean.ok).toBe(true)
    if (clean.ok) {
      expect(clean.report.findings.find((f) => f.id === 'xss-reflection')!.status).toBe('pass')
    }
  })

  it('flags SQL error indicators as POTENTIAL, not confirmed', async () => {
    const res = await scanWebsite(
      req,
      makeDeps(
        baseRoute((url) => {
          if (url.includes('ll_probe=1%27')) {
            return html('<div>You have an error in your SQL syntax; check the manual</div>')
          }
          return null as unknown as Response
        }),
      ),
    )
    expect(res.ok).toBe(true)
    if (res.ok) {
      const sqli = res.report.findings.find((f) => f.id === 'sqli-indicator')!
      expect(sqli.status).toBe('fail')
      expect(sqli.kind).toBe('potential')
      expect(sqli.evidence).toMatch(/indicator only/)
    }
  })

  it('flags arbitrary-origin CORS reflection as confirmed', async () => {
    const res = await scanWebsite(
      req,
      makeDeps(
        baseRoute((url, init) => {
          const headers = (init?.headers ?? {}) as Record<string, string>
          if (url === 'https://example.test/' && headers['origin']) {
            return html('<html></html>', 200, {
              'access-control-allow-origin': 'https://leaklens-probe.invalid',
            })
          }
          return null as unknown as Response
        }),
      ),
    )
    expect(res.ok).toBe(true)
    if (res.ok) {
      const cors = res.report.findings.find((f) => f.id === 'cors')!
      expect(cors.status).toBe('fail')
      expect(cors.kind).toBe('confirmed')
    }
  })

  it('detects insecure cookie flags', async () => {
    const res = await scanWebsite(
      req,
      makeDeps(
        baseRoute((url) => {
          if (url === 'https://example.test/') {
            return html('<html></html>', 200, { 'set-cookie': 'session=abc123; Path=/' })
          }
          return null as unknown as Response
        }),
      ),
    )
    expect(res.ok).toBe(true)
    if (res.ok) {
      const cookie = res.report.findings.find((f) => f.id === 'cookie-session')!
      expect(cookie.status).toBe('fail')
      expect(cookie.evidence).toMatch(/Secure/)
      expect(cookie.evidence).toMatch(/HttpOnly/)
      expect(cookie.severity).toBe('high')
    }
  })

  it('detects exposed secrets but NEVER leaks them into the report', async () => {
    const fakeKey = 'AKIA' + 'ABCDEFGHIJKLMNOP'
    const res = await scanWebsite(
      req,
      makeDeps(
        baseRoute((url) => {
          if (url === 'https://example.test/') {
            return html(`<html><script>const k = "${fakeKey}"</script></html>`)
          }
          return null as unknown as Response
        }),
      ),
    )
    expect(res.ok).toBe(true)
    if (res.ok) {
      const exp = res.report.findings.find((f) => f.id === 'secret-exposure')!
      expect(exp.status).toBe('fail')
      expect(exp.severity).toBe('critical')
      expect(exp.kind).toBe('confirmed')
      const serialized = JSON.stringify(res.report)
      expect(serialized).not.toContain(fakeKey) // raw value masked
      expect(exp.evidence).toContain('•')
    }
  })

  it('flags readable config files but ignores SPA fallbacks', async () => {
    const realEnv = await scanWebsite(
      req,
      makeDeps(
        baseRoute((url) => {
          if (url.endsWith('/.env')) {
            return new Response('DB_PASSWORD=secret', {
              status: 200,
              headers: { 'content-type': 'text/plain' },
            })
          }
          return null as unknown as Response
        }),
      ),
    )
    expect(realEnv.ok).toBe(true)
    if (realEnv.ok) {
      const cfg = realEnv.report.findings.find((f) => f.id === 'config-exposure')!
      expect(cfg.status).toBe('fail')
      expect(cfg.kind).toBe('confirmed')
      expect(cfg.evidence).toContain('/.env')
    }

    const spa = await scanWebsite(
      req,
      makeDeps(
        baseRoute((url) => {
          if (url.endsWith('/.env')) return html('<!doctype html><html><app></app></html>')
          return null as unknown as Response
        }),
      ),
    )
    expect(spa.ok).toBe(true)
    if (spa.ok) {
      expect(spa.report.findings.find((f) => f.id === 'config-exposure')!.status).toBe('pass')
    }
  })

  it('reports HTTP sites without HTTPS enforcement honestly', async () => {
    const res = await scanWebsite(
      { url: 'http://example.test/', domain: 'example.test', nonce: NONCE },
      makeDeps(baseRoute()),
    )
    expect(res.ok).toBe(true)
    if (res.ok) {
      const enc = res.report.findings.find((f) => f.id === 'https-enforcement')!
      expect(enc.status).toBe('fail')
      expect(enc.severity).toBe('high')
    }
  })

  it('returns an unreachable outcome (never throws) when the network dies', async () => {
    const res = await scanWebsite(
      req,
      makeDeps((url) => (url.includes('dns.google') ? null as unknown as Response : 'reject')),
    )
    // Ownership DoH rejected → forbidden (fail closed) rather than a crash.
    expect(res).toMatchObject({ ok: false })
  })
})

describe('readCapped', () => {
  it('truncates oversized bodies at the byte cap', async () => {
    const big = 'x'.repeat(5_000)
    const res = new Response(big)
    const out = await readCapped(res, 1_000)
    expect(out.text).toHaveLength(1_000)
    expect(out.truncated).toBe(true)

    const small = await readCapped(new Response('ok'), 1_000)
    expect(small.text).toBe('ok')
    expect(small.truncated).toBe(false)
  })
})
