import { describe, expect, it } from 'vitest'
import { analyzeEmail, analyzeLinkExplanation, analyzeMessage, analyzeUrl } from './scamChecker'
import { isPrivateIp, validateFetchableUrl } from './ssrf'

describe('analyzeUrl', () => {
  it('flags http, IP hosts and brand impersonation', () => {
    const result = analyzeUrl('http://paypal-secure-login.com/verify')
    expect(result.riskLevel).toMatch(/high|critical/)
    expect(result.signals.map((s) => s.id)).toContain('not-https')
    expect(result.signals.map((s) => s.id)).toContain('brand-PayPal')
  })

  it('flags raw IP hosts and punycode', () => {
    expect(analyzeUrl('https://192.168.1.10/login').signals.map((s) => s.id)).toContain('ip-host')
    expect(analyzeUrl('https://xn--pypal-4ve.com/').signals.map((s) => s.id)).toContain('punycode')
  })

  it('does not flag a genuine brand domain', () => {
    const result = analyzeUrl('https://www.paypal.com/signin')
    expect(result.signals.map((s) => s.id)).not.toContain('brand-PayPal')
    expect(result.score).toBeLessThan(20)
  })

  it('always states limitations and never claims safety', () => {
    const result = analyzeUrl('https://example.com')
    expect(result.limitations.join(' ')).toMatch(/does not prove/i)
    expect(result.riskLevel).toBe('low')
  })

  it('handles unparseable input safely', () => {
    expect(analyzeUrl('not a url').riskLevel).toBe('medium')
  })
})

describe('analyzeMessage / analyzeEmail', () => {
  it('detects urgency + credential requests + gift-card payment', () => {
    const result = analyzeMessage(
      'URGENT: your account will be closed in 24 hours. Enter your password and send the OTP now. Pay with a gift card to restore it.',
    )
    expect(result.riskLevel).toMatch(/high|critical/)
    expect(result.signals.map((s) => s.id)).toContain('credential-request')
    expect(result.signals.map((s) => s.id)).toContain('payment')
  })

  it('detects reply-to mismatch in email text', () => {
    const result = analyzeEmail('From: support@bank-example.com\nReply-To: attacker@evil.example\nDear customer, verify your account.')
    expect(result.signals.map((s) => s.id)).toContain('reply-to-mismatch')
  })

  it('link explanation explains the real domain first', () => {
    const result = analyzeLinkExplanation('https://example.com/login')
    expect(result.normalizedUrl).toBe('https://example.com/login')
    expect(result.nextSteps[0]).toMatch(/right to left/i)
  })
})

describe('SSRF guard', () => {
  it('blocks private, loopback, link-local and metadata addresses', () => {
    expect(isPrivateIp('10.0.0.5')).toBe(true)
    expect(isPrivateIp('127.0.0.1')).toBe(true)
    expect(isPrivateIp('169.254.169.254')).toBe(true)
    expect(isPrivateIp('192.168.1.1')).toBe(true)
    expect(isPrivateIp('::1')).toBe(true)
    expect(isPrivateIp('fe80::1')).toBe(true)
    expect(isPrivateIp('8.8.8.8')).toBe(false)
    expect(isPrivateIp('93.184.216.34')).toBe(false)
  })

  it('rejects non-http(s), credential-bearing and local URLs', () => {
    expect(validateFetchableUrl('file:///etc/passwd')).toMatch(/Only http/)
    expect(validateFetchableUrl('https://user:pass@example.com')).toMatch(/credentials/)
    expect(validateFetchableUrl('http://localhost:3000/admin')).toMatch(/Local/)
    expect(validateFetchableUrl('https://example.com/path')).toBeNull()
  })
})
