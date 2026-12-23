/**
 * Website Security engine — a fully independent module from the Secret
 * Scanner (src/services/secretScanner.ts). Nothing here is shared with it
 * and neither module imports the other.
 *
 * Everything runs in the browser:
 * - Ownership verification proves control of a domain by publishing a DNS
 *   TXT record; we read it back through public DNS-over-HTTPS (Google and
 *   Cloudflare JSON APIs, both CORS-enabled with `Access-Control-Allow-*: *`).
 * - The scan inspects public DNS configuration (DNSSEC, CAA, MX, SPF,
 *   DMARC) plus transport basics (HTTPS scheme, reachability probe).
 *
 * Privacy: only the target hostname is sent to public resolvers — no source
 * code, no secrets, no request bodies. Honesty: every check is derived from
 * observable public data or a real network probe; when something cannot be
 * measured from the browser, the check reports that instead of guessing.
 */

export type CheckStatus = 'pass' | 'fail' | 'warn' | 'info'
export type CheckSeverity = 'critical' | 'high' | 'medium' | 'low'

export interface WebsiteCheck {
  id: string
  title: string
  status: CheckStatus
  severity: CheckSeverity | null
  detail: string
  remediation: string | null
}

export interface WebsiteScanResult {
  url: string
  domain: string
  checks: WebsiteCheck[]
  counts: { passed: number; warnings: number; failed: number; info: number }
}

// ----------------------------------------------------------------- URLs --

export type ParseResult =
  | { ok: true; url: string; domain: string }
  | { ok: false; error: string }

export function parseWebsiteUrl(input: string): ParseResult {
  const trimmed = input.trim()
  if (!trimmed) return { ok: false, error: 'Enter a website URL to scan.' }

  const scheme = trimmed.match(/^([a-z][a-z0-9+.-]*):\/\//i)
  if (scheme && !/^https?$/i.test(scheme[1])) {
    return { ok: false, error: 'Only http(s) URLs are supported.' }
  }

  const withScheme = scheme ? trimmed : `https://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    return {
      ok: false,
      error: 'That doesn’t look like a valid URL. Example: https://example.com',
    }
  }

  const domain = parsed.hostname.toLowerCase().replace(/\.$/, '')
  if (!domain.includes('.')) {
    return { ok: false, error: 'Enter a full domain, e.g. example.com' }
  }

  return { ok: true, url: parsed.toString(), domain }
}

// ------------------------------------------------------------------ DoH --

export interface DnsAnswer {
  name: string
  type: number
  TTL: number
  data: string
}

export interface DnsResponse {
  Status: number
  AD?: boolean
  Answer?: DnsAnswer[]
}

const TXT_TYPE = 16
const CAA_TYPE = 257
const MX_TYPE = 15

/**
 * Query a public DNS-over-HTTPS resolver. Google first, Cloudflare as
 * fallback. `dnssec: true` sets the DO bit so the resolver reports the AD
 * (Authenticated Data) flag — without it, `AD: false` proves nothing.
 */
export async function dohQuery(
  name: string,
  type: string,
  opts: { dnssec?: boolean } = {},
): Promise<DnsResponse> {
  const params = new URLSearchParams({ name, type })
  if (opts.dnssec) {
    params.set('do', '1')
    params.set('cd', '0')
  }
  // Don't leak the client subnet to authoritative servers.
  params.set('edns_client_subnet', '0.0.0.0/0')

  const endpoints = [
    `https://dns.google/resolve?${params.toString()}`,
    `https://cloudflare-dns.com/dns-query?${params.toString()}`,
  ]

  let lastError: unknown = null
  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        headers: { accept: 'application/dns-json' },
        signal: AbortSignal.timeout(8_000),
      })
      // Google answers400 with an HTML page — check before parsing.
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = (await res.json()) as DnsResponse
      if (typeof json.Status !== 'number') throw new Error('Malformed DNS response')
      return json
    } catch (e) {
      lastError = e
    }
  }
  throw new Error(
    lastError instanceof Error ? lastError.message : 'DNS query failed',
  )
}

function txtStrings(resp: DnsResponse): string[] {
  return (resp.Answer ?? [])
    .filter((a) => a.type === TXT_TYPE)
    .map((a) => a.data.replace(/"/g, ''))
}

// ------------------------------------------------------- ownership proof --

export const VERIFICATION_PREFIX = 'leaklens-verify='
export const PENDING_VERIFICATION_KEY = 'leaklens.website.pending.v1'
export const VERIFIED_SITES_KEY = 'leaklens.website.verified.v1'

export function createVerificationNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function verificationRecordName(domain: string): string {
  return `_leaklens.${domain}`
}

export async function verifyDomainOwnership(
  domain: string,
  nonce: string,
): Promise<{ verified: boolean; error?: string }> {
  try {
    const resp = await dohQuery(verificationRecordName(domain), 'TXT')
    //0 = NOERROR,3 = NXDOMAIN (record simply doesn't exist yet).
    if (resp.Status !== 0 && resp.Status !== 3) {
      return { verified: false, error: `DNS lookup failed (status ${resp.Status}).` }
    }
    const expected = VERIFICATION_PREFIX + nonce
    return { verified: txtStrings(resp).some((s) => s.includes(expected)) }
  } catch (e) {
    return {
      verified: false,
      error: e instanceof Error ? e.message : 'DNS lookup failed.',
    }
  }
}

// Verification state persists per domain so a refresh mid-flow keeps the
// nonce and completed verifications are remembered (localStorage only).
interface NonceRecord {
  nonce: string
  at: string
}

function readMap(key: string): Record<string, NonceRecord> {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const out: Record<string, NonceRecord> = {}
    for (const [domain, value] of Object.entries(parsed)) {
      const v = value as Partial<NonceRecord>
      if (v && typeof v.nonce === 'string') {
        out[domain] = { nonce: v.nonce, at: typeof v.at === 'string' ? v.at : '' }
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeMap(key: string, map: Record<string, NonceRecord>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(map))
  } catch {
    // Storage unavailable — state applies for this visit only.
  }
}

export function getPendingVerification(domain: string): string | null {
  return readMap(PENDING_VERIFICATION_KEY)[domain]?.nonce ?? null
}

export function setPendingVerification(domain: string, nonce: string): void {
  const map = readMap(PENDING_VERIFICATION_KEY)
  map[domain] = { nonce, at: new Date().toISOString() }
  writeMap(PENDING_VERIFICATION_KEY, map)
}

export function getVerifiedSite(domain: string): string | null {
  return readMap(VERIFIED_SITES_KEY)[domain]?.nonce ?? null
}

export function setVerifiedSite(domain: string, nonce: string): void {
  const verified = readMap(VERIFIED_SITES_KEY)
  verified[domain] = { nonce, at: new Date().toISOString() }
  writeMap(VERIFIED_SITES_KEY, verified)
  const pending = readMap(PENDING_VERIFICATION_KEY)
  delete pending[domain]
  writeMap(PENDING_VERIFICATION_KEY, pending)
}

// ------------------------------------------------------------- scanning --

function check(
  id: string,
  title: string,
  status: CheckStatus,
  severity: CheckSeverity | null,
  detail: string,
  remediation: string | null = null,
): WebsiteCheck {
  return { id, title, status, severity, detail, remediation }
}

function failureDetail(prefix: string, reason: unknown): string {
  const msg = reason instanceof Error ? reason.message : String(reason)
  return `${prefix} ${msg}`
}

/**
 * Run the website security checks for an already-validated URL. Never
 * rejects: individual lookup failures become `info` checks that state the
 * real error, so a partial scan still produces an honest report.
 */
export async function runWebsiteScan(inputUrl: string): Promise<WebsiteScanResult> {
  const parsed = parseWebsiteUrl(inputUrl)
  if (!parsed.ok) throw new Error(parsed.error)
  const { url, domain } = parsed
  const isHttps = url.startsWith('https://')

  const checks: WebsiteCheck[] = []

  // 1. HTTPS
  checks.push(
    isHttps
      ? check('https', 'HTTPS encryption', 'pass', null, 'The site is served over HTTPS.')
      : check(
          'https',
          'HTTPS encryption',
          'fail',
          'high',
          'The site is served over plain HTTP — traffic can be read or modified in transit.',
          'Redirect all HTTP traffic to HTTPS and enable HSTS.',
        ),
  )

  // 2. Reachability (real browser probe; opaque response, so we only claim
  //    "it responded", never a status code we cannot see).
  if (isHttps) {
    try {
      await fetch(url, { mode: 'no-cors', signal: AbortSignal.timeout(10_000) })
      checks.push(
        check(
          'reachability',
          'Server reachability',
          'pass',
          null,
          'The server responded to a network probe from your browser.',
        ),
      )
    } catch {
      checks.push(
        check(
          'reachability',
          'Server reachability',
          'fail',
          'high',
          'The website did not respond to a network probe.',
          'Check that the host is online and reachable from the public internet.',
        ),
      )
    }
  } else {
    checks.push(
      check(
        'reachability',
        'Server reachability',
        'info',
        null,
        'Probe skipped — browsers block HTTP requests from HTTPS pages (mixed-content policy).',
      ),
    )
  }

  // DNS lookups run concurrently; each becomes an honest check either way.
  const [aResp, caaResp, mxResp, apexTxt, dmarcTxt] = await Promise.allSettled([
    dohQuery(domain, 'A', { dnssec: true }),
    dohQuery(domain, 'CAA'),
    dohQuery(domain, 'MX'),
    dohQuery(domain, 'TXT'),
    dohQuery(`_dmarc.${domain}`, 'TXT'),
  ])

  const dnsOk = (r: PromiseSettledResult<DnsResponse>): r is PromiseFulfilledResult<DnsResponse> =>
    r.status === 'fulfilled'
  const nxdomain = (r: PromiseSettledResult<DnsResponse>) =>
    dnsOk(r) && r.value.Status === 3
  const noRecords = (r: PromiseSettledResult<DnsResponse>) =>
    dnsOk(r) && (r.value.Status === 0 || r.value.Status === 3)

  // 3. DNSSEC — AD flag only meaningful with DO=1 (sent in dohQuery).
  if (dnsOk(aResp) && aResp.value.Status === 0) {
    checks.push(
      aResp.value.AD === true
        ? check(
            'dnssec',
            'DNSSEC validation',
            'pass',
            null,
            'DNS answers for this domain are DNSSEC-signed and validated.',
          )
        : check(
            'dnssec',
            'DNSSEC validation',
            'warn',
            'medium',
            'DNS answers are not DNSSEC-validated — a forged response would not be detected.',
            'Enable DNSSEC at your DNS host or registrar.',
          ),
    )
  } else if (nxdomain(aResp)) {
    checks.push(
      check(
        'dnssec',
        'DNSSEC validation',
        'info',
        null,
        'The domain does not resolve in DNS (NXDOMAIN), so DNSSEC status is unknown.',
      ),
    )
  } else {
    checks.push(
      check(
        'dnssec',
        'DNSSEC validation',
        'info',
        null,
        dnsOk(aResp)
          ? `DNS lookup failed (status ${aResp.value.Status}).`
          : failureDetail('DNS lookup failed:', aResp.status === 'rejected' ? aResp.reason : ''),
      ),
    )
  }

  // 4. CAA — which CAs may issue certificates for this domain.
  if (dnsOk(caaResp) && caaResp.value.Status === 0) {
    const caa = (caaResp.value.Answer ?? []).filter((a) => a.type === CAA_TYPE)
    checks.push(
      caa.length > 0
        ? check(
            'caa',
            'CAA certificate authorization',
            'pass',
            null,
            `CAA records found: ${caa
              .slice(0, 3)
              .map((a) => a.data)
              .join('; ')}`,
          )
        : check(
            'caa',
            'CAA certificate authorization',
            'warn',
            'low',
            'No CAA records — any certificate authority can issue certificates for this domain.',
            'Publish CAA records listing the certificate authorities you authorize.',
          ),
    )
  } else {
    checks.push(
      check(
        'caa',
        'CAA certificate authorization',
        'info',
        null,
        dnsOk(caaResp)
          ? caaResp.value.Status === 3
            ? 'The domain does not exist in DNS, so no CAA records apply.'
            : `CAA lookup failed (status ${caaResp.value.Status}).`
          : failureDetail('CAA lookup failed:', caaResp.status === 'rejected' ? caaResp.reason : ''),
      ),
    )
  }

  // 5. MX — mail exchangers (informational; also gates the SPF check).
  let mxCount = 0
  if (dnsOk(mxResp) && mxResp.value.Status === 0) {
    mxCount = (mxResp.value.Answer ?? []).filter((a) => a.type === MX_TYPE).length
    checks.push(
      check(
        'mx',
        'Mail exchangers (MX)',
        'info',
        null,
        mxCount > 0
          ? `${mxCount} mail exchanger${mxCount === 1 ? '' : 's'} configured.`
          : 'No MX records — this domain does not receive email.',
      ),
    )
  } else {
    checks.push(
      check(
        'mx',
        'Mail exchangers (MX)',
        'info',
        null,
        nxdomain(mxResp)
          ? 'The domain does not exist in DNS, so it has no mail exchangers.'
          : dnsOk(mxResp)
            ? `MX lookup failed (status ${mxResp.value.Status}).`
            : failureDetail('MX lookup failed:', mxResp.status === 'rejected' ? mxResp.reason : ''),
      ),
    )
  }

  // 6. SPF — who may send email as this domain.
  if (dnsOk(apexTxt) && apexTxt.value.Status === 0) {
    const spf = txtStrings(apexTxt.value).find((s) => s.toLowerCase().startsWith('v=spf1'))
    checks.push(
      spf
        ? check('spf', 'SPF sender policy', 'pass', null, `SPF record found: ${truncate(spf, 140)}`)
        : mxCount > 0
          ? check(
              'spf',
              'SPF sender policy',
              'fail',
              'medium',
              'No SPF record — anyone can send email claiming to be from this domain.',
              'Add a TXT record starting with "v=spf1" listing your authorized mail senders.',
            )
          : check(
              'spf',
              'SPF sender policy',
              'info',
              null,
              'No SPF record and no mail exchangers — SPF is not applicable here.',
            ),
    )
  } else {
    checks.push(
      check(
        'spf',
        'SPF sender policy',
        'info',
        null,
        noRecords(apexTxt)
          ? 'No TXT records found at the domain apex.'
          : dnsOk(apexTxt)
            ? `TXT lookup failed (status ${apexTxt.value.Status}).`
            : failureDetail('TXT lookup failed:', apexTxt.status === 'rejected' ? apexTxt.reason : ''),
      ),
    )
  }

  // 7. DMARC — policy for handling spoofed mail claiming this domain.
  if (dnsOk(dmarcTxt) && (dmarcTxt.value.Status === 0 || dmarcTxt.value.Status === 3)) {
    const dmarc = txtStrings(dmarcTxt.value).find((s) =>
      s.toLowerCase().startsWith('v=dmarc1'),
    )
    if (!dmarc) {
      checks.push(
        check(
          'dmarc',
          'DMARC anti-spoofing policy',
          'fail',
          'medium',
          `No DMARC record found at _dmarc.${domain}.`,
          `Add a TXT record at _dmarc.${domain} with "v=DMARC1" and a policy (start with p=none).`,
        ),
      )
    } else {
      const policy = /(?:^|;)\s*p\s*=\s*(reject|quarantine|none)/i.exec(dmarc)?.[1]?.toLowerCase()
      checks.push(
        policy === 'reject' || policy === 'quarantine'
          ? check(
              'dmarc',
              'DMARC anti-spoofing policy',
              'pass',
              null,
              `DMARC is active with policy p=${policy}.`,
            )
          : policy === 'none'
            ? check(
                'dmarc',
                'DMARC anti-spoofing policy',
                'warn',
                'low',
                'DMARC is monitoring-only (p=none) — spoofed mail is not blocked.',
                'Tighten the policy to p=quarantine, then p=reject once reports look clean.',
              )
            : check(
                'dmarc',
                'DMARC anti-spoofing policy',
                'warn',
                'low',
                'DMARC record found but it has no p= policy tag.',
                'Add an explicit policy, e.g. "v=DMARC1; p=quarantine".',
              ),
      )
    }
  } else {
    checks.push(
      check(
        'dmarc',
        'DMARC anti-spoofing policy',
        'info',
        null,
        dnsOk(dmarcTxt)
          ? `DMARC lookup failed (status ${dmarcTxt.value.Status}).`
          : failureDetail(
              'DMARC lookup failed:',
              dmarcTxt.status === 'rejected' ? dmarcTxt.reason : '',
            ),
      ),
    )
  }

  const counts = { passed: 0, warnings: 0, failed: 0, info: 0 }
  for (const c of checks) {
    if (c.status === 'pass') counts.passed += 1
    else if (c.status === 'warn') counts.warnings += 1
    else if (c.status === 'fail') counts.failed += 1
    else counts.info += 1
  }

  return { url, domain, checks, counts }
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}
