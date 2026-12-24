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
  [0x0a000000, 0xff000000], // 10.0.0.0/8 private
  [0x64400000, 0xffc00000], // 100.64.0.0/10 CGNAT shared address space
  [0x7f000000, 0xff000000], // 127.0.0.0/8 loopback
  [0xa9fe0000, 0xffff0000], // 169.254.0.0/16 link-local (incl. 169.254.169.254 metadata)
  [0xac100000, 0xfff00000], // 172.16.0.0/12 private
  [0xc0000000, 0xffffff00], // 192.0.0.0/24 IETF protocol assignments
  [0xc0000200, 0xffffff00], // 192.0.2.0/24 TEST-NET-1 (documentation)
  [0xc0586300, 0xffffff00], // 192.88.99.0/24 6to4 relay (deprecated)
  [0xc0a80000, 0xffff0000], // 192.168.0.0/16 private
  [0xc6120000, 0xfffe0000], // 198.18.0.0/15 benchmarking
  [0xc6336400, 0xffffff00], // 198.51.100.0/24 TEST-NET-2 (documentation)
  [0xcb007100, 0xffffff00], // 203.0.113.0/24 TEST-NET-3 (documentation)
  [0xe0000000, 0xf0000000], // 224.0.0.0/4 multicast
  [0xf0000000, 0xf0000000], // 240.0.0.0/4 reserved
  [0xffffffff, 0xffffffff], // 255.255.255.255 broadcast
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
  // URL.hostname returns IPv6 literals bracketed ("[::1]") — un-bracket.
  const unbraced = ip.startsWith('[') && ip.endsWith(']') ? ip.slice(1, -1) : ip
  const normalized = unbraced.toLowerCase().split('%')[0]
  if (normalized === '::1' || normalized === '::') return true
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
    return true // fe80::/10 link-local
  }
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true // fc00::/7 ULA
  if (normalized.startsWith('ff')) return true // multicast
  // IPv4-mapped ::ffff:a.b.c.d — judge the embedded IPv4.
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return isPrivateIpv4(mapped[1])
  // IPv4-mapped hex form ::ffff:7f00:1 — judge the embedded IPv4.
  const hexMapped = normalized.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16)
    const lo = parseInt(hexMapped[2], 16)
    return isPrivateIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`)
  }
  // 6to4 2002::/16 embeds an IPv4 address in the first two groups.
  const sixToFour = normalized.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4}):/)
  if (sixToFour) {
    const hi = parseInt(sixToFour[1], 16)
    const lo = parseInt(sixToFour[2], 16)
    return isPrivateIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`)
  }
  if (normalized.startsWith('2001:db8')) return true // 2001:db8::/32 documentation
  if (/^100:(0+):/.test(normalized) || normalized.startsWith('100::')) return true // 100::/64 discard-only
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
