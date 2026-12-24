/**
 * Secret / personal-data redaction applied to every AI-gateway prompt
 * (client-side before sending, and again server-side in the edge function).
 * This is a defence-in-depth net — callers must still never include
 * passwords, OTPs, tokens or raw secrets in prompts at all.
 */

const PATTERNS: Array<{ re: RegExp; replacement: string }> = [
  // Password / credential assignments.
  { re: /(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token)\s*[:=]\s*\S+/gi, replacement: '$1=[REDACTED]' },
  // Bearer tokens.
  { re: /Bearer\s+[A-Za-z0-9._\-]{8,}/g, replacement: 'Bearer [REDACTED]' },
  // JWTs.
  { re: /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, replacement: '[JWT REDACTED]' },
  // AWS access keys, GitHub / Slack / Stripe-style tokens.
  { re: /\bAKIA[0-9A-Z]{16}\b/g, replacement: '[AWS KEY REDACTED]' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replacement: '[TOKEN REDACTED]' },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replacement: '[TOKEN REDACTED]' },
  { re: /\b(sk_live|sk_test)_[A-Za-z0-9]{10,}\b/g, replacement: '[STRIPE KEY REDACTED]' },
  // OTP / verification codes phrased as codes.
  { re: /\b(otp|verification code|one-time code|pin)\s*[:\-]?\s*\d{4,8}\b/gi, replacement: '$1 [REDACTED]' },
  // Email addresses and phone numbers (PII minimisation).
  { re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, replacement: '[EMAIL REDACTED]' },
  { re: /\b(?:\+?\d[\d\s().-]{7,}\d)\b/g, replacement: '[PHONE REDACTED]' },
]

export function redactSensitiveText(input: string): string {
  let out = input
  for (const { re, replacement } of PATTERNS) {
    out = out.replace(re, replacement)
  }
  return out
}

/** True when a prompt still looks like it contains a secret after redaction. */
export function looksLikeSecret(input: string): boolean {
  return /(?:password|secret|api[_-]?key|token)\s*[:=]\s*(?!\[REDACTED\])\S+/i.test(input)
}
