import type { Confidence, Severity } from '../lib/types'

/**
 * LeakLens secret-detection engine.
 *
 * Everything here runs locally in the browser. The scanner only ever returns
 * *masked* findings — raw secret values are never stored, logged, or returned.
 */

export interface Finding {
  id: string
  category: string
  severity: Severity
  confidence: Confidence
  fileName: string | null
  lineNumber: number
  maskedValue: string
  explanation: string
  remediation: string
}

interface Rule {
  id: string
  category: string
  severity: Severity | ((value: string) => Severity)
  confidence: Confidence | ((value: string) => Confidence)
  /** Global + indices (`g` + `d`) regex. */
  regex: RegExp
  /** Capture-group index that holds the secret value (0 = whole match). */
  valueGroup: number
  /** Prefix of the secret to keep visible when masking. */
  prefix: (value: string) => string
  explanation: string
  remediation: string
  /** Optional custom mask (e.g. for connection strings / PEM blocks). */
  mask?: (value: string, match: RegExpExecArray) => string
}

// ---------------------------------------------------------------------------
// Detection rules — specific, high-signal patterns first.
// ---------------------------------------------------------------------------

const SPECIFIC_RULES: Rule[] = [
  {
    id: 'aws-access-key',
    category: 'AWS Access Key ID',
    severity: 'high',
    confidence: 'high',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gd,
    valueGroup: 0,
    prefix: (v) => v.slice(0, 4),
    explanation:
      'An AWS access key ID (beginning with AKIA or ASIA) was found in source code. These keys grant programmatic access to AWS services and are a primary target for attackers scanning public repositories.',
    remediation:
      'Rotate the key immediately in the AWS IAM console, remove it from source control, and load it from a secrets manager or environment variable at runtime. Add the file to .gitignore and enable pre-commit secret scanning.',
  },
  {
    id: 'github-token',
    category: 'GitHub Token',
    severity: 'high',
    confidence: 'high',
    regex:
      /\b(?:github_pat_[A-Za-z0-9]{22,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36})\b/gd,
    valueGroup: 0,
    prefix: (v) => v.slice(0, v.indexOf('_') + 1),
    explanation:
      'A GitHub personal access token was detected. Depending on its scope it can grant access to repositories, CI, and account resources.',
    remediation:
      'Revoke the token at github.com/settings/tokens (or your org admin panel), remove it from code, and prefer GitHub Apps or encrypted environment secrets for automation.',
  },
  {
    id: 'slack-token',
    category: 'Slack Token',
    severity: 'high',
    confidence: 'high',
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gd,
    valueGroup: 0,
    prefix: (v) => v.slice(0, v.indexOf('-') + 1),
    explanation:
      'A Slack token (xoxb / xoxp / xoxa / xoxr / xoxs) was found. These can post messages, read channels, and access workspace data.',
    remediation:
      'Revoke the token in your Slack app settings, remove it from source, and store it as an environment variable or secret.',
  },
  {
    id: 'stripe-secret-key',
    category: 'Stripe Secret Key',
    severity: (v) => (v.includes('live') ? 'critical' : 'high'),
    confidence: 'high',
    regex: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/gd,
    valueGroup: 0,
    prefix: (v) => {
      const second = v.indexOf('_', v.indexOf('_') + 1)
      return v.slice(0, second + 1)
    },
    explanation:
      'A Stripe secret key was detected. Live-mode keys can create charges and move real money; test-mode keys still expose account data.',
    remediation:
      'Roll the key from the Stripe Dashboard, remove it from source, and load it via environment variables. Never embed secret keys in client-side code.',
  },
  {
    id: 'aws-secret-key',
    category: 'AWS Secret Access Key',
    severity: 'high',
    confidence: 'high',
    // Requires the variable-name context (aws_secret_access_key /
    // secret_access_key) so a bare 40-char string is never flagged.
    regex:
      /\b(?:aws_)?secret_access_key\b["']?\s*(?:=|:)\s*["']?([A-Za-z0-9/+=]{40})(?=[^A-Za-z0-9/+=]|$)/gdi,
    valueGroup: 1,
    prefix: (v) => v.slice(0, 4),
    explanation:
      'An AWS secret access key was found assigned in source code. Paired with an access key ID, it grants full programmatic access to the AWS account.',
    remediation:
      'Rotate the secret immediately in the AWS IAM console (Assign new secret), remove it from source control, and load it from a secrets manager or environment variable at runtime.',
  },
  {
    id: 'google-api-key',
    category: 'Google API Key',
    severity: 'high',
    confidence: 'high',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/gd,
    valueGroup: 0,
    prefix: () => 'AIza',
    explanation:
      'A Google API key (AIza…) was found. If unrestricted, it can be used to consume billable Google Cloud services.',
    remediation:
      'Restrict and rotate the key in the Google Cloud Console, remove it from code, and never embed API keys in client-side or committed files.',
  },
  {
    id: 'private-key',
    category: 'Private Key Block',
    severity: 'critical',
    confidence: 'high',
    regex:
      /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/gd,
    valueGroup: 0,
    prefix: (v) => v.split('\n')[0] ?? '',
    explanation:
      'A private key block (PEM) was found in source code. Anyone with the private key can impersonate the associated identity or decrypt traffic.',
    remediation:
      'Treat the key as compromised, rotate it immediately, and load it from a secure secret store. Ensure key files are excluded from version control.',
    mask: (v) => {
      const lines = v.split('\n')
      const begin = lines[0] ?? '-----BEGIN PRIVATE KEY-----'
      const end = lines[lines.length - 1] ?? '-----END PRIVATE KEY-----'
      return `${begin} •••• ${end}`
    },
  },
  {
    id: 'db-credentials',
    category: 'Database Credentials',
    severity: 'high',
    confidence: 'high',
    regex:
      /(mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis|amqp|sqlserver|cockroachdb|clickhouse):\/\/([^\s:/@]+):([^\s:/@]+)@([^\s"'<>`]+)/gd,
    valueGroup: 3,
    prefix: () => '',
    explanation:
      'A database connection string with embedded credentials was detected. Committed connection strings expose direct database access.',
    remediation:
      'Move the connection string and credentials into environment variables or a secrets manager, use least-privilege database users, and never commit them.',
    mask: (_v, m) => `${m[1]}://${m[2]}:••••@${m[4]}`,
  },
]

// ---------------------------------------------------------------------------
// Generic "variable name implies a secret" rule — context-aware, conservative.
// ---------------------------------------------------------------------------

const GENERIC_RULE: Rule & { nameGroup: number } = {
  id: 'generic-secret',
  category: 'Hardcoded Secret',
  severity: 'medium',
  confidence: 'medium',
  nameGroup: 1,
  regex:
    /((?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|secret|client[_-]?secret|password|passwd|pwd|private[_-]?key|auth|credential|token))\s*(?:=|:)\s*(?:"([^"\n]+)"|'([^'\n]+)'|([A-Za-z0-9_\-+/=]{8,}))/gdi,
  valueGroup: 2,
  prefix: (v) => v.slice(0, 2),
  explanation:
    'A variable whose name suggests a secret (password, api_key, token, …) is assigned a hardcoded value in source code.',
  remediation:
    'Move this value to environment variables or a secrets manager and reference it at runtime so it is never committed.',
}

const GENERIC_LABELS: Record<string, string> = {
  'api_key': 'API Key',
  apikey: 'API Key',
  'access_token': 'Access Token',
  'auth_token': 'Auth Token',
  secret: 'Secret',
  'client_secret': 'Client Secret',
  password: 'Password',
  passwd: 'Password',
  pwd: 'Password',
  'private_key': 'Private Key',
  auth: 'Credential',
  credential: 'Credential',
  token: 'Token',
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const COMMON_WORDS = new Set([
  'password', 'passwd', 'pwd', 'secret', 'token', 'apikey', 'api_key', 'key',
  'null', 'none', 'undefined', 'true', 'false', 'default', 'example', 'test',
  'admin', 'changeme', 'anonymous', 'placeholder',
])

function computeLineStarts(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1)
  }
  return starts
}

function lineNumberAt(starts: number[], offset: number): number {
  let lo = 0
  let hi = starts.length - 1
  let ans = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (starts[mid] <= offset) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return ans + 1
}

function groupRange(m: RegExpExecArray, group: number): [number, number] | undefined {
  const idx = m.indices?.[group]
  return idx ? ([idx[0], idx[1]] as [number, number]) : undefined
}

/** Replace the middle of a secret with bullets, keeping a prefix + last 4 chars. */
function maskSecret(value: string, prefix: string): string {
  let head = prefix
  let tail = value
  if (value.startsWith(prefix)) {
    tail = value.slice(prefix.length)
  } else {
    head = value.slice(0, 2)
    tail = value.slice(2)
  }
  const tailLen = Math.min(4, tail.length)
  const end = tail.slice(tail.length - tailLen)
  const middle = tail.slice(0, tail.length - tailLen)
  const dots = '•'.repeat(Math.min(Math.max(middle.length, 4), 16))
  return head + dots + end
}

function isLikelyPlaceholder(value: string, name?: string): boolean {
  const v = value.trim()
  if (!v) return true
  if (v.length < 8) return true
  if (COMMON_WORDS.has(v.toLowerCase())) return true
  if (name && v.toLowerCase() === name.toLowerCase().replace(/[_-]/g, '')) return true
  // Placeholder-style prefixes.
  if (/^(your|my|the|example|sample|demo|dummy|fake|placeholder|replace[_-]?me|change[_-]?me|insert|add|put|fixme|todo)[\s_-]?/i.test(v)) return true
  // Repeated characters (xxxx, ----, ****).
  if (/^[-_=*x]+$/i.test(v)) return true
  if (/^x{4,}$/i.test(v)) return true
  // Environment-variable references.
  if (/^(process\.env|import\.meta\.env|os\.environ|os\.getenv|getenv|env\.get)\b/i.test(v)) return true
  if (/^ENV\[/i.test(v)) return true
  if (/^\$\{[A-Za-z0-9_]+\}$/.test(v)) return true
  // Bare all-caps identifier (a const reference, not a literal).
  if (/^[A-Z0-9_]+$/.test(v)) return true
  return false
}

function genericSeverity(name: string, value: string): { severity: Severity; confidence: Confidence } {
  const strong = /(password|passwd|pwd|secret|token|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key)/.test(
    name.toLowerCase(),
  )
  return {
    severity: strong && value.length >= 16 ? 'high' : 'medium',
    confidence: value.length >= 16 ? 'high' : 'medium',
  }
}

// ---------------------------------------------------------------------------
// Scanner
// ---------------------------------------------------------------------------

export function scanSource(source: string, fileName: string | null = null): Finding[] {
  const lineStarts = computeLineStarts(source)
  const claimed: Array<[number, number]> = []
  const findings: Finding[] = []
  let counter = 0

  const overlaps = (s: number, e: number) =>
    claimed.some(([cs, ce]) => s < ce && e > cs)

  // 1) Specific, high-signal rules (claim their ranges first to prevent
  //    the generic rule from double-reporting the same secret).
  for (const rule of SPECIFIC_RULES) {
    rule.regex.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = rule.regex.exec(source)) !== null) {
      const value = rule.valueGroup === 0 ? m[0] : (m[rule.valueGroup] ?? '')
      const range = groupRange(m, rule.valueGroup)
      if (!range || value.length === 0) {
        if (m.index === rule.regex.lastIndex) rule.regex.lastIndex++
        continue
      }
      const [s, e] = range
      if (overlaps(s, e)) {
        if (m.index === rule.regex.lastIndex) rule.regex.lastIndex++
        continue
      }
      claimed.push([s, e])
      const severity = typeof rule.severity === 'function' ? rule.severity(value) : rule.severity
      const confidence =
        typeof rule.confidence === 'function' ? rule.confidence(value) : rule.confidence
      findings.push({
        id: `${rule.id}-${lineNumberAt(lineStarts, s)}-${counter++}`,
        category: rule.category,
        severity,
        confidence,
        fileName,
        lineNumber: lineNumberAt(lineStarts, s),
        maskedValue: rule.mask ? rule.mask(value, m) : maskSecret(value, rule.prefix(value)),
        explanation: rule.explanation,
        remediation: rule.remediation,
      })
      if (m.index === rule.regex.lastIndex) rule.regex.lastIndex++
    }
  }

  // 2) Generic assignment rule — skip placeholders, env refs, and anything
  //    already claimed by a specific rule.
  GENERIC_RULE.regex.lastIndex = 0
  let gm: RegExpExecArray | null
  while ((gm = GENERIC_RULE.regex.exec(source)) !== null) {
    const name = (gm[GENERIC_RULE.nameGroup] ?? '').toLowerCase().replace(/[_-]/g, '')
    const valueGroup = gm[2] !== undefined ? 2 : gm[3] !== undefined ? 3 : 4
    const raw = gm[valueGroup] ?? ''
    const value = raw.replace(/^["']|["']$/g, '')
    const range = groupRange(gm, valueGroup)
    if (!range || value.length < 8) {
      if (gm.index === GENERIC_RULE.regex.lastIndex) GENERIC_RULE.regex.lastIndex++
      continue
    }
    const [s, e] = range
    if (overlaps(s, e)) {
      if (gm.index === GENERIC_RULE.regex.lastIndex) GENERIC_RULE.regex.lastIndex++
      continue
    }
    if (isLikelyPlaceholder(value, name)) {
      if (gm.index === GENERIC_RULE.regex.lastIndex) GENERIC_RULE.regex.lastIndex++
      continue
    }
    // Skip unquoted bare identifiers (e.g. `password = API_KEY_REF` or a
    // function-call reference) — those are references, not literals. Quoted
    // values are literals and are always worth evaluating.
    if (valueGroup === 4 && /^[A-Za-z][A-Za-z0-9_]*$/.test(value)) {
      if (gm.index === GENERIC_RULE.regex.lastIndex) GENERIC_RULE.regex.lastIndex++
      continue
    }
    claimed.push([s, e])
    const { severity, confidence } = genericSeverity(name, value)
    const label = GENERIC_LABELS[name] ?? 'Secret'
    findings.push({
      id: `generic-${lineNumberAt(lineStarts, s)}-${counter++}`,
      category: `Hardcoded ${label}`,
      severity,
      confidence,
      fileName,
      lineNumber: lineNumberAt(lineStarts, s),
      maskedValue: maskSecret(value, value.slice(0, 2)),
      explanation: GENERIC_RULE.explanation,
      remediation: GENERIC_RULE.remediation,
    })
    if (gm.index === GENERIC_RULE.regex.lastIndex) GENERIC_RULE.regex.lastIndex++
  }

  findings.sort((a, b) => a.lineNumber - b.lineNumber || a.category.localeCompare(b.category))
  return findings
}

/**
 * Look up a detection rule's explanation/remediation by the category label
 * stored on a saved finding (`scan_findings.type`). Pure read-only helper —
 * the detection engine itself is unchanged. Returns null for labels that
 * no longer map to a rule (older data), so callers can show an honest
 * "not recorded" instead of inventing text.
 */
export function ruleTextFor(category: string): { explanation: string; remediation: string } | null {
  const specific = SPECIFIC_RULES.find((rule) => rule.category === category)
  if (specific) return { explanation: specific.explanation, remediation: specific.remediation }
  // Generic findings are stored as "Hardcoded <label>" but share one rule.
  if (category.startsWith('Hardcoded ')) {
    return { explanation: GENERIC_RULE.explanation, remediation: GENERIC_RULE.remediation }
  }
  return null
}

export const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'medium', 'low']
