import { describe, expect, it } from 'vitest'
import { isPrivateIp, parseIpv4, validateFetchableUrl } from './ssrf'

// Blocked IPv4 ranges (Task 17 F-05 unified blocklist).
const BLOCKED_V4 = [
  '0.0.0.0', '0.1.2.3', // 0.0.0.0/8
  '10.0.0.1', '10.255.255.255', // 10.0.0.0/8
  '100.64.0.1', '100.127.255.255', // 100.64.0.0/10 CGNAT
  '127.0.0.1', '127.53.0.9', // loopback
  '169.254.0.1', '169.254.169.254', // link-local / cloud metadata
  '172.16.0.1', '172.31.255.255', // 172.16.0.0/12
  '192.0.0.1', '192.0.2.1', '192.88.99.1', // IETF / TEST-NET-1 / 6to4 relay
  '192.168.0.1', '192.168.1.1', // private
  '198.18.0.1', '198.19.255.255', // benchmarking
  '198.51.100.1', '203.0.113.1', // TEST-NET-2 / TEST-NET-3
  '224.0.0.1', '239.255.255.255', // multicast
  '240.0.0.1', '255.255.255.255', // reserved / broadcast
]

const PUBLIC_V4 = ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '100.128.0.1', '192.169.0.1', '11.0.0.1', '169.253.0.1', '223.255.255.255']

const BLOCKED_V6 = [
  '::1', '::', // loopback / unspecified
  'fe80::1', 'febf::1', // link-local fe80::/10
  'fc00::1', 'fd12::1', // ULA fc00::/7
  'ff02::1', // multicast
  '2001:db8::1', // documentation
  '100::1', // discard-only 100::/64
  '::ffff:10.0.0.1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', // mapped dotted
  '::ffff:a00:1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', // mapped hex
  '2002:a00:1::1', // 6to4 embedding 10.0.0.1
]

const PUBLIC_V6 = ['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8']

describe('isPrivateIp — IPv4', () => {
  it.each(BLOCKED_V4)('blocks %s', (ip) => expect(isPrivateIp(ip)).toBe(true))
  it.each(PUBLIC_V4)('allows public %s', (ip) => expect(isPrivateIp(ip)).toBe(false))
})

describe('isPrivateIp — IPv6', () => {
  it.each(BLOCKED_V6)('blocks %s', (ip) => expect(isPrivateIp(ip)).toBe(true))
  it.each(PUBLIC_V6)('allows public %s', (ip) => expect(isPrivateIp(ip)).toBe(false))
})

describe('parseIpv4', () => {
  it('rejects malformed literals', () => {
    expect(parseIpv4('999.1.1.1')).toBeNull()
    expect(parseIpv4('1.2.3')).toBeNull()
    expect(parseIpv4('1.2.3.4.5')).toBeNull()
    expect(parseIpv4('')).toBeNull()
    expect(parseIpv4('1.2.3.4')).toBe(0x01020304)
  })
})

describe('validateFetchableUrl', () => {
  it('rejects dangerous schemes, credentials and private literals', () => {
    expect(validateFetchableUrl('file:///etc/passwd')).toMatch(/Only http/)
    expect(validateFetchableUrl('gopher://example.com/')).toMatch(/Only http/)
    expect(validateFetchableUrl('https://user:pass@example.com/')).toMatch(/credentials/)
    expect(validateFetchableUrl('http://127.0.0.1/admin')).toMatch(/Private/)
    expect(validateFetchableUrl('http://169.254.169.254/latest/meta-data/')).toMatch(/Private/)
    expect(validateFetchableUrl('http://[::1]/')).toMatch(/Private/)
    expect(validateFetchableUrl('http://localhost:5173/')).toMatch(/Local/)
    expect(validateFetchableUrl('http://metadata.google.internal/')).toMatch(/Local/)
    expect(validateFetchableUrl('not a url')).toMatch(/valid/)
  })
  it('accepts ordinary public URLs', () => {
    expect(validateFetchableUrl('https://example.com/path?q=1')).toBeNull()
    expect(validateFetchableUrl('https://sub.example.co.uk/login')).toBeNull()
  })
})
