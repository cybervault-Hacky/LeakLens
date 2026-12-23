import { describe, expect, it } from 'vitest'
import { SLACK_BOT_TOKEN, STRIPE_LIVE_KEY, STRIPE_TEST_KEY } from '../lib/syntheticSecrets'
import { ruleTextFor, scanSource } from './secretScanner'

// ---------------------------------------------------------------------------
// Positive detections
// ---------------------------------------------------------------------------

describe('positive detections', () => {
  it('detects an AWS access key ID with the correct line number', () => {
    const src = [
      'const a = 1',
      'const b = 2',
      'aws.configure({ accessKeyId: "AKIAIOSFODNN7EXAMPLE" })',
    ].join('\n')
    const findings = scanSource(src, 'config.js')
    const aws = findings.find((f) => f.category === 'AWS Access Key ID')
    expect(aws).toBeDefined()
    expect(aws!.lineNumber).toBe(3)
    expect(aws!.severity).toBe('high')
    expect(aws!.confidence).toBe('high')
    expect(aws!.fileName).toBe('config.js')
    // Full secret must never appear in the masked value.
    expect(aws!.maskedValue).not.toContain('IOSFODNN7EXAMPLE')
    expect(aws!.maskedValue).toContain('AKIA')
  })

  it('detects a GitHub personal access token', () => {
    const src = 'const t = "ghp_1234567890abcdefghijklmnopqrstuvwxyz"'
    const findings = scanSource(src)
    const gh = findings.find((f) => f.category === 'GitHub Token')
    expect(gh).toBeDefined()
    expect(gh!.lineNumber).toBe(1)
    expect(gh!.maskedValue).not.toContain('abcdefghij')
    expect(gh!.maskedValue).toContain('ghp_')
  })

  it('detects a Slack bot token', () => {
    const src = `SLACK_TOKEN = "${SLACK_BOT_TOKEN}"`
    const findings = scanSource(src)
    expect(findings.some((f) => f.category === 'Slack Token')).toBe(true)
  })

  it('flags live Stripe keys as critical and test keys as high', () => {
    const live = scanSource(`key = "${STRIPE_LIVE_KEY}"`)
    const test = scanSource(`key = "${STRIPE_TEST_KEY}"`)
    expect(live.find((f) => f.category === 'Stripe Secret Key')!.severity).toBe('critical')
    expect(test.find((f) => f.category === 'Stripe Secret Key')!.severity).toBe('high')
  })

  it('detects the full AWS docs example: access key ID + secret access key', () => {
    const src = [
      '[default]',
      'aws_access_key_id = AKIAIOSFODNN7EXAMPLE',
      'aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    ].join('\n')
    const findings = scanSource(src, 'credentials')
    const id = findings.find((f) => f.category === 'AWS Access Key ID')
    const secret = findings.find((f) => f.category === 'AWS Secret Access Key')
    expect(id).toBeDefined()
    expect(id!.lineNumber).toBe(2)
    expect(secret).toBeDefined()
    expect(secret!.lineNumber).toBe(3)
    expect(secret!.severity).toBe('high')
    expect(secret!.maskedValue).not.toContain('wJalrXUtnFEMI/K7MDENG')
  })

  it('detects aws_secret_access_key in JSON style', () => {
    const src = '{"aws_secret_access_key": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"}'
    const findings = scanSource(src)
    expect(findings.some((f) => f.category === 'AWS Secret Access Key')).toBe(true)
    expect(findings[0]!.maskedValue).not.toContain('wJalrXUtnFEMI')
  })

  it('does not flag env refs, function calls, or bare 40-char strings as AWS secret keys', () => {
    const src = [
      'const a = process.env.AWS_SECRET_ACCESS_KEY',
      'aws_secret_access_key = loadSecret()',
      'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    ].join('\n')
    expect(scanSource(src)).toHaveLength(0)
  })

  it('detects a Google API key', () => {
    const src = 'const k = "AIzaSyD-1234567890abcdefghijKLMNOPQRSTU"'
    const findings = scanSource(src)
    expect(findings.some((f) => f.category === 'Google API Key')).toBe(true)
  })

  it('detects a private key block across multiple lines', () => {
    const src = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEpAIBAAKCAQEAxExampleBody123',
      'morekeymaterialhere==',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n')
    const findings = scanSource(src, 'id_rsa')
    const pk = findings.find((f) => f.category === 'Private Key Block')
    expect(pk).toBeDefined()
    expect(pk!.severity).toBe('critical')
    expect(pk!.lineNumber).toBe(1)
    expect(pk!.maskedValue).toContain('BEGIN RSA PRIVATE KEY')
    // The key material itself must not be shown.
    expect(pk!.maskedValue).not.toContain('MIIEpAIBAAKCAQEA')
  })

  it('detects a database connection string with embedded credentials', () => {
    const src = 'const url = "postgres://appuser:Sup3rSecretPass@db.example.com:5432/prod"'
    const findings = scanSource(src)
    const db = findings.find((f) => f.category === 'Database Credentials')
    expect(db).toBeDefined()
    expect(db!.maskedValue).toContain('postgres://appuser:')
    expect(db!.maskedValue).toContain('@db.example.com:5432/prod')
    expect(db!.maskedValue).not.toContain('Sup3rSecretPass')
  })

  it('detects generic hardcoded password / api_key assignments', () => {
    const src = [
      'password = "hunter2supersecret"',
      'const api_key = "Zx9!qL2#vR8$mN4&pQ6"',
    ].join('\n')
    const findings = scanSource(src)
    expect(findings.some((f) => f.category.includes('Password'))).toBe(true)
    expect(findings.some((f) => f.category.includes('API Key'))).toBe(true)
    for (const f of findings) {
      expect(f.maskedValue).not.toContain('hunter2supersecret')
      expect(f.maskedValue).not.toContain('Zx9!qL2#vR8')
    }
  })
})

// ---------------------------------------------------------------------------
// False positives — these must NOT produce findings
// ---------------------------------------------------------------------------

describe('false-positive filtering', () => {
  it('ignores obvious placeholder values', () => {
    const src = [
      'api_key = "YOUR_API_KEY"',
      'token = "example_token"',
      'secret = "replace_me"',
      'password = "xxxxxxxx"',
      'password = "dummy_password"',
      'api_key = ""',
      'password = ""',
      'client_secret = "changeme"',
    ].join('\n')
    expect(scanSource(src)).toHaveLength(0)
  })

  it('ignores environment variable references', () => {
    const src = [
      'const key = process.env.API_KEY',
      'password = process.env.DB_PASSWORD',
      'api_key = os.environ["API_KEY"]',
      'auth_token = import.meta.env.VITE_TOKEN',
      'secret = "${SECRET}"',
      'apiKey = loadFromEnv()',
      'password = getenv("DB_PASSWORD")',
    ].join('\n')
    expect(scanSource(src)).toHaveLength(0)
  })

  it('returns no findings for clean code', () => {
    const src = [
      'export function add(a: number, b: number) {',
      '  return a + b',
      '}',
      '',
      'const users = fetch("/api/users").then((r) => r.json())',
      'console.log(add(1, 2))',
    ].join('\n')
    expect(scanSource(src)).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Line numbers, duplicates, multiple occurrences
// ---------------------------------------------------------------------------

describe('line numbers and deduplication', () => {
  it('handles CRLF line endings correctly', () => {
    const src = `const a = 1\r\nconst b = 2\r\nkey = "${STRIPE_LIVE_KEY}"\r\nconst d = 4`
    const findings = scanSource(src)
    expect(findings[0]!.lineNumber).toBe(3)
  })

  it('reports multiple findings on the same line', () => {
    const src =
      'const a = "AKIAIOSFODNN7EXAMPLE", b = "ghp_1234567890abcdefghijklmnopqrstuvwxyz"'
    const findings = scanSource(src)
    expect(findings.length).toBe(2)
    expect(findings.every((f) => f.lineNumber === 1)).toBe(true)
  })

  it('reports multiple occurrences of the same pattern on different lines', () => {
    const src = [
      'k1 = "AKIAIOSFODNN7EXAMPLE"',
      'k2 = "AKIAIOSFODNN7EXAMPLE"',
    ].join('\n')
    const findings = scanSource(src)
    const aws = findings.filter((f) => f.category === 'AWS Access Key ID')
    expect(aws).toHaveLength(2)
    expect(aws.map((f) => f.lineNumber)).toEqual([1, 2])
  })

  it('does not double-report one secret via overlapping patterns', () => {
    // The generic rule (name "token"/"secret" + assignment) must not add a
    // second finding for a value already claimed by a specific rule.
    const src = [
      'const auth_token = "ghp_1234567890abcdefghijklmnopqrstuvwxyz"',
           `const api_key = "${STRIPE_LIVE_KEY}"`,
    ].join('\n')
    const findings = scanSource(src)
    expect(findings).toHaveLength(2)
  })

  it('assigns unique finding IDs', () => {
    const src = [
      'k1 = "AKIAIOSFODNN7EXAMPLE"',
      'k2 = "ghp_1234567890abcdefghijklmnopqrstuvwxyz"',
      'password = "hunter2supersecret"',
    ].join('\n')
    const findings = scanSource(src)
    const ids = findings.map((f) => f.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('every finding carries explanation and remediation', () => {
    const findings = scanSource('password = "hunter2supersecret"')
    expect(findings).toHaveLength(1)
    expect(findings[0]!.explanation.length).toBeGreaterThan(20)
    expect(findings[0]!.remediation.length).toBeGreaterThan(20)
    expect(['critical', 'high', 'medium', 'low']).toContain(findings[0]!.severity)
    expect(['high', 'medium', 'low']).toContain(findings[0]!.confidence)
  })
})

// ---------------------------------------------------------------------------
// Rule text lookup (Findings Center / reports explanation cards)
// ---------------------------------------------------------------------------

describe('ruleTextFor', () => {
  it('returns the engine-own explanation and remediation for specific rules', () => {
    const aws = ruleTextFor('AWS Access Key ID')
    expect(aws).not.toBeNull()
    expect(aws!.explanation).toContain('AWS access key ID')
    expect(aws!.remediation).toContain('Rotate the key immediately')
  })

  it('maps every "Hardcoded *" category onto the shared generic rule', () => {
    const a = ruleTextFor('Hardcoded Generic Secret')
    const b = ruleTextFor('Hardcoded Another Label')
    expect(a).not.toBeNull()
    expect(b).not.toBeNull()
    expect(a).toEqual(b)
  })

  it('returns null for categories no rule covers — never invents text', () => {
    expect(ruleTextFor('Totally Unknown Finding')).toBeNull()
    expect(ruleTextFor('')).toBeNull()
    expect(ruleTextFor('hardcoded lowercase')).toBeNull()
  })
})
