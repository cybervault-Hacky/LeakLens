/**
 * Website Security — server-side scanner (Supabase Edge Function).
 *
 * Deploy: supabase/functions/website-scanner (verify_jwt = true).
 * Called from the app via supabase.functions.invoke('website-scanner', …).
 *
 * Safety contract (enforced in code, unit-tested in
 * src/services/websiteScanner.test.ts):
 *  - Ownership is REVALIDATED server-side on every scan (TXT nonce) — fail
 *    closed if the lookup cannot be completed.
 *  - SSRF guard: every request destination (including every redirect hop)
 *    is resolved and rejected if any resolved IP is private, loopback,
 *    link-local, reserved, or a cloud-metadata address.
 *  - Per-request timeouts (8 s), a response-size cap, a redirect-hop cap,
 *    a per-domain rate limit, and a client-side invoke timeout (30 s).
 *  - No target JavaScript is ever executed; probes are single GETs with
 *    harmless markers; no brute force, no exploitation, no destructive
 *    methods (GET/OPTIONS only).
 *  - The report contains evidence only — any captured secret-like value is
 *    masked before it can leave this function.
 *
 * The file is plain TypeScript with injected dependencies (`ScanDeps`) so
 * the whole logic runs under vitest; the Deno glue at the bottom is guarded
 * and never executes outside the edge runtime.
 */

export type Category = 'ssl' | 'headers' | 'dns' | 'cookies' | 'exposure' | 'webapp'
export type FindingStatus = 'pass' | 'fail' | 'warn' | 'info' | 'not_tested'
export type Severity = 'critical' | 'high' | 'medium' | 'low'
export type FindingKind = 'confirmed' | 'potential' | 'informational'

export interface ServerFinding {
  id: string
  category: Category
  title: string
  status: FindingStatus
  severity: Severity | null
  kind: FindingKind
  evidence: string
  why: string
  remediation: string | null
  docUrl: string | null
  affected: string
}

export interface TlsInfo {
  protocol: string | null
  cipher: string | null
  authorized: boolean
  authError: string | null
  validTo: string | null
  subjectCn: string | null
  subjectAlt: string | null
  issuerCn: string | null
}

export interface ScanReport {
  url: string
  domain: string
  scannedAt: string
  durationMs: number
  findings: ServerFinding[]
  notTested: string[]
  tls: TlsInfo | null
}

export type ScanError =
  | { ok: false; code: 'invalid'; error: string }
  | { ok: false; code: 'forbidden'; error: string }
  | { ok: false; code: 'blocked'; error: string }
  | { ok: false; code: 'rate_limited'; error: string }
  | { ok: false; code: 'unreachable'; error: string }

export type ScanOutcome = { ok: true; report: ScanReport } | ScanError

export interface ScanDeps {
  fetch: typeof fetch
  resolveDns: (name: string, type: 'A' | 'AAAA') => Promise<string[]>
  now: () => number
  tlsProbe?: (hostname: string) => Promise<TlsInfo | null>
}

export const MAX_BODY_BYTES = 300_000
export const MAX_REDIRECTS = 5
export const PER_REQUEST_TIMEOUT_MS = 8_000
const RATE_LIMIT_PER_DOMAIN = 5
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000
const GLOBAL_RATE_LIMIT = 60
const GLOBAL_RATE_WINDOW_MS = 10 * 60 * 1000

// ------------------------------------------------------------ IP guards --

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let n = 0
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null
    const v = Number(p)
    if (v > 255) return null
    n = (n << 8) | v
  }
  return n >>> 0
}

/** True for loopback/private/link-local/reserved/multicast IPv4 ranges. */
export function isPrivateIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip)
  if (n === null) return true // unparseable → treat as unsafe
  const inRange = (base: string, bits: number) => {
    const b = ipv4ToInt(base)
    if (b === null) return false
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
    return (n & mask) === (b & mask)
  }
  return (
    inRange('0.0.0.0', 8) || // "this network"
    inRange('10.0.0.0', 8) || // private
    inRange('100.64.0.0', 10) || // carrier-grade NAT
    inRange('127.0.0.0', 8) || // loopback
    inRange('169.254.0.0', 16) || // link-local incl. cloud metadata
    inRange('172.16.0.0', 12) || // private
    inRange('192.0.0.0', 24) || // IETF protocol assignments
    inRange('192.0.2.0', 24) || // documentation
    inRange('192.168.0.0', 16) || // private
    inRange('198.18.0.0', 15) || // benchmarking
    inRange('198.51.100.0', 24) || // documentation
    inRange('203.0.113.0', 24) || // documentation
    inRange('224.0.0.0', 4) || // multicast
    inRange('240.0.0.0', 4) // reserved + broadcast
  )
}

function expandIpv6(ip: string): number[] | null {
  let addr = ip.toLowerCase().split('%')[0]!
  // IPv4-mapped: ::ffff:1.2.3.4
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(addr)
  if (v4) {
    const n = ipv4ToInt(v4[1]!)
    if (n === null) return null
    const bytes = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
    // v4 tail must occupy exactly TWO 16-bit groups, not four byte-groups.
    const hi = (((bytes[0]! << 8) | bytes[1]!) >>> 0).toString(16)
    const lo = (((bytes[2]! << 8) | bytes[3]!) >>> 0).toString(16)
    addr = addr.slice(0, addr.length - v4[1]!.length) + `${hi}:${lo}`
  }
  const halves = addr.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':').filter(Boolean) : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : []
  const fill = 8 - head.length - tail.length
  if (halves.length === 1 ? head.length !== 8 : fill < 0) return null
  const groups = [...head, ...(halves.length === 2 ? Array(fill).fill('0') : []), ...tail]
  if (groups.length !== 8) return null
  const out: number[] = []
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    const v = parseInt(g, 16)
    out.push((v >> 8) & 255, v & 255)
  }
  return out
}

/** True for loopback/private/link-local/reserved IPv6 (incl. v4-mapped). */
export function isPrivateIpv6(ip: string): boolean {
  const bytes = expandIpv6(ip)
  if (!bytes) return true
  // IPv4-mapped ::ffff:a.b.c.d — judge the embedded IPv4.
  const mapped =
    bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff
  if (mapped) {
    return isPrivateIpv4(`${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`)
  }
  const isZero = bytes.every((b) => b === 0)
  if (isZero) return true // ::
  if (bytes.slice(0, 15).every((b) => b === 0) && bytes[15] === 1) return true // ::1
  const b0 = bytes[0]!
  const b1 = bytes[1]!
  if ((b0 & 0xfe) === 0xfc) return true // fc00::/7 unique-local
  if (b0 === 0xfe && (b1 & 0xc0) === 0x80) return true // fe80::/10 link-local
  if (b0 === 0xff) return true // ff00::/8 multicast
  if (b0 === 0x20 && b1 === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true // 2001:db8::/32 doc
  if (b0 === 0x00 && b1 === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) {
    // 64:ff9b::/96 NAT64 — judge embedded v4
    return isPrivateIpv4(`${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`)
  }
  return false
}

export function isPrivateIp(ip: string): boolean {
  return ip.includes(':') ? isPrivateIpv6(ip) : isPrivateIpv4(ip)
}

// ------------------------------------------------------------ utilities --

function finding(
  partial: Omit<ServerFinding, 'kind'> & { kind?: FindingKind },
): ServerFinding {
  return { kind: partial.kind ?? 'informational', ...partial } as ServerFinding
}

function maskValue(value: string): string {
  if (value.length <= 8) return '•••'
  const keep = Math.max(2, Math.floor(value.length * 0.2))
  return `${value.slice(0, keep)}${'•'.repeat(Math.min(24, value.length - keep * 2))}${value.slice(-keep)}`
}

export async function readCapped(res: Response, max = MAX_BODY_BYTES): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) return { text: '', truncated: false }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      const remaining = max - total
      if (value.byteLength > remaining) {
        chunks.push(value.slice(0, Math.max(0, remaining)))
        total = max
        truncated = true
        try {
          await reader.cancel()
        } catch {
          /* ignore */
        }
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    merged.set(c, offset)
    offset += c.byteLength
  }
  return { text: new TextDecoder().decode(merged), truncated }
}

// ------------------------------------------------------------ rate limit --

const domainHits = new Map<string, number[]>()
let globalHits: number[] = []

function prune(hits: number[], now: number, windowMs: number): number[] {
  return hits.filter((t) => now - t < windowMs)
}

export function resetRateLimits(): void {
  domainHits.clear()
  globalHits = []
}

function checkRateLimit(domain: string, now: number): boolean {
  const dKey = domain
  const d = prune(domainHits.get(dKey) ?? [], now, RATE_LIMIT_WINDOW_MS)
  if (d.length >= RATE_LIMIT_PER_DOMAIN) {
    domainHits.set(dKey, d)
    return false
  }
  globalHits = prune(globalHits, now, GLOBAL_RATE_WINDOW_MS)
  if (globalHits.length >= GLOBAL_RATE_LIMIT) {
    domainHits.set(dKey, d)
    return false
  }
  d.push(now)
  globalHits.push(now)
  domainHits.set(dKey, d)
  return true
}

// ------------------------------------------------------------ SSRF guard --

export type GuardResult = { ok: true; ips: string[] } | { ok: false; reason: string }

/**
 * Resolve a hostname and reject if ANY resolved address is private/
 * reserved/metadata. Called before every request, including each redirect
 * hop (mitigates DNS rebinding between hops; full IP-pinned connections are
 * not available in this runtime — documented limitation).
 */
export async function assertPublicDestination(
  hostname: string,
  deps: Pick<ScanDeps, 'resolveDns'>,
): Promise<GuardResult> {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  // IP literals are checked directly (no DNS needed).
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
    if (isPrivateIp(host)) return { ok: false, reason: `destination ${host} is a private or reserved address` }
    return { ok: true, ips: [host] }
  }
  let ips: string[] = []
  try {
    const [a, aaaa] = await Promise.all([
      deps.resolveDns(host, 'A').catch(() => [] as string[]),
      deps.resolveDns(host, 'AAAA').catch(() => [] as string[]),
    ])
    ips = [...a, ...aaaa]
  } catch {
    return { ok: false, reason: 'destination hostname could not be resolved' }
  }
  if (ips.length === 0) return { ok: false, reason: 'destination hostname did not resolve' }
  for (const ip of ips) {
    if (isPrivateIp(ip)) {
      return { ok: false, reason: `destination ${host} resolves to private address ${ip}` }
    }
  }
  return { ok: true, ips }
}

// ------------------------------------------------------- guarded fetches --

interface FetchPlan {
  method: 'GET' | 'OPTIONS'
  headers?: Record<string, string>
  maxHops?: number
}

interface FetchSuccess {
  ok: true
  res: Response
  finalUrl: string
  chain: string[]
}
interface FetchFailure {
  ok: false
  code: 'blocked' | 'unreachable'
  error: string
}

async function guardedFetch(
  startUrl: string,
  deps: ScanDeps,
  plan: FetchPlan,
): Promise<FetchSuccess | FetchFailure> {
  const maxHops = plan.maxHops ?? MAX_REDIRECTS
  let current = startUrl
  const chain: string[] = [current]
  for (let hop = 0; hop <= maxHops; hop++) {
    let parsed: URL
    try {
      parsed = new URL(current)
    } catch {
      return { ok: false, code: 'unreachable', error: `invalid URL in redirect chain: ${current}` }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, code: 'blocked', error: `unsupported scheme ${parsed.protocol}` }
    }
    const guard = await assertPublicDestination(parsed.hostname, deps)
    if (!guard.ok) return { ok: false, code: 'blocked', error: guard.reason }

    let res: Response
    try {
      res = await deps.fetch(current, {
        method: plan.method,
        headers: plan.headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(PER_REQUEST_TIMEOUT_MS),
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (/abort|timeout/i.test(msg)) {
        return { ok: false, code: 'unreachable', error: `request timed out fetching ${parsed.hostname}` }
      }
      return { ok: false, code: 'unreachable', error: `could not connect to ${parsed.hostname}: ${msg}` }
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc) return { ok: true, res, finalUrl: current, chain }
      if (hop === maxHops) {
        return { ok: false, code: 'unreachable', error: `too many redirects (limit ${maxHops})` }
      }
      current = new URL(loc, current).toString()
      chain.push(current)
      continue
    }
    return { ok: true, res, finalUrl: current, chain }
  }
  return { ok: false, code: 'unreachable', error: 'too many redirects' }
}

// ------------------------------------------------------------------ DNS --

interface DohAnswer {
  type: number
  data: string
}

async function doh(
  name: string,
  type: string,
  deps: ScanDeps,
  dnssec = false,
): Promise<{ status: number; ad: boolean; answers: DohAnswer[] }> {
  const params = new URLSearchParams({ name, type, edns_client_subnet: '0.0.0.0/0' })
  if (dnssec) {
    params.set('do', '1')
    params.set('cd', '0')
  }
  const res = await deps.fetch(`https://dns.google/resolve?${params.toString()}`, {
    headers: { accept: 'application/dns-json' },
    signal: AbortSignal.timeout(PER_REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`DoH HTTP ${res.status}`)
  const json = (await res.json()) as { Status?: number; AD?: boolean; Answer?: DohAnswer[] }
  if (typeof json.Status !== 'number') throw new Error('malformed DoH response')
  return { status: json.Status, ad: json.AD === true, answers: json.Answer ?? [] }
}

function txtValues(answers: DohAnswer[]): string[] {
  return answers.filter((a) => a.type === 16).map((a) => a.data.replace(/"/g, ''))
}

// ---------------------------------------------------------- the scanner --

export interface ScanRequest {
  url: string
  domain: string
  nonce: string
  dkimSelectors?: string[]
}

export async function scanWebsite(req: ScanRequest, deps: ScanDeps): Promise<ScanOutcome> {
  const started = deps.now()

  // --- input validation ------------------------------------------------
  let target: URL
  try {
    target = new URL(req.url)
  } catch {
    return { ok: false, code: 'invalid', error: 'Invalid URL.' }
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return { ok: false, code: 'invalid', error: 'Only http(s) URLs are supported.' }
  }
  const domain = req.domain.toLowerCase().replace(/\.$/, '')
  if (!domain.includes('.') || target.hostname.toLowerCase().replace(/\.$/, '') !== domain) {
    return { ok: false, code: 'invalid', error: 'URL host must match the verified domain.' }
  }
  if (!/^[0-9a-f-]{16,64}$/i.test(req.nonce ?? '')) {
    return { ok: false, code: 'invalid', error: 'Missing verification nonce.' }
  }

  // --- rate limit ------------------------------------------------------
  if (!checkRateLimit(domain, deps.now())) {
    return { ok: false, code: 'rate_limited', error: 'Rate limit reached for this domain — try again later.' }
  }

  // --- revalidate ownership (fail closed) ------------------------------
  try {
    const txt = await doh(`_leaklens.${domain}`, 'TXT', deps)
    const expected = `leaklens-verify=${req.nonce}`
    if (txt.status !== 0 || !txtValues(txt.answers).some((v) => v.includes(expected))) {
      return { ok: false, code: 'forbidden', error: 'Domain ownership could not be revalidated for this scan.' }
    }
  } catch (e) {
    return {
      ok: false,
      code: 'forbidden',
      error: `Domain ownership revalidation failed: ${e instanceof Error ? e.message : String(e)}`,
    }
  }

  // --- SSRF pre-guard on the initial host ------------------------------
  const initialGuard = await assertPublicDestination(target.hostname, deps)
  if (!initialGuard.ok) {
    return { ok: false, code: 'blocked', error: initialGuard.reason }
  }

  const findings: ServerFinding[] = []
  const notTested: string[] = []
  let tls: TlsInfo | null = null

  // ---------------------------------------------------- A. SSL/TLS ----
  const finalUrl = target.toString()
  const isHttps = finalUrl.startsWith('https:')

  // A1. HTTPS enforcement + redirect behaviour (real http:// probe).
  if (target.protocol === 'http:') {
    // The entered URL itself is http — check whether the host enforces TLS
    // by probing the bare origin.
    const origin = `${target.protocol}//${target.host}/`
    const probe = await guardedFetch(origin, deps, { method: 'GET' })
    if (!probe.ok) {
      findings.push(
        finding({
          id: 'https-enforcement',
          category: 'ssl',
          title: 'HTTPS enforcement',
          status: 'info',
          severity: null,
          evidence: `HTTP probe could not complete: ${probe.error}`,
          why: 'Without a reachable HTTP origin we cannot observe whether it upgrades to HTTPS.',
          remediation: null,
          docUrl: null,
          affected: origin,
        }),
      )
      notTested.push('HTTP→HTTPS redirect behaviour (origin unreachable)')
    } else {
      const upgraded = probe.chain.some((u) => u.startsWith('https:'))
      findings.push(
        upgraded
          ? finding({
              id: 'https-enforcement',
              category: 'ssl',
              title: 'HTTPS enforcement',
              status: 'pass',
              severity: null,
              evidence: `HTTP redirects to HTTPS: ${probe.chain.join(' → ')}`,
              why: 'Visitors are upgraded to an encrypted connection.',
              remediation: null,
              docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Strict-Transport-Security',
              affected: origin,
            })
          : finding({
              id: 'https-enforcement',
              category: 'ssl',
              title: 'HTTPS enforcement',
              status: 'fail',
              severity: 'high',
              kind: 'confirmed',
              evidence: `HTTP request stayed on HTTP (final: ${probe.finalUrl})`,
              why: 'Plain-HTTP traffic can be read and modified in transit.',
              remediation: 'Redirect all HTTP traffic to HTTPS and enable HSTS.',
              docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Strict-Transport-Security',
              affected: origin,
            }),
      )
    }
  } else {
    findings.push(
      finding({
        id: 'https-enforcement',
        category: 'ssl',
        title: 'HTTPS enforcement',
        status: 'pass',
        severity: null,
        evidence: 'Target URL uses HTTPS.',
        why: 'Traffic to the site is encrypted in transit.',
        remediation: null,
        docUrl: null,
        affected: finalUrl,
      }),
    )
  }

  // A2–A4. Certificate, chain, protocol — via node:tls when the runtime
  // provides it; otherwise explicitly not tested (never guessed).
  const tlsProbe = deps.tlsProbe ?? defaultTlsProbe
  try {
    tls = await tlsProbe(domain)
  } catch {
    tls = null
  }
  if (tls && tls.validTo) {
    const expires = Date.parse(tls.validTo)
    const daysLeft = Number.isFinite(expires) ? Math.floor((expires - deps.now()) / 86_400_000) : null
    const altMismatch = /ALTNAME/i.test(tls.authError ?? '')
    if (altMismatch) {
      findings.push(
        finding({
          id: 'tls-certificate',
          category: 'ssl',
          title: 'Certificate hostname match',
          status: 'fail',
          severity: 'high',
          kind: 'confirmed',
          evidence: `Certificate presented for ${domain} does not cover it: ${tls.authError} (CN: ${tls.subjectCn ?? '—'})`,
          why: 'Browsers reject the certificate, and a mismatch can indicate a misissued or foreign certificate.',
          remediation: 'Install a certificate whose SAN list includes this hostname.',
          docUrl: 'https://developer.mozilla.org/en-US/docs/Web/Security/Transport_Layer_Security',
          affected: domain,
        }),
      )
    } else if (tls.authorized) {
      findings.push(
        finding({
          id: 'tls-certificate',
          category: 'ssl',
          title: 'Certificate validity',
          status: 'pass',
          severity: null,
          evidence: `Chain validated against system CAs; valid until ${tls.validTo}${daysLeft !== null ? ` (${daysLeft} days left)` : ''}; issuer ${tls.issuerCn ?? 'unknown'}.`,
          why: 'A valid, unexpired certificate means clients can trust the endpoint identity.',
          remediation: daysLeft !== null && daysLeft < 30 ? 'Renew the certificate soon — it expires in under 30 days.' : null,
          docUrl: null,
          affected: domain,
        }),
      )
    } else if (tls.authError) {
      findings.push(
        finding({
          id: 'tls-certificate',
          category: 'ssl',
          title: 'Certificate chain validation',
          status: 'fail',
          severity: 'high',
          kind: 'confirmed',
          evidence: `Chain rejected: ${tls.authError} (issuer: ${tls.issuerCn ?? 'unknown'}, valid until ${tls.validTo}).`,
          why: 'Clients cannot verify the endpoint, which breaks trust (often a self-signed or incomplete chain).',
          remediation: 'Serve the full certificate chain from a trusted CA.',
          docUrl: 'https://developer.mozilla.org/en-US/docs/Web/Security/Transport_Layer_Security',
          affected: domain,
        }),
      )
    }
    if (tls.protocol) {
      const old = /TLSv?1(\.0|\.1)?$/i.test(tls.protocol)
      findings.push(
        finding({
          id: 'tls-protocol',
          category: 'ssl',
          title: 'Supported TLS configuration',
          status: old ? 'fail' : 'pass',
          severity: old ? 'high' : null,
          kind: 'confirmed',
          evidence: `Negotiated ${tls.protocol}${tls.cipher ? ` / ${tls.cipher}` : ''}.`,
          why: old
            ? 'TLS 1.0/1.1 are deprecated and have known weaknesses.'
            : 'A modern TLS version was negotiated for this connection.',
          remediation: old ? 'Disable TLS 1.0/1.1; require TLS 1.2+.' : null,
          docUrl: 'https://wiki.mozilla.org/Security/Server_Side_TLS',
          affected: domain,
        }),
      )
    }
  } else {
    notTested.push('TLS certificate validity, hostname match, chain, and negotiated protocol (not measurable in this runtime)')
    findings.push(
      finding({
        id: 'tls-certificate',
        category: 'ssl',
        title: 'Certificate & TLS configuration',
        status: 'not_tested',
        severity: null,
        evidence: 'The edge runtime did not expose TLS certificate details for this connection.',
        why: 'Certificate expiry and chain details require TLS socket introspection, which is unavailable here.',
        remediation: null,
        docUrl: null,
        affected: domain,
      }),
    )
  }

  // -------------------------------------------------- main request ----
  const main = await guardedFetch(finalUrl, deps, { method: 'GET' })
  if (!main.ok) {
    if (main.code === 'blocked') {
      return { ok: false, code: 'blocked', error: main.error }
    }
    return { ok: false, code: 'unreachable', error: main.error }
  }
  const res = main.res
  const body = await readCapped(res)
  const finalIsHttps = main.finalUrl.startsWith('https:')

  // Downgrade / insecure redirects across the chain.
  const downgrades = main.chain.filter((u, i) => i > 0 && main.chain[i - 1]!.startsWith('https:') && u.startsWith('http:'))
  if (downgrades.length > 0) {
    findings.push(
      finding({
        id: 'insecure-redirect',
        category: 'webapp',
        title: 'Insecure redirect (HTTPS → HTTP)',
        status: 'fail',
        severity: 'high',
        kind: 'confirmed',
        evidence: `Redirect chain downgrades to HTTP: ${main.chain.join(' → ')}`,
        why: 'A downgrade redirect exposes the subsequent request to interception.',
        remediation: 'Remove the HTTP hop; redirect straight to the final HTTPS URL.',
        docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/301',
        affected: main.chain[0]!,
      }),
    )
  } else {
    findings.push(
      finding({
        id: 'insecure-redirect',
        category: 'webapp',
        title: 'Insecure redirects',
        status: 'pass',
        severity: null,
        evidence: `No HTTPS→HTTP downgrade observed across ${main.chain.length} hop(s).`,
        why: 'Visitors are never sent back to an unencrypted URL.',
        remediation: null,
        docUrl: null,
        affected: main.finalUrl,
      }),
    )
  }

  // ---------------------------------------------------- B. Headers ----
  const h = (name: string) => res.headers.get(name)
  const headerChecks: Array<{
    id: string
    title: string
    header: string
    status: 'pass' | 'warn' | 'fail' | 'info'
    severity: Severity | null
    why: string
    remediation: string | null
    docUrl: string | null
    requireHttps?: boolean
  }> = [
    {
      id: 'csp',
      title: 'Content-Security-Policy',
      header: 'content-security-policy',
      status: 'warn',
      severity: 'medium',
      why: 'A CSP limits which resources can load, mitigating XSS and data injection.',
      remediation: "Start with a restrictive policy, e.g. default-src 'self'.",
      docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/CSP',
    },
    {
      id: 'hsts',
      title: 'Strict-Transport-Security',
      header: 'strict-transport-security',
      status: 'fail',
      severity: 'medium',
      why: 'HSTS forces browsers to use HTTPS, preventing downgrade and cookie-tapping attacks.',
      remediation: 'Add Strict-Transport-Security: max-age=31536000; includeSubDomains.',
      docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Strict-Transport-Security',
      requireHttps: true,
    },
    {
      id: 'x-content-type-options',
      title: 'X-Content-Type-Options',
      header: 'x-content-type-options',
      status: 'warn',
      severity: 'low',
      why: 'Stops browsers from MIME-sniffing responses, which can turn a harmless file into a script.',
      remediation: 'Add X-Content-Type-Options: nosniff.',
      docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/X-Content-Type-Options',
    },
    {
      id: 'referrer-policy',
      title: 'Referrer-Policy',
      header: 'referrer-policy',
      status: 'warn',
      severity: 'low',
      why: 'Controls how much URL information leaks to other origins via the Referer header.',
      remediation: 'Add Referrer-Policy: strict-origin-when-cross-origin.',
      docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Referrer-Policy',
    },
    {
      id: 'permissions-policy',
      title: 'Permissions-Policy',
      header: 'permissions-policy',
      status: 'warn',
      severity: 'low',
      why: 'Restricts powerful browser features (camera, microphone, geolocation) on your pages.',
      remediation: 'Add a Permissions-Policy listing only the features you need.',
      docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Permissions_Policy',
    },
    {
      id: 'coop',
      title: 'Cross-Origin-Opener-Policy',
      header: 'cross-origin-opener-policy',
      status: 'info',
      severity: null,
      why: 'COOP isolates your browsing context from cross-origin popups (tab-napping hardening).',
      remediation: 'Add Cross-Origin-Opener-Policy: same-origin.',
      docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Cross-Origin-Opener-Policy',
    },
    {
      id: 'corp',
      title: 'Cross-Origin-Resource-Policy',
      header: 'cross-origin-resource-policy',
      status: 'info',
      severity: null,
      why: 'CORP prevents other origins from embedding your resources (part of COEP/Spectre defence).',
      remediation: 'Add Cross-Origin-Resource-Policy: same-origin.',
      docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Cross-Origin-Resource-Policy',
    },
    {
      id: 'coep',
      title: 'Cross-Origin-Embedder-Policy',
      header: 'cross-origin-embedder-policy',
      status: 'info',
      severity: null,
      why: 'COEP enables cross-origin isolation, required for some high-performance APIs.',
      remediation: 'Add Cross-Origin-Embedder-Policy: require-corp if you need cross-origin isolation.',
      docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Cross-Origin-Embedder-Policy',
    },
  ]

  for (const check of headerChecks) {
    if (check.requireHttps && !finalIsHttps) {
      notTested.push(`${check.title} (site not served over HTTPS)`)
      findings.push(
        finding({
          id: check.id,
          category: 'headers',
          title: check.title,
          status: 'not_tested',
          severity: null,
          evidence: 'Not applicable — the final response was not HTTPS.',
          why: check.why,
          remediation: null,
          docUrl: check.docUrl,
          affected: main.finalUrl,
        }),
      )
      continue
    }
    const value = h(check.header)
    if (value) {
      findings.push(
        finding({
          id: check.id,
          category: 'headers',
          title: check.title,
          status: 'pass',
          severity: null,
          evidence: `${check.header}: ${value.slice(0, 200)}`,
          why: check.why,
          remediation: null,
          docUrl: check.docUrl,
          affected: main.finalUrl,
        }),
      )
    } else {
      findings.push(
        finding({
          id: check.id,
          category: 'headers',
          title: check.title,
          status: check.status,
          severity: check.severity,
          kind: 'confirmed',
          evidence: `Header "${check.header}" absent from the response (HTTP ${res.status}).`,
          why: check.why,
          remediation: check.remediation,
          docUrl: check.docUrl,
          affected: main.finalUrl,
        }),
      )
    }
  }

  // Frame protection / clickjacking (headers).
  const xfo = h('x-frame-options')
  const csp = h('content-security-policy') ?? ''
  const frameAncestors = /frame-ancestors\s+([^;]+)/i.exec(csp)?.[1]?.trim()
  if (xfo || frameAncestors) {
    findings.push(
      finding({
        id: 'frame-protection',
        category: 'headers',
        title: 'Frame protection (clickjacking)',
        status: 'pass',
        severity: null,
        evidence: [xfo ? `X-Frame-Options: ${xfo}` : '', frameAncestors ? `CSP frame-ancestors: ${frameAncestors}` : '']
          .filter(Boolean)
          .join('; '),
        why: 'Framing controls stop other pages from overlaying yours to trick clicks.',
        remediation: null,
        docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/X-Frame-Options',
        affected: main.finalUrl,
      }),
    )
  } else {
    findings.push(
      finding({
        id: 'frame-protection',
        category: 'headers',
        title: 'Frame protection (clickjacking)',
        status: 'fail',
        severity: 'medium',
        kind: 'confirmed',
        evidence: 'Neither X-Frame-Options nor CSP frame-ancestors is present.',
        why: 'Without framing controls your pages can be embedded by other sites (clickjacking).',
        remediation: 'Add X-Frame-Options: SAMEORIGIN or a CSP with frame-ancestors.',
        docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/X-Frame-Options',
        affected: main.finalUrl,
      }),
    )
  }

  // ---------------------------------------------------- C. DNS --------
  try {
    const [a, caa, mx, apexTxt, dmarc] = await Promise.all([
      doh(domain, 'A', deps, true),
      doh(domain, 'CAA', deps),
      doh(domain, 'MX', deps),
      doh(domain, 'TXT', deps),
      doh(`_dmarc.${domain}`, 'TXT', deps),
    ])

    // DNSSEC (AD flag with DO=1).
    if (a.status === 0) {
      findings.push(
        a.ad
          ? finding({
              id: 'dnssec',
              category: 'dns',
              title: 'DNSSEC validation',
              status: 'pass',
              severity: null,
              evidence: 'Resolver returned AD=1 with DO=1 — answers are DNSSEC-validated.',
              why: 'DNSSEC prevents cache poisoning and forged DNS answers.',
              remediation: null,
              docUrl: 'https://www.cloudflare.com/dns/dnssec/',
              affected: domain,
            })
          : finding({
              id: 'dnssec',
              category: 'dns',
              title: 'DNSSEC validation',
              status: 'warn',
              severity: 'medium',
              kind: 'confirmed',
              evidence: 'Resolver returned AD=0 with DO=1 — zone is not DNSSEC-validated.',
              why: 'Without DNSSEC a forged DNS response would not be detected.',
              remediation: 'Enable DNSSEC at your registrar/DNS host.',
              docUrl: 'https://www.cloudflare.com/dns/dnssec/',
              affected: domain,
            }),
      )
    } else {
      notTested.push('DNSSEC validation (domain did not resolve)')
      findings.push(
        finding({
          id: 'dnssec',
          category: 'dns',
          title: 'DNSSEC validation',
          status: 'not_tested',
          severity: null,
          evidence: `A lookup returned RCODE ${a.status}.`,
          why: 'DNSSEC status requires a resolvable zone.',
          remediation: null,
          docUrl: null,
          affected: domain,
        }),
      )
    }

    // CAA.
    const caaRecords = caa.status === 0 ? caa.answers.filter((x) => x.type === 257) : []
    if (caa.status !== 0) {
      notTested.push('CAA records (zone not found)')
      findings.push(
        finding({
          id: 'caa',
          category: 'dns',
          title: 'CAA certificate authorization',
          status: 'not_tested',
          severity: null,
          evidence: `CAA lookup returned RCODE ${caa.status}.`,
          why: 'CAA records restrict which CAs may issue certificates for the domain.',
          remediation: null,
          docUrl: null,
          affected: domain,
        }),
      )
    } else if (caaRecords.length > 0) {
      findings.push(
        finding({
          id: 'caa',
          category: 'dns',
          title: 'CAA certificate authorization',
          status: 'pass',
          severity: null,
          evidence: caaRecords.slice(0, 3).map((r) => r.data).join('; '),
          why: 'CAA restricts certificate issuance to authorized CAs.',
          remediation: null,
          docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Link',
          affected: domain,
        }),
      )
    } else {
      findings.push(
        finding({
          id: 'caa',
          category: 'dns',
          title: 'CAA certificate authorization',
          status: 'warn',
          severity: 'low',
          kind: 'confirmed',
          evidence: 'No CAA records published at the apex.',
          why: 'Any public CA may issue a certificate for this domain.',
          remediation: 'Publish CAA records listing the CAs you authorize.',
          docUrl: 'https://letsencrypt.org/docs/aaa-records/',
          affected: domain,
        }),
      )
    }

    // MX + SPF (risky configuration: mail without SPF).
    const mxCount = mx.status === 0 ? mx.answers.filter((x) => x.type === 15).length : 0
    findings.push(
      finding({
        id: 'mx',
        category: 'dns',
        title: 'MX record configuration',
        status: 'info',
        severity: null,
        evidence:
          mx.status !== 0
            ? `MX lookup returned RCODE ${mx.status}.`
            : mxCount > 0
              ? `${mxCount} mail exchanger(s) configured.`
              : 'No MX records — the domain does not receive email.',
        why: 'Mail exchangers determine where email for the domain is delivered.',
        remediation: null,
        docUrl: null,
        affected: domain,
      }),
    )
    const spf = txtValues(apexTxt.status === 0 ? apexTxt.answers : []).find((v) =>
      v.toLowerCase().startsWith('v=spf1'),
    )
    if (spf) {
      findings.push(
        finding({
          id: 'spf',
          category: 'dns',
          title: 'SPF configuration',
          status: 'pass',
          severity: null,
          evidence: spf.slice(0, 200),
          why: 'SPF lists which servers may send email as this domain.',
          remediation: null,
          docUrl: 'https://datatracker.ietf.org/doc/html/rfc7208',
          affected: domain,
        }),
      )
    } else if (mxCount > 0) {
      findings.push(
        finding({
          id: 'spf',
          category: 'dns',
          title: 'SPF configuration',
          status: 'fail',
          severity: 'medium',
          kind: 'confirmed',
          evidence: 'Domain receives mail (MX present) but publishes no v=spf1 record.',
          why: 'Anyone can send email claiming to be from this domain (spoofing).',
          remediation: 'Add a TXT record starting with v=spf1 listing authorized senders.',
          docUrl: 'https://datatracker.ietf.org/doc/html/rfc7208',
          affected: domain,
        }),
      )
    } else {
      findings.push(
        finding({
          id: 'spf',
          category: 'dns',
          title: 'SPF configuration',
          status: 'info',
          severity: null,
          evidence: 'No SPF record and no mail exchangers — SPF is not applicable.',
          why: 'SPF only matters for domains that send email.',
          remediation: null,
          docUrl: null,
          affected: domain,
        }),
      )
    }

    // DMARC.
    const dmarcRec =
      dmarc.status === 0 || dmarc.status === 3
        ? txtValues(dmarc.answers).find((v) => v.toLowerCase().startsWith('v=dmarc1'))
        : undefined
    if (dmarc.status !== 0 && dmarc.status !== 3) {
      notTested.push('DMARC (lookup failed)')
      findings.push(
        finding({
          id: 'dmarc',
          category: 'dns',
          title: 'DMARC configuration',
          status: 'not_tested',
          severity: null,
          evidence: `DMARC lookup returned RCODE ${dmarc.status}.`,
          why: 'DMARC tells receivers how to handle mail that fails authentication.',
          remediation: null,
          docUrl: null,
          affected: domain,
        }),
      )
    } else if (!dmarcRec) {
      findings.push(
        finding({
          id: 'dmarc',
          category: 'dns',
          title: 'DMARC configuration',
          status: 'fail',
          severity: 'medium',
          kind: 'confirmed',
          evidence: 'No DMARC record found at _dmarc.' + domain + '.',
          why: 'Without DMARC, receivers have no policy for unauthenticated mail claiming your domain.',
          remediation: 'Publish a TXT record at _dmarc with v=DMARC1 and p=none to start.',
          docUrl: 'https://datatracker.ietf.org/doc/html/rfc7489',
          affected: `_dmarc.${domain}`,
        }),
      )
    } else {
      const policy = /(?:^|;)\s*p\s*=\s*(reject|quarantine|none)/i.exec(dmarcRec)?.[1]?.toLowerCase()
      findings.push(
        policy === 'reject' || policy === 'quarantine'
          ? finding({
              id: 'dmarc',
              category: 'dns',
              title: 'DMARC configuration',
              status: 'pass',
              severity: null,
              evidence: `Policy p=${policy} (${dmarcRec.slice(0, 160)})`,
              why: 'Receivers enforce authentication failures per your policy.',
              remediation: null,
              docUrl: 'https://datatracker.ietf.org/doc/html/rfc7489',
              affected: `_dmarc.${domain}`,
            })
          : finding({
              id: 'dmarc',
              category: 'dns',
              title: 'DMARC configuration',
              status: 'warn',
              severity: 'low',
              kind: 'confirmed',
              evidence: policy
                ? `Policy is monitoring-only (p=none): ${dmarcRec.slice(0, 160)}`
                : `Record has no p= tag: ${dmarcRec.slice(0, 160)}`,
              why: 'p=none collects reports but does not block spoofed mail.',
              remediation: 'Move to p=quarantine, then p=reject once reports look clean.',
              docUrl: 'https://datatracker.ietf.org/doc/html/rfc7489',
              affected: `_dmarc.${domain}`,
            }),
      )
    }

    // DKIM — only for selectors explicitly provided by the site owner.
    const selectors = (req.dkimSelectors ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 5)
    if (selectors.length === 0) {
      notTested.push('DKIM (no selectors provided — add them on the scan form to test)')
      findings.push(
        finding({
          id: 'dkim',
          category: 'dns',
          title: 'DKIM records',
          status: 'not_tested',
          severity: null,
          evidence: 'No DKIM selectors were provided for this scan.',
          why: 'DKIM cryptographically signs outbound email; selectors are site-specific and cannot be guessed.',
          remediation: 'Provide your DKIM selectors (e.g. google, selector1) when scanning.',
          docUrl: 'https://datatracker.ietf.org/doc/html/rfc6376',
          affected: domain,
        }),
      )
    } else {
      const results = await Promise.all(
        selectors.map(async (sel) => {
          try {
            const r = await doh(`${sel}._domainkey.${domain}`, 'TXT', deps)
            return { sel, found: r.status === 0 && txtValues(r.answers).some((v) => v.includes('v=DKIM1') || v.includes('p=')) }
          } catch {
            return { sel, found: false }
          }
        }),
      )
      const missing = results.filter((r) => !r.found)
      if (missing.length === 0) {
        findings.push(
          finding({
            id: 'dkim',
            category: 'dns',
            title: 'DKIM records',
            status: 'pass',
            severity: null,
            evidence: `DKIM TXT found for selector(s): ${results.map((r) => r.sel).join(', ')}.`,
            why: 'DKIM helps receivers verify that mail really came from your domain.',
            remediation: null,
            docUrl: 'https://datatracker.ietf.org/doc/html/rfc6376',
            affected: domain,
          }),
        )
      } else {
        findings.push(
          finding({
            id: 'dkim',
            category: 'dns',
            title: 'DKIM records',
            status: 'warn',
            severity: 'low',
            kind: 'potential',
            evidence: `No DKIM TXT found for selector(s): ${missing.map((r) => r.sel).join(', ')}.`,
            why: 'Missing DKIM weakens email authentication (the selector may simply be outdated).',
            remediation: 'Confirm the current selectors with your email provider and publish DKIM keys.',
            docUrl: 'https://datatracker.ietf.org/doc/html/rfc6376',
            affected: domain,
          }),
        )
      }
    }

    // Risky DNS: apex resolving to private address.
    const aAddrs = a.status === 0 ? a.answers.filter((x) => x.type === 1).map((x) => x.data) : []
    const privateTargets = aAddrs.filter((ip) => isPrivateIp(ip))
    if (privateTargets.length > 0) {
      findings.push(
        finding({
          id: 'dns-private-target',
          category: 'dns',
          title: 'Risky DNS configuration',
          status: 'warn',
          severity: 'medium',
          kind: 'potential',
          evidence: `Apex A record(s) point at private/reserved address(es): ${privateTargets.join(', ')}.`,
          why: 'A public name resolving privately usually indicates misconfiguration or an internal-only host exposed by mistake.',
          remediation: 'Point the public hostname at a public address, or remove the record.',
          docUrl: null,
          affected: domain,
        }),
      )
    }
  } catch (e) {
    notTested.push(`DNS checks (lookup failed: ${e instanceof Error ? e.message : String(e)})`)
    findings.push(
      finding({
        id: 'dns-checks',
        category: 'dns',
        title: 'DNS security checks',
        status: 'not_tested',
        severity: null,
        evidence: `DNS lookups failed: ${e instanceof Error ? e.message : String(e)}`,
        why: 'DNS-based checks require working resolver access.',
        remediation: null,
        docUrl: null,
        affected: domain,
      }),
    )
  }

  // -------------------------------------------------- D. Cookies ------
  const getSetCookie = (headers: Headers): string[] => {
    const withCookies = headers as Headers & { getSetCookie?: () => string[] }
    if (typeof withCookies.getSetCookie === 'function') return withCookies.getSetCookie()
    const single = headers.get('set-cookie')
    return single ? [single] : []
  }
  const cookies = getSetCookie(res.headers)
  if (cookies.length === 0) {
    findings.push(
      finding({
        id: 'cookies',
        category: 'cookies',
        title: 'Cookie security',
        status: 'pass',
        severity: null,
        evidence: 'The response sets no cookies.',
        why: 'No cookie flags to evaluate.',
        remediation: null,
        docUrl: null,
        affected: main.finalUrl,
      }),
    )
  } else {
    for (const raw of cookies.slice(0, 10)) {
      const name = raw.split('=')[0]!.trim()
      const secure = /;\s*secure/i.test(raw)
      const httpOnly = /;\s*httponly/i.test(raw)
      const sameSiteMatch = /;\s*samesite\s*=\s*([^;]+)/i.exec(raw)
      const sameSite = sameSiteMatch?.[1]?.trim().toLowerCase() ?? null
      const issues: string[] = []
      let worst: Severity = 'low'
      const bump = (s: Severity) => {
        const order: Severity[] = ['low', 'medium', 'high', 'critical']
        if (order.indexOf(s) > order.indexOf(worst)) worst = s
      }
      if (name.startsWith('__Host-') && !secure) {
        issues.push('__Host- prefix requires Secure')
        bump('high')
      }
      if (name.startsWith('__Secure-') && !secure) {
        issues.push('__Secure- prefix requires Secure')
        bump('high')
      }
      if (!secure) {
        issues.push('missing Secure flag')
        bump('high')
      }
      if (!httpOnly) {
        issues.push('missing HttpOnly flag')
        bump('medium')
      }
      if (!sameSite) {
        issues.push('missing SameSite attribute')
        bump('low')
      } else if (sameSite === 'none' && !secure) {
        issues.push('SameSite=None without Secure')
        bump('high')
      }
      findings.push(
        issues.length === 0
          ? finding({
              id: `cookie-${name}`,
              category: 'cookies',
              title: `Cookie "${name}" flags`,
              status: 'pass',
              severity: null,
              evidence: `Secure, HttpOnly, SameSite=${sameSite}.`,
              why: 'Correctly flagged cookies resist theft and CSRF.',
              remediation: null,
              docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Cookies',
              affected: main.finalUrl,
            })
          : finding({
              id: `cookie-${name}`,
              category: 'cookies',
              title: `Cookie "${name}" flags`,
              status: 'fail',
              severity: worst,
              kind: 'confirmed',
              evidence: `Set-Cookie issues: ${issues.join('; ')}.`,
              why: 'Weak cookie flags expose sessions to theft or cross-site request abuse.',
              remediation: 'Set Secure, HttpOnly, and an explicit SameSite on all cookies.',
              docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Cookies',
              affected: main.finalUrl,
            }),
      )
    }
  }

  // ---------------------------------------------- E. Exposure ---------
  // E1. Secret-like values in accessible content (masked evidence only).
  const SECRET_PATTERNS: Array<{ id: string; label: string; re: RegExp }> = [
    { id: 'aws-access-key', label: 'AWS access key ID', re: /\b(AKIA[0-9A-Z]{16})\b/g },
    { id: 'aws-secret-context', label: 'AWS secret access key', re: /(aws_secret_access_key\s*[=:]\s*["']?)([A-Za-z0-9/+=]{30,})/g },
    { id: 'private-key', label: 'Private key block', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g },
    { id: 'slack-token', label: 'Slack token', re: /\b(xox[baprs]-[0-9A-Za-z-]{10,})\b/g },
    { id: 'stripe-live', label: 'Stripe live secret key', re: /\b(sk_live_[0-9a-zA-Z]{16,})\b/g },
    { id: 'google-api', label: 'Google API key', re: /\b(AIza[0-9A-Za-z_-]{35})\b/g },
    { id: 'github-token', label: 'GitHub token', re: /\b(gh[pousr]_[0-9A-Za-z]{36,})\b/g },
  ]
  const exposed: string[] = []
  for (const p of SECRET_PATTERNS) {
    p.re.lastIndex = 0
    const m = p.re.exec(body.text)
    if (m) {
      const captured = m[m.length - 1]!
      exposed.push(`${p.label} (${maskValue(captured)})`)
      if (exposed.length >= 5) break
    }
  }
  if (body.text.length > 0) {
    findings.push(
      exposed.length > 0
        ? finding({
            id: 'secret-exposure',
            category: 'exposure',
            title: 'Secret exposure in page content',
            status: 'fail',
            severity: 'critical',
            kind: 'confirmed',
            evidence: `Secret-like value(s) found in publicly accessible content: ${exposed.join('; ')}${body.truncated ? ' (first 300 KB analysed)' : ''}. Values are masked.`,
            why: 'Anyone can retrieve and abuse credentials served in public responses.',
            remediation: 'Remove the value from the response, then revoke and rotate the credential.',
            docUrl: 'https://cheatsheetseries.owasp.org/cheatsheets/Sensitive_Data_Exposure_Cheat_Sheet.html',
            affected: main.finalUrl,
          })
        : finding({
            id: 'secret-exposure',
            category: 'exposure',
            title: 'Secret exposure in page content',
            status: 'pass',
            severity: null,
            evidence: `No known secret patterns found in the ${body.truncated ? 'first 300 KB of the ' : ''}response body.`,
            why: 'Public content should never contain live credentials.',
            remediation: null,
            docUrl: null,
            affected: main.finalUrl,
          }),
    )
  } else {
    notTested.push('Secret exposure scan (empty response body)')
  }

  // E2. Publicly reachable configuration files (owner-authorized probes).
  const configPaths = ['/.env', '/.git/config', '/wp-config.php.bak', '/config.json']
  const exposedConfigs: string[] = []
  for (const path of configPaths) {
    const u = new URL(main.finalUrl)
    u.pathname = path
    u.search = ''
    const probe = await guardedFetch(u.toString(), deps, { method: 'GET' })
    if (!probe.ok) continue
    if (probe.res.status === 200) {
      const contentType = probe.res.headers.get('content-type') ?? ''
      const b = await readCapped(probe.res, 8_000)
      const looksHtml = /text\/html/i.test(contentType) && /<(!doctype|html)/i.test(b.text)
      if (looksHtml) {
        // SPA fallback — every path returns the app shell; not evidence.
        continue
      }
      if (b.text.trim().length > 0) {
        exposedConfigs.push(`${path} (HTTP 200, ${contentType || 'no content-type'}, ${b.text.length} bytes)`)
      }
    }
  }
  findings.push(
    exposedConfigs.length > 0
      ? finding({
          id: 'config-exposure',
          category: 'exposure',
          title: 'Publicly accessible configuration files',
          status: 'fail',
          severity: 'high',
          kind: 'confirmed',
          evidence: `Probes returned content: ${exposedConfigs.join('; ')}.`,
          why: 'Configuration files can disclose credentials, database URLs, or repository details.',
          remediation: 'Block these paths at the web server or CDN and rotate anything disclosed.',
          docUrl: 'https://owasp.org/www-project-web-security-testing-guide/',
          affected: main.finalUrl,
        })
      : finding({
          id: 'config-exposure',
          category: 'exposure',
          title: 'Publicly accessible configuration files',
          status: 'pass',
          severity: null,
          evidence: `Probed ${configPaths.join(', ')} — no readable configuration files returned (SPA fallbacks ignored).`,
          why: 'Common config files should not be downloadable.',
          remediation: null,
          docUrl: null,
          affected: main.finalUrl,
        }),
  )

  // E3. Server/technology disclosure in headers.
  const discHeaders = ['server', 'x-powered-by', 'x-aspnet-version', 'x-runtime', 'x-generator']
    .map((k) => ({ k, v: h(k) }))
    .filter((x) => x.v)
  findings.push(
    discHeaders.length > 0
      ? finding({
          id: 'server-info',
          category: 'exposure',
          title: 'Server information disclosure',
          status: 'info',
          severity: null,
          kind: 'informational',
          evidence: discHeaders.map((x) => `${x.k}: ${x.v}`).join('; '),
          why: 'Technology banners help attackers fingerprint versions; they are not vulnerabilities by themselves.',
          remediation: 'Optionally suppress detailed server headers at the proxy.',
          docUrl: 'https://owasp.org/www-project-web-security-testing-guide/',
          affected: main.finalUrl,
        })
      : finding({
          id: 'server-info',
          category: 'exposure',
          title: 'Server information disclosure',
          status: 'pass',
          severity: null,
          evidence: 'No common technology-disclosure headers present.',
          why: 'Fewer banners means less free fingerprinting data.',
          remediation: null,
          docUrl: null,
          affected: main.finalUrl,
        }),
  )

  // E4. Directory listing.
  const dirListing = /<title>\s*Index of\s*<\/title>|<h1>\s*Index of\s*<\/h1>/i.test(body.text)
  findings.push(
    dirListing
      ? finding({
          id: 'directory-listing',
          category: 'exposure',
          title: 'Directory listing enabled',
          status: 'fail',
          severity: 'medium',
          kind: 'confirmed',
          evidence: 'Response contains an "Index of /" listing.',
          why: 'Directory indexes expose file names and sometimes sensitive artifacts.',
          remediation: 'Disable autoindexing in your web server configuration.',
          docUrl: 'https://owasp.org/www-project-web-security-testing-guide/',
          affected: main.finalUrl,
        })
      : finding({
          id: 'directory-listing',
          category: 'exposure',
          title: 'Directory listing enabled',
          status: 'pass',
          severity: null,
          evidence: 'No directory-index page detected in the response.',
          why: 'File listings should not be publicly enumerable.',
          remediation: null,
          docUrl: null,
          affected: main.finalUrl,
        }),
  )

  // -------------------------------------------------- F. Web app ------
  // F1. Reflected input (harmless non-executing marker).
  const marker = 'leaklensprobe7f3a91'
  try {
    const probeUrl = new URL(main.finalUrl)
    probeUrl.searchParams.set('ll_probe', marker)
    const probe = await guardedFetch(probeUrl.toString(), deps, { method: 'GET' })
    if (probe.ok) {
      const b = await readCapped(probe.res, MAX_BODY_BYTES)
      const reflectedRaw = b.text.includes(marker)
      const reflectedEncoded = b.text.includes(encodeURIComponent(marker))
      findings.push(
        reflectedRaw
          ? finding({
              id: 'xss-reflection',
              category: 'webapp',
              title: 'Unencoded reflection of user input (XSS risk)',
              status: 'fail',
              severity: 'high',
              kind: 'confirmed',
              evidence: `Probe parameter ll_probe was reflected verbatim in the response body (marker: ${marker}).`,
              why: 'Unencoded reflection is the prerequisite for reflected XSS; an attacker can often inject markup here.',
              remediation: 'Context-encode all reflected input and deploy a Content-Security-Policy.',
              docUrl: 'https://owasp.org/www-community/attacks/xss/',
              affected: probeUrl.toString(),
            })
          : finding({
              id: 'xss-reflection',
              category: 'webapp',
              title: 'Reflected input handling',
              status: 'pass',
              severity: null,
              evidence: reflectedEncoded
                ? 'Probe parameter was reflected only in encoded form.'
                : 'Probe parameter was not reflected in the response.',
              why: 'Input that is not reflected (or is encoded) cannot directly drive reflected XSS.',
              remediation: null,
              docUrl: 'https://owasp.org/www-community/attacks/xss/',
              affected: probeUrl.toString(),
            }),
      )
    } else {
      notTested.push('Reflected-input probe (probe request failed)')
    }
  } catch {
    notTested.push('Reflected-input probe (probe request failed)')
  }

  // F2. SQL error indicators (single non-destructive GET).
  const SQL_ERRORS: RegExp[] = [
    /you have an error in your sql syntax/i,
    /warning:\s*pg_/i,
    /postgresql.*error/i,
    /mysql_fetch|mysql_num_rows|mysqli?_/i,
    /sqlite3?(?:\.|::)?(SQLException|Exception)/i,
    /ora-\d{4,5}/i,
    /microsoft odbc sql server driver/i,
    /unclosed quotation mark after the character string/i,
    /odbc error/i,
    /sqlstate\[/i,
    /valid sql statement/i,
    /jdbc:/i,
  ]
  try {
    const probeUrl = new URL(main.finalUrl)
    probeUrl.searchParams.set('ll_probe', "1'")
    const probe = await guardedFetch(probeUrl.toString(), deps, { method: 'GET' })
    if (probe.ok) {
      const b = await readCapped(probe.res, MAX_BODY_BYTES)
      const hit = SQL_ERRORS.find((re) => re.test(b.text))
      findings.push(
        hit
          ? finding({
              id: 'sqli-indicator',
              category: 'webapp',
              title: 'SQL error indicators in response',
              status: 'fail',
              severity: 'medium',
              kind: 'potential',
              evidence: `A harmless quote payload produced output matching "${hit.source}" — possible SQL error disclosure. This is an indicator only, not proof of injectability.`,
              why: 'Database error text in responses suggests unhandled input reaches a query; it often precedes SQL injection.',
              remediation: 'Use parameterized queries and return generic errors to clients.',
              docUrl: 'https://owasp.org/www-community/attacks/SQL_Injection',
              affected: probeUrl.toString(),
            })
          : finding({
              id: 'sqli-indicator',
              category: 'webapp',
              title: 'SQL error indicators in response',
              status: 'pass',
              severity: null,
              evidence: 'A single quote probe produced no database error signatures.',
              why: 'No error-based SQL injection indicators were observed (not a guarantee of safety).',
              remediation: null,
              docUrl: 'https://owasp.org/www-community/attacks/SQL_Injection',
              affected: probeUrl.toString(),
            }),
      )
    } else {
      notTested.push('SQL error-indicator probe (probe request failed)')
    }
  } catch {
    notTested.push('SQL error-indicator probe (probe request failed)')
  }

  // F3. CORS behaviour with a foreign Origin.
  try {
    const probe = await guardedFetch(main.finalUrl, deps, {
      method: 'GET',
      headers: { origin: 'https://leaklens-probe.invalid' },
    })
    if (probe.ok) {
      const acao = probe.res.headers.get('access-control-allow-origin')
      const acac = probe.res.headers.get('access-control-allow-credentials')
      if (!acao) {
        findings.push(
          finding({
            id: 'cors',
            category: 'webapp',
            title: 'CORS configuration',
            status: 'pass',
            severity: null,
            evidence: 'No Access-Control-Allow-Origin header for a foreign origin — cross-origin reads denied by default.',
            why: 'Default-deny CORS prevents other sites from reading your responses.',
            remediation: null,
            docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/CORS',
            affected: main.finalUrl,
          }),
        )
      } else if (acao === '*' && /true/i.test(acac ?? '')) {
        findings.push(
          finding({
            id: 'cors',
            category: 'webapp',
            title: 'CORS configuration',
            status: 'fail',
            severity: 'high',
            kind: 'confirmed',
            evidence: 'Access-Control-Allow-Origin: * combined with Allow-Credentials: true.',
            why: 'This combination is invalid but signals a permissive CORS policy that may expose authenticated data.',
            remediation: 'Never pair * with credentials; echo only trusted origins.',
            docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/CORS',
            affected: main.finalUrl,
          }),
        )
      } else if (acao === 'https://leaklens-probe.invalid') {
        findings.push(
          finding({
            id: 'cors',
            category: 'webapp',
            title: 'CORS configuration',
            status: 'fail',
            severity: 'high',
            kind: 'confirmed',
            evidence: 'Server reflected an arbitrary foreign Origin in Access-Control-Allow-Origin.',
            why: 'Reflecting any origin lets hostile websites read responses from your application.',
            remediation: 'Allow only an explicit list of trusted origins.',
            docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/CORS',
            affected: main.finalUrl,
          }),
        )
      } else if (acao === '*') {
        findings.push(
          finding({
            id: 'cors',
            category: 'webapp',
            title: 'CORS configuration',
            status: 'info',
            severity: null,
            kind: 'informational',
            evidence: 'Access-Control-Allow-Origin: * without credentials.',
            why: 'Wildcard CORS is acceptable for public, unauthenticated data but exposes everything served to any site.',
            remediation: 'Confirm wildcard access is intentional for all response types.',
            docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/CORS',
            affected: main.finalUrl,
          }),
        )
      } else {
        findings.push(
          finding({
            id: 'cors',
            category: 'webapp',
            title: 'CORS configuration',
            status: 'info',
            severity: null,
            kind: 'informational',
            evidence: `Access-Control-Allow-Origin limited to: ${acao.slice(0, 120)}.`,
            why: 'A specific origin was allowed; verify it is on your trust list.',
            remediation: null,
            docUrl: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/CORS',
            affected: main.finalUrl,
          }),
        )
      }
    } else {
      notTested.push('CORS probe (probe request failed)')
    }
  } catch {
    notTested.push('CORS probe (probe request failed)')
  }

  // F4. Mixed content in the delivered HTML.
  if (finalIsHttps && /text\/html/i.test(res.headers.get('content-type') ?? '')) {
    const mixed: string[] = []
    const re = /(?:src|href)\s*=\s*["'](http:\/\/[^"']+)["']/gi
    let m: RegExpExecArray | null
    while ((m = re.exec(body.text)) !== null) {
      mixed.push(m[1]!)
      if (mixed.length >= 3) break
    }
    findings.push(
      mixed.length > 0
        ? finding({
            id: 'mixed-content',
            category: 'webapp',
            title: 'Mixed content',
            status: 'fail',
            severity: 'medium',
            kind: 'confirmed',
            evidence: `HTTP subresources on an HTTPS page: ${mixed.join(', ')}${body.truncated ? ' (sampled)' : ''}.`,
            why: 'Browsers block or downgrade insecure subresources, and they can be intercepted.',
            remediation: 'Load all subresources over HTTPS.',
            docUrl: 'https://developer.mozilla.org/en-US/docs/Web/Security/Mixed_content',
            affected: main.finalUrl,
          })
        : finding({
            id: 'mixed-content',
            category: 'webapp',
            title: 'Mixed content',
            status: 'pass',
            severity: null,
            evidence: 'No HTTP subresources referenced in the delivered HTML.',
            why: 'All embedded resources use encrypted connections.',
            remediation: null,
            docUrl: 'https://developer.mozilla.org/en-US/docs/Web/Security/Mixed_content',
            affected: main.finalUrl,
          }),
    )
  } else {
    notTested.push('Mixed content (final response is not HTML over HTTPS)')
  }

  return {
    ok: true,
    report: {
      url: main.finalUrl,
      domain,
      scannedAt: new Date(deps.now()).toISOString(),
      durationMs: Math.max(0, deps.now() - started),
      findings,
      notTested: [...new Set(notTested)],
      tls,
    },
  }
}

// ------------------------------------------------------- default deps --

async function defaultTlsProbe(hostname: string): Promise<TlsInfo | null> {
  try {
    // @ts-ignore — node:tls exists in Deno's Node compat; absent in some runtimes.
    const tls = await import('node:tls')
    return await new Promise<TlsInfo | null>((resolve) => {
      let settled = false
      const done = (info: TlsInfo | null) => {
        if (settled) return
        settled = true
        try {
          socket.destroy()
        } catch {
          /* ignore */
        }
        resolve(info)
      }
      const socket = tls.connect(
        { host: hostname, port: 443, servername: hostname, rejectUnauthorized: false },
        () => {
          try {
            const cert = socket.getPeerCertificate?.()
            done({
              protocol: typeof socket.getProtocol === 'function' ? socket.getProtocol() : null,
              cipher: typeof socket.getCipher === 'function' ? (socket.getCipher()?.name ?? null) : null,
              authorized: Boolean(socket.authorized),
              authError: socket.authorizationError ? String(socket.authorizationError) : null,
              validTo: cert?.valid_to ?? null,
              subjectCn: cert?.subject?.CN ?? null,
              subjectAlt: cert?.subjectaltname ?? null,
              issuerCn: cert?.issuer?.CN ?? null,
            })
          } catch {
            done(null)
          }
        },
      )
      socket.on('error', () => done(null))
      socket.setTimeout(PER_REQUEST_TIMEOUT_MS, () => done(null))
    })
  } catch {
    return null
  }
}

export function defaultDeps(): ScanDeps {
  const g = globalThis as {
    fetch: typeof fetch
    Deno?: {
      resolveDns?: (name: string, recordType: string) => Promise<string[]>
    }
  }
  return {
    fetch: g.fetch.bind(g),
    resolveDns: async (name, type) => {
      const resolve = g.Deno?.resolveDns
      if (!resolve) throw new Error('DNS resolver unavailable')
      return resolve(name, type)
    },
    now: () => Date.now(),
    tlsProbe: defaultTlsProbe,
  }
}

// ------------------------------------------------------- Deno handler --

type DenoGlobal = {
  Deno?: {
    serve?: (handler: (req: Request) => Response | Promise<Response>) => unknown
  }
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  })
}

async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS })
  }
  if (req.method !== 'POST') {
    return json({ ok: false, code: 'invalid', error: 'Method not allowed.' }, 405)
  }
  let payload: ScanRequest
  try {
    payload = (await req.json()) as ScanRequest
  } catch {
    return json({ ok: false, code: 'invalid', error: 'Invalid JSON body.' }, 400)
  }
  const outcome = await scanWebsite(payload, defaultDeps())
  if (outcome.ok) return json(outcome)
  const status =
    outcome.code === 'invalid'
      ? 400
      : outcome.code === 'forbidden'
        ? 403
        : outcome.code === 'blocked'
          ? 403
          : outcome.code === 'rate_limited'
            ? 429
            : 502
  return json(outcome, status)
}

const denoGlobal = globalThis as DenoGlobal
if (typeof denoGlobal.Deno?.serve === 'function') {
  denoGlobal.Deno.serve(handler)
}
