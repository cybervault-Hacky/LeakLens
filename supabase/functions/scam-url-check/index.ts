/**
 * scam-url-check — server-side redirect inspection only.
 *
 * Transport handling by scheme (verified against the Deno 2.9 runtime):
 *
 * - HTTP: fully DNS-rebinding safe. The hostname is resolved ONCE,
 *   explicitly as A and AAAA records, every address is validated against
 *   the unified non-public blocklist, and the connection is made to a
 *   VALIDATED IP literal with Deno.connect — never by fetching the
 *   hostname, which would re-resolve DNS. The original hostname goes in
 *   the Host header. HTTP/1.1 HEAD only, hard per-hop timeout, header
 *   size cap.
 *
 * - HTTPS: Deno's TCP TLS API cannot pin an IP literal while verifying
 *   the certificate against the original hostname (hostname drives both
 *   connection and verification, and verification is skipped for IP
 *   literals). Connecting to an IP would silently drop hostname
 *   verification, so HTTPS instead uses fetch() against the hostname
 *   (correct SNI + certificate verification) guarded by pre- and
 *   post-fetch DNS resolution: both lookups must return only public
 *   addresses and identical address sets, otherwise the hop is
 *   rejected. RESIDUAL RISK: a residual TOCTOU window remains between
 *   the post-check and fetch's internal resolution for an attacker
 *   controlling DNS with zero TTL. This is documented, not hidden.
 *
 * No page bodies are downloaded, no JavaScript is executed, and every
 * redirect hop is validated independently. Fails closed on any DNS,
 * validation, or transport error.
 *
 * Rate limited per authenticated user through the shared, persistent
 * consume_rate_limit() database function (migration 0010, atomicity
 * hardened in 0011).
 */
import { createClient } from 'jsr:@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
}

const MAX_HOPS = 3
const TIMEOUT_MS = 6000
const MAX_HEADER_BYTES = 64 * 1024
const RATE_LIMIT = Number(Deno.env.get('SCAM_CHECK_RATE_LIMIT') ?? '20')
const RATE_WINDOW_SECONDS = Number(Deno.env.get('SCAM_CHECK_RATE_WINDOW_SECONDS') ?? '600')

function json(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, ...extraHeaders } })
}

// ---------------------------------------------------------------------------
// Unified non-public address blocklist — mirrors src/lib/ssrf.ts.
// Server-side validation is authoritative; client-side checks are advisory.
// ---------------------------------------------------------------------------

const PRIVATE_V4: Array<[number, number]> = [
  [0x00000000, 0xff000000], // 0.0.0.0/8
  [0x0a000000, 0xff000000], // 10.0.0.0/8 private
  [0x64400000, 0xffc00000], // 100.64.0.0/10 CGNAT
  [0x7f000000, 0xff000000], // 127.0.0.0/8 loopback
  [0xa9fe0000, 0xffff0000], // 169.254.0.0/16 link-local (incl. metadata 169.254.169.254)
  [0xac100000, 0xfff00000], // 172.16.0.0/12 private
  [0xc0000000, 0xffffff00], // 192.0.0.0/24 IETF protocol assignments
  [0xc0000200, 0xffffff00], // 192.0.2.0/24 TEST-NET-1
  [0xc0586300, 0xffffff00], // 192.88.99.0/24 6to4 relay
  [0xc0a80000, 0xffff0000], // 192.168.0.0/16 private
  [0xc6120000, 0xfffe0000], // 198.18.0.0/15 benchmarking
  [0xc6336400, 0xffffff00], // 198.51.100.0/24 TEST-NET-2
  [0xcb007100, 0xffffff00], // 203.0.113.0/24 TEST-NET-3
  [0xe0000000, 0xf0000000], // 224.0.0.0/4 multicast
  [0xf0000000, 0xf0000000], // 240.0.0.0/4 reserved
  [0xffffffff, 0xffffffff], // 255.255.255.255
]

function parseIpv4(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const octet = Number(part)
    if (octet > 255) return null
    value = value * 256 + octet
  }
  return value >>> 0
}

function isPrivateIpv4(ip: string): boolean {
  const value = parseIpv4(ip)
  return value !== null && PRIVATE_V4.some(([network, mask]) => (value & mask) === (network & mask))
}

function isPrivateIpv6(ip: string): boolean {
  // URL.hostname returns IPv6 literals bracketed ("[::1]") — un-bracket.
  const unbraced = ip.startsWith('[') && ip.endsWith(']') ? ip.slice(1, -1) : ip
  const normalized = unbraced.toLowerCase().split('%')[0]
  if (normalized === '::1' || normalized === '::') return true
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) return true // fe80::/10
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true // fc00::/7 ULA
  if (normalized.startsWith('ff')) return true // ff00::/8 multicast
  if (normalized.startsWith('2001:db8')) return true // documentation
  if (/^100:(0+):/.test(normalized) || normalized.startsWith('100::')) return true // 100::/64 discard-only
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return isPrivateIpv4(mapped[1])
  const hexMapped = normalized.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16)
    const lo = parseInt(hexMapped[2], 16)
    return isPrivateIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`)
  }
  const sixToFour = normalized.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4}):/)
  if (sixToFour) {
    const hi = parseInt(sixToFour[1], 16)
    const lo = parseInt(sixToFour[2], 16)
    return isPrivateIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`)
  }
  return false
}

function isPrivateIp(ip: string): boolean {
  if (parseIpv4(ip) !== null) return isPrivateIpv4(ip)
  if (ip.includes(':')) return isPrivateIpv6(ip)
  return false
}

function validateUrl(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'Enter a valid URL.'
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Only http:// and https:// links can be checked.'
  if (url.username || url.password) return 'URLs with embedded credentials are not checked.'
  const host = url.hostname.toLowerCase()
  if (!host) return 'Enter a valid URL.'
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host === 'metadata.google.internal' || host === 'metadata' || host === 'instance-data') {
    return 'Local and internal addresses are not checked.'
  }
  if (isPrivateIp(host)) return 'Private or internal IP addresses are not checked.'
  return null
}

/**
 * Resolve once — explicitly as A and AAAA records. Every returned
 * address must be public. A missing record type (e.g. no AAAA records
 * for an IPv4-only host) is tolerated; an empty total result fails the
 * hop closed. Connections are made only to addresses returned here, in
 * order (IPv4 first, then IPv6).
 */
async function resolveValidatedIps(hostname: string): Promise<{ ips: string[]; error: string | null }> {
  const recordTypes: Array<'A' | 'AAAA'> = ['A', 'AAAA']
  const addresses: string[] = []
  for (const recordType of recordTypes) {
    try {
      // Deno.resolveDns returns Promise<string[]> (not an async
      // iterable) — await it directly.
      const records = await Deno.resolveDns(hostname, recordType)
      addresses.push(...records)
    } catch {
      // A single record type may legitimately not exist (e.g. an
      // IPv4-only host has no AAAA records). Only an empty total
      // result fails the hop closed.
    }
  }
  if (addresses.length === 0) return { ips: [], error: `Could not resolve ${hostname}.` }
  if (addresses.some((address) => isPrivateIp(address))) {
    return { ips: [], error: `The address for ${hostname} resolves to a private or internal IP.` }
  }
  return { ips: addresses, error: null }
}

interface HeadResult {
  status: number
  location: string | null
}

/**
 * One pinned HTTP HEAD request. Connects to the validated IP literal;
 * the original hostname goes in the Host header. Reads at most
 * MAX_HEADER_BYTES until the end of the header block.
 */
async function pinnedHttpHead(url: URL, ip: string, signal: AbortSignal): Promise<HeadResult> {
  const port = url.port ? Number(url.port) : 80
  const hostHeader = url.hostname.includes(':') && !url.hostname.startsWith('[') ? `[${url.hostname}]` : url.hostname
  const request =
    `HEAD ${url.pathname || '/'}${url.search} HTTP/1.1\r\n` +
    `Host: ${hostHeader}${url.port ? `:${port}` : ''}\r\n` +
    'User-Agent: LeakLens-ScamCheck/1.0\r\n' +
    'Accept: */*\r\n' +
    'Connection: close\r\n\r\n'

  const conn = await Deno.connect({ hostname: ip, port, transport: 'tcp', signal })
  try {
    // NOTE: do not writer.close() here — in Deno it fully closes the
    // socket, which would prevent reading the response. Cleanup happens
    // in finally.
    const writer = conn.writable.getWriter()
    await writer.write(new TextEncoder().encode(request))

    const reader = conn.readable.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    while (total < MAX_HEADER_BYTES) {
      const { done, value } = await reader.read()
      if (done || !value) break
      chunks.push(value)
      total += value.length
      const joined = new TextDecoder('latin1').decode(new Uint8Array(chunks.flatMap((c) => Array.from(c))))
      if (joined.includes('\r\n\r\n')) break
    }
    reader.releaseLock()
    const headerText = new TextDecoder('latin1').decode(new Uint8Array(chunks.flatMap((c) => Array.from(c))))
    const statusMatch = headerText.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/)
    if (!statusMatch) throw new Error('Malformed HTTP response')
    let location: string | null = null
    for (const line of headerText.split('\r\n').slice(1)) {
      const idx = line.indexOf(':')
      if (idx > 0 && line.slice(0, idx).trim().toLowerCase() === 'location') {
        location = line.slice(idx + 1).trim()
        break
      }
    }
    return { status: Number(statusMatch[1]), location }
  } finally {
    // Closing after the peer closed (or after writer.close()) can raise
    // BadResource; cleanup must never mask a successful HEAD.
    try { conn.close() } catch { /* already closed */ }
  }
}

/**
 * HTTPS HEAD with correct SNI + certificate verification via fetch(),
 * guarded by pre/post DNS validation. Deno cannot pin an IP literal
 * while verifying the certificate against the hostname, so this
 * double-check rejects the hop when DNS answers change between the two
 * lookups or any address is non-public. A residual TOCTOU window
 * remains (documented in the file header).
 */
async function guardedHttpsHead(url: URL): Promise<HeadResult> {
  const before = await resolveValidatedIps(url.hostname)
  if (before.error) throw new Error(before.error)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(url, {
      method: 'HEAD',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'User-Agent': 'LeakLens-ScamCheck/1.0' },
    })
  } catch {
    throw new Error('The server did not respond in time.')
  } finally {
    clearTimeout(timer)
  }
  const after = await resolveValidatedIps(url.hostname)
  if (after.error) throw new Error(after.error)
  if (after.ips.sort().join(',') !== before.ips.sort().join(',')) {
    throw new Error('DNS answers changed during the check. Refusing to trust the result.')
  }
  return { status: res.status, location: res.headers.get('location') }
}

async function headWithValidatedIps(url: URL): Promise<HeadResult> {
  if (url.protocol === 'https:') return guardedHttpsHead(url)
  const { ips, error } = await resolveValidatedIps(url.hostname)
  if (error) throw new Error(error)
  let lastError: unknown = null
  for (const ip of ips) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    try {
      return await pinnedHttpHead(url, ip, controller.signal)
    } catch (err) {
      lastError = err
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastError instanceof Error ? lastError : new Error('The server did not respond in time.')
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST required' }, 405)

  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) return json({ ok: false, error: 'Authentication required.' }, 401)
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return json({ ok: false, error: 'Authentication required.' }, 401)

  // Persistent, shared rate limiting (migrations 0010/0011). Fail closed.
  const { data: allowed, error: rateError } = await supabase.rpc('consume_rate_limit', {
    p_bucket_key: `scam-url-check:${user.id}`,
    p_limit: RATE_LIMIT,
    p_window_seconds: RATE_WINDOW_SECONDS,
  })
  if (rateError) return json({ ok: false, error: 'Rate limiter unavailable. Try again shortly.' }, 503)
  if (!allowed) {
    return json({ ok: false, error: `Too many redirect checks. Limit: ${RATE_LIMIT} per ${RATE_WINDOW_SECONDS} seconds.` }, 429, { 'Retry-After': String(RATE_WINDOW_SECONDS) })
  }

  let body: { url?: string }
  try {
    body = await req.json()
  } catch {
    return json({ ok: false, error: 'Invalid request body.' }, 400)
  }
  if (!body.url || typeof body.url !== 'string') return json({ ok: false, error: 'A url field is required.' }, 400)

  const hops: Array<{ from: string; to: string; status: number }> = []
  let current = body.url.trim()
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const problem = validateUrl(current)
    if (problem) return json({ ok: false, error: problem })
    const url = new URL(current)
    let result: HeadResult
    try {
      result = await headWithValidatedIps(url)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'The server did not respond in time.'
      return json({ ok: false, error: message })
    }
    if (!result.location || result.status < 300 || result.status >= 400 || hop === MAX_HOPS) {
      if (result.location && hop === MAX_HOPS) return json({ ok: false, error: `Stopped after ${MAX_HOPS} redirects.` })
      break
    }
    let next: string
    try {
      next = new URL(result.location, url).toString()
    } catch {
      return json({ ok: false, error: 'The server returned an invalid redirect location.' })
    }
    hops.push({ from: url.toString(), to: next, status: result.status })
    current = next
  }

  await supabase.from('ai_usage').insert({ user_id: user.id, feature: 'scam-url-check', model: 'rule-based', ok: true }).then(() => {}, () => {})

  return json({ ok: true, hops, finalUrl: current, note: 'This checks redirects only — it does not prove a site is safe.' })
})
