/**
 * Deterministic, rule-based scam & phishing analysis.
 *
 * This is NOT AI: every signal is a transparent, testable rule over the
 * submitted text/URL. No URL is ever fetched from the browser and no
 * message content is sent to any external provider. "No warnings" never
 * means "safe" — the result always carries the analysis limitations.
 */

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical'

export interface ScamSignal {
  id: string
  label: string
  detail: string
  weight: number
  category: 'url' | 'message'
}

export interface ScamAnalysis {
  riskLevel: RiskLevel
  score: number
  signals: ScamSignal[]
  nextSteps: string[]
  limitations: string[]
  normalizedUrl?: string
  isHttps?: boolean
}

const LIMITATIONS = [
  'Rule-based analysis only — no AI model and no live threat-intelligence feed is consulted.',
  'A clean result does not prove a site or message is safe; attackers constantly change tactics.',
  'This checker never opens the URL in your browser and never downloads files or scripts.',
  'Message checks inspect only the text you paste — sender addresses, headers, and attachments are not seen.',
]

const NEXT_STEPS: Record<RiskLevel, string[]> = {
  low: [
    'Treat the result as “no red flags found”, not as a guarantee.',
    'Keep using your browser’s built-in phishing warnings.',
    'When in doubt, visit the service by typing its address yourself instead of following links.',
  ],
  medium: [
    'Slow down — verify the request through a separate channel (call the organisation’s official number).',
    'Do not enter passwords, payment details, or one-time codes from this source.',
    'Check for look-alike spellings in the address before proceeding.',
  ],
  high: [
    'Do not click links, download attachments, or enter credentials from this source.',
    'Report it: forward suspicious emails to reportphishing@antiphishing.org or your provider.',
    'If you already entered details, change the password and check for unauthorised activity.',
  ],
  critical: [
    'Stop immediately — do not click, download, or reply.',
    'If you acted on it, change affected passwords from a clean device and enable two-factor authentication.',
    'Report the message/URL to your email provider and local fraud authority.',
  ],
}

const BRANDS: Array<{ name: string; domains: string[] }> = [
  { name: 'Google', domains: ['google.com', 'accounts.google.com', 'gmail.com'] },
  { name: 'Microsoft', domains: ['microsoft.com', 'outlook.com', 'live.com', 'office.com'] },
  { name: 'PayPal', domains: ['paypal.com'] },
  { name: 'Apple', domains: ['apple.com', 'icloud.com'] },
  { name: 'Amazon', domains: ['amazon.com', 'amazon.in'] },
  { name: 'Netflix', domains: ['netflix.com'] },
  { name: 'Instagram', domains: ['instagram.com'] },
  { name: 'Facebook', domains: ['facebook.com', 'meta.com'] },
  { name: 'Bank of America', domains: ['bankofamerica.com'] },
  { name: 'HDFC Bank', domains: ['hdfcbank.com'] },
  { name: 'SBI', domains: ['onlinesbi.sbi', 'sbi.co.in'] },
]

const SUSPICIOUS_TLDS = new Set(['zip', 'mov', 'top', 'xyz', 'club', 'online', 'site', 'click', 'link', 'tk', 'ml', 'cf', 'gq', 'work', 'loan'])

function levelFor(score: number): RiskLevel {
  if (score >= 70) return 'critical'
  if (score >= 45) return 'high'
  if (score >= 20) return 'medium'
  return 'low'
}

export function analyzeUrl(raw: string): ScamAnalysis {
  const signals: ScamSignal[] = []
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return {
      riskLevel: 'medium',
      score: 25,
      signals: [{ id: 'unparseable', label: 'URL could not be parsed', detail: 'The input is not a well-formed URL. Paste the full address, including https://', weight: 25, category: 'url' }],
      nextSteps: NEXT_STEPS.medium,
      limitations: LIMITATIONS,
    }
  }
  const host = url.hostname.toLowerCase()
  const normalizedUrl = url.toString()
  const isHttps = url.protocol === 'https:'
  if (!isHttps) {
    signals.push({ id: 'not-https', label: 'Not encrypted (http://)', detail: 'Credentials sent over http can be intercepted on the network.', weight: 15, category: 'url' })
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    signals.push({ id: 'ip-host', label: 'Address is an IP number, not a domain name', detail: 'Legitimate services almost never ask you to log in via a raw IP address.', weight: 30, category: 'url' })
  }
  if (host.startsWith('xn--')) {
    signals.push({ id: 'punycode', label: 'Punycode (internationalised) domain', detail: 'xn-- domains can disguise letters from other alphabets. Compare carefully with the real brand address.', weight: 25, category: 'url' })
  }
  if (host.includes('xn--')) {
    signals.push({ id: 'punycode-sub', label: 'Punycode label in domain', detail: 'A punycode label is often used to impersonate trusted brands.', weight: 20, category: 'url' })
  }
  const tld = host.split('.').pop() ?? ''
  if (SUSPICIOUS_TLDS.has(tld)) {
    signals.push({ id: 'suspicious-tld', label: `Unusual top-level domain (.${tld})`, detail: 'This TLD is frequently abused for phishing kits, though it is not proof by itself.', weight: 12, category: 'url' })
  }
  // Brand impersonation: brand name appears in host, but host is not the brand's domain.
  for (const brand of BRANDS) {
    const brandWord = brand.name.toLowerCase().replace(/\s+/g, '')
    const hostBare = host.replace(/[^a-z0-9]/g, '')
    if (hostBare.includes(brandWord) && !brand.domains.some((d) => host === d || host.endsWith(`.${d}`))) {
      signals.push({
        id: `brand-${brand.name}`,
        label: `Impersonates ${brand.name}`,
        detail: `The address mentions ${brand.name} but is not an official ${brand.name} domain.`,
        weight: 35,
        category: 'url',
      })
      break
    }
  }
  const subCount = host.split('.').length - 2
  if (subCount >= 2) {
    signals.push({ id: 'deep-subdomain', label: 'Many subdomains', detail: 'Stacked subdomains (a.b.c.example…) are a common way to hide the real domain at the end.', weight: 12, category: 'url' })
  }
  if (/@/.test(url.href) || url.username) {
    signals.push({ id: 'url-credentials', label: 'Embedded credentials in URL', detail: 'The part before @ is misleading; the real host is what follows the @.', weight: 20, category: 'url' })
  }
  if (url.pathname.includes('/login') || url.pathname.includes('/verify') || url.pathname.includes('/secure') || url.pathname.includes('/account')) {
    signals.push({ id: 'login-path', label: 'Login-style path', detail: 'A path suggesting sign-in is common in credential-harvesting pages.', weight: 8, category: 'url' })
  }
  if (host.includes('--') || /[^a-z0-9.-]/.test(host)) {
    signals.push({ id: 'odd-host', label: 'Unusual characters in hostname', detail: 'Look-alike characters and repeated dashes are used to mimic real domains.', weight: 12, category: 'url' })
  }
  const score = Math.min(100, signals.reduce((s, x) => s + x.weight, 0))
  return { riskLevel: levelFor(score), score, signals, nextSteps: NEXT_STEPS[levelFor(score)], limitations: LIMITATIONS, normalizedUrl, isHttps }
}

const MESSAGE_RULES: Array<{ id: string; label: string; detail: string; weight: number; re: RegExp }> = [
  { id: 'urgency', label: 'Creates urgency', detail: '“Act now” / “within 24 hours” pressure is a classic phishing tactic.', weight: 12, re: /\b(urgent|immediately|within\s+\d+\s*(hours?|minutes?)|act now|final notice|account (will be )?(closed|suspended|locked)|last chance)\b/i },
  { id: 'credential-request', label: 'Asks for passwords or codes', detail: 'Legitimate services do not ask for passwords or one-time codes by message.', weight: 35, re: /\b(enter (your )?(password|otp|pin|verification code)|confirm (your )?(password|account|identity)|share (your )?(password|otp|pin|code)|send (me )?(your )?(otp|code|pin))\b/i },
  { id: 'payment', label: 'Asks for payment or gift cards', detail: 'Requests for gift cards, crypto, or advance fees are almost always scams.', weight: 30, re: /\b(gift ?card|bitcoin|crypto|wire transfer|advance fee|pay (a )?fee|payment to (release|activate))\b/i },
  { id: 'prize', label: 'Promises a prize or winnings', detail: 'Lottery, inheritance, and “you won” messages are long-running advance-fee scams.', weight: 20, re: /\b(you (have )?won|congratulations.*(prize|reward|lottery)|inheritance|claim your (prize|reward|package))\b/i },
  { id: 'threat', label: 'Threatens consequences', detail: 'Threats of arrest, legal action, or account loss push people to act without thinking.', weight: 18, re: /\b(arrested|legal action|lawsuit|police|prosecution|penalty|fine of)\b/i },
  { id: 'generic-greeting', label: 'Generic greeting', detail: '“Dear customer” instead of your name suggests a mass-sent template.', weight: 8, re: /dear (customer|user|member|friend|valued)/i },
  { id: 'link-request', label: 'Pushes you to a link or attachment', detail: 'The link or attachment is where the harm usually happens — open it only if you independently verified the sender.', weight: 10, re: /\b(click (here|the link)|open (the )?attachment|download (the )?(file|invoice|document)|visit (this|the) (link|page))\b/i },
  { id: 'secret-request', label: 'Asks for personal or banking details', detail: 'Requests for account numbers, card details, or home address by message are high-risk.', weight: 28, re: /\b(bank account|card number|cvv|full (name|address)|date of birth|aadhaar|pan card|passport number)\b/i },
]

export function analyzeMessage(raw: string): ScamAnalysis {
  const text = raw.trim()
  if (!text) {
    return { riskLevel: 'low', score: 0, signals: [], nextSteps: NEXT_STEPS.low, limitations: LIMITATIONS }
  }
  const signals: ScamSignal[] = MESSAGE_RULES.filter((rule) => rule.re.test(text)).map(({ re: _re, ...rest }) => ({ ...rest, category: 'message' as const }))
  // A pasted URL inside the message gets the URL rules too.
  const urlMatch = text.match(/https?:\/\/[^\s<>"')]+/i)
  if (urlMatch) {
    for (const signal of analyzeUrl(urlMatch[0]).signals) {
      if (!signals.some((s) => s.id === signal.id)) signals.push(signal)
    }
  }
  const score = Math.min(100, signals.reduce((s, x) => s + x.weight, 0))
  return { riskLevel: levelFor(score), score, signals, nextSteps: NEXT_STEPS[levelFor(score)], limitations: LIMITATIONS }
}

export function analyzeEmail(raw: string): ScamAnalysis {
  // Email text is message rules plus header/identity anomalies.
  const analysis = analyzeMessage(raw)
  const extra: ScamSignal[] = []
  if (/from:\s*\S+@\S+/i.test(raw) && /reply[- ]?to:\s*\S+@\S+/i.test(raw)) {
    const from = raw.match(/from:\s*(\S+@\S+)/i)?.[1] ?? ''
    const replyTo = raw.match(/reply[- ]?to:\s*(\S+@\S+)/i)?.[1] ?? ''
    if (from && replyTo && from.split('@')[1]?.toLowerCase() !== replyTo.split('@')[1]?.toLowerCase()) {
      extra.push({ id: 'reply-to-mismatch', label: 'Reply-To domain differs from sender', detail: 'Replies would go somewhere other than the address shown as sender.', weight: 15, category: 'message' })
    }
  }
  if (/\bhtml\b|\bimage\b.*\b(attachment|embedded)\b/i.test(raw) && /attachment/i.test(raw)) {
    extra.push({ id: 'attachment', label: 'Attachment mentioned', detail: 'Attachments are the most common malware delivery method. Open only if you expected it.', weight: 8, category: 'message' })
  }
  const signals = [...analysis.signals, ...extra]
  const score = Math.min(100, signals.reduce((s, x) => s + x.weight, 0))
  return { ...analysis, riskLevel: levelFor(score), score, signals }
}

export function analyzeLinkExplanation(raw: string): ScamAnalysis {
  const analysis = analyzeUrl(raw)
  return {
    ...analysis,
    nextSteps: [
      'Read the real domain from right to left: only the part after the last dot before .com/.co.in-style suffix is the owner.',
      'Hover (desktop) or long-press (mobile) before tapping to preview the true destination.',
      ...analysis.nextSteps,
    ],
  }
}

export const RISK_LABEL: Record<RiskLevel, string> = {
  low: 'Low risk',
  medium: 'Medium risk',
  high: 'High risk',
  critical: 'Critical risk',
}
