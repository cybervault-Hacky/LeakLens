/**
 * SSRF guard shared by the scam URL checker and mirrored in the
 * `scam-url-check` edge function. Blocks destinations that must never be
 * fetched server-side: loopback, private, link-local, reserved and
 * cloud-metadata addresses (IPv4 + IPv6 literals), localhost names, and
 * URL credentials. DNS resolution is the caller's job (edge runtime);
 * this module only judges already-resolved IP literals and hostnames.
 */

const PRIVATE_V4_RANGES: Array<[number, number]> = [
  // [network address (as u32), mask]
  [0x00000000, 0xff000000], // 0.0.0.0/8 "this network"
  [0x0a000000, 0xff000000], // 10.0.0.0/8
  [0x7f000000, 0xff000000], // 127.0.0.0/8 loopback
  [0xa9fe0000, 0xffff0000], // 169.254.0.0/16 link-local (incl. 169.254.169.254 metadata)
  [0xac100000, 0xfff00000], // 172.16.0.0/12
  [0xc0000000, 0xffffff00], // 192.0.0.0/24
  [0xc0000200, 0xffffff00], // 192.0.2.0/24 TEST-NET-1
  [0xc0a80000, 0xffff0000], // 192.168.0.0/16
  [0xc6120000, 0xfffe0000], // 198.18.0.0/15 benchmarking
  [0xc6336400, 0xffffffff], // 198.51.100.0/24 TEST-NET-2
  [0xc8150000, 0xfffe0000], // 198.51.100.0/15 (covers TEST-NET-3 203.0.113.0/24 below)
  [0xcb007100, 0xffffff00], // 203.0.113.0/24 TEST-NET-3
  [0xe0000000, 0xf0000000], // 224.0.0.0/4 multicast
  [0xf0000000, 0xf0000000], // 240.0.0.0/4 reserved
  [0xffffffff, 0xffffffff], // 255.255.255.255
]

export function parseIpv4(ip: string): number | null {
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

export function isPrivateIpv4(ip: string): boolean {
  const value = parseIpv4(ip)
  if (value === null) return false
  return PRIVATE_V4_RANGES.some(([network, mask]) => (value & mask) === (network & mask))
}

export function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase().split('%')[0]
  if (normalized === '::1' || normalized === '::') return true
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
    return true // fe80::/10 link-local
  }
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true // fc00::/7 ULA
  if (normalized.startsWith('ff')) return true // multicast
  // IPv4-mapped ::ffff:a.b.c.d — judge the embedded IPv4.
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return isPrivateIpv4(mapped[1])
  return false
}

/** True when `ip` is a literal (v4 or v6) in a non-public range. */
export function isPrivateIp(ip: string): boolean {
  if (parseIpv4(ip) !== null) return isPrivateIpv4(ip)
  if (ip.includes(':')) return isPrivateIpv6(ip)
  return false
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata',
  'instance-data',
])

/**
 * Validate a user-supplied URL before any server-side fetch.
 * Returns an error message when unsafe, or null when the URL is eligible
 * for the guarded HEAD check (the caller still re-validates every redirect
 * hop and every resolved IP).
 */
export function validateFetchableUrl(raw: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    return 'Enter a valid URL, for example https://example.com.'
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'Only http:// and https:// URLs can be checked.'
  }
  if (parsed.username || parsed.password) {
    return 'URLs containing embedded credentials (user:password@) are not checked.'
  }
  const host = parsed.hostname.toLowerCase()
  if (!host) return 'The URL has no host.'
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return 'Local / internal hostnames are not checked.'
  }
  if (isPrivateIp(host)) return 'Private, loopback, or reserved IP addresses are not checked.'
  return null
}
