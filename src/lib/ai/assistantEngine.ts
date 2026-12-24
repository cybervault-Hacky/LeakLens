/**
 * Deterministic assistant engine — verified product knowledge only.
 *
 * Used until a real AI provider (Gemini / Groq) is configured. Answers are
 * predefined, grounded in the actual LeakLens feature set, and never claim
 * to be AI-generated. The engine matches intent by keywords, returns the
 * best-matching help entry plus follow-ups, and falls back to a curated
 * menu instead of hallucinating.
 */

export interface AssistantAnswer {
  reply: string
  suggestions: string[]
}

interface HelpEntry {
  id: string
  keywords: string[]
  reply: string
  suggestions: string[]
}

export const SUGGESTED_QUESTIONS = [
  'How do I run a secret scan?',
  'What does a Critical finding mean?',
  'How do I check a suspicious link?',
  'How do I add a family member?',
  'Is my code uploaded to a server?',
  'How do I enable dark mode?',
]

const ENTRIES: HelpEntry[] = [
  {
    id: 'secret-scan',
    keywords: ['secret scan', 'run a scan', 'scan my code', 'paste code', 'upload file', 'secret scanner'],
    reply:
      'Go to **Secret Scanner** and paste code or upload files, then press **Scan for Secrets**. ' +
      'The engine runs entirely in your browser and shows masked findings (file, line, severity). ' +
      'Sign in first if you want the scan saved to Scan History — saving stores only metadata and masked values.',
    suggestions: ['What does a Critical finding mean?', 'Is my code uploaded to a server?', 'How do I check a suspicious link?'],
  },
  {
    id: 'critical',
    keywords: ['critical', 'severity', 'what does critical mean', 'finding mean'],
    reply:
      'Severity reflects how dangerous an exposed secret likely is: **Critical** (live private keys, payment keys), ' +
      '**High** (cloud or GitHub tokens), **Medium** (API keys in config), **Low** (generic credentials). ' +
      'Treat Critical and High as urgent: rotate the credential at the provider first, then remove it from code.',
    suggestions: ['How do I run a secret scan?', 'How do I fix a finding?', 'How do I check a suspicious link?'],
  },
  {
    id: 'fix-finding',
    keywords: ['fix', 'remediate', 'rotate', 'remove secret', 'resolve finding'],
    reply:
      '1. Rotate/revoke the exposed credential at its provider (revocation beats deletion). ' +
      '2. Remove the value from code and history, then scan again. ' +
      '3. Move secrets to environment variables or a secret manager. ' +
      '4. Mark the finding **Resolved** in Findings Center once verified — states are stored per account.',
    suggestions: ['What does a Critical finding mean?', 'How do I run a secret scan?'],
  },
  {
    id: 'privacy-code',
    keywords: ['uploaded', 'privacy', 'server', 'send my code', 'data stored', 'where is my code'],
    reply:
      'No. Secret scanning runs **entirely in your browser** — source code and unmasked secrets are never ' +
      'sent to a server. History stores only scan metadata (name, date, counts, severity) and masked finding values.',
    suggestions: ['How do I run a secret scan?', 'How do I enable dark mode?'],
  },
  {
    id: 'scam',
    keywords: ['suspicious link', 'phishing', 'scam', 'fake email', 'check a link', 'suspicious message'],
    reply:
      'Open the **Scam & Phishing Checker** and paste a URL, message, or email. It runs deterministic, rule-based ' +
      'checks (URL structure, punycode/homographs, urgency and credential-request patterns) and explains each warning. ' +
      'No AI model is involved yet, and no warning means *not flagged* — never a guarantee that a site is safe.',
    suggestions: ['How do I run a secret scan?', 'What does a Critical finding mean?'],
  },
  {
    id: 'footprint',
    keywords: ['footprint', 'privacy check', 'exposure', 'public profile'],
    reply:
      'The **Digital Footprint** checker reviews public URLs **you** submit after explicit consent. It flags exposure ' +
      'indicators (contact details in links, public profile URLs) and gives a privacy hygiene checklist. ' +
      'It does not scrape private accounts or search breach databases.',
    suggestions: ['How do I check a suspicious link?', 'How do I add a family member?'],
  },
  {
    id: 'family',
    keywords: ['family', 'family member', 'invite', 'parent', 'children', 'kids'],
    reply:
      'In **Family Safety**, create a family group, then invite members by email. Each invitee must accept — no one is ' +
      'added without consent. Roles are Owner, Admin, or Member; members never see each other’s private scans or ' +
      'reports. Owners can remove members and revoke invitations at any time.',
    suggestions: ['How do I check a suspicious link?', 'How do I run a secret scan?'],
  },
  {
    id: 'dark-mode',
    keywords: ['dark mode', 'theme', 'light mode', 'system theme'],
    reply:
      'Go to **Settings → Appearance** and choose **Light**, **Dark**, or **System** (follows your device). ' +
      'There is also a quick theme toggle in the sidebar. Your choice is saved on this device and applies to every page.',
    suggestions: ['How do I run a secret scan?', 'What does a Critical finding mean?'],
  },
  {
    id: 'website',
    keywords: ['website security', 'ssl', 'headers', 'dns', 'domain', 'certificate'],
    reply:
      'In **Website Security**, verify domain ownership with the DNS TXT record, then run a scan. The server-side ' +
      'scanner checks SSL/TLS, security headers, DNS/email records (SPF/DMARC/CAA), cookies and exposure. ' +
      'Verified domains can be scheduled for recurring checks under **Scheduled Scans**.',
    suggestions: ['What does a Critical finding mean?', 'How do I check a suspicious link?'],
  },
  {
    id: 'guardian',
    keywords: ['guardian', 'monitoring', 'alert', 'incident', 'platform health'],
    reply:
      '**Guardian AI** shows the real telemetry available to your account: scheduled-scan failures, unread ' +
      'notification alerts, and your verified domains’ posture. Guardian only **detects and recommends** — ' +
      'it never suspends accounts, deletes data, or changes policies; those always need human approval.',
    suggestions: ['How do I run a secret scan?', 'How do I check a suspicious link?'],
  },
  {
    id: 'login-google',
    keywords: ['google', 'sign in', 'login', 'account', 'password reset'],
    reply:
      'Sign in with email and password or **Continue with Google** on the sign-in page. Forgot your password? ' +
      'Use **Forgot password?** to receive a reset link. Sessions persist across refreshes, and your data is ' +
      'isolated to your account by row-level security.',
    suggestions: ['Is my code uploaded to a server?', 'How do I enable dark mode?'],
  },
  {
    id: 'scheduled',
    keywords: ['schedule', 'scheduled scan', 'automatic', 'recurring'],
    reply:
      'In **Scheduled Scans**, pick a verified domain, frequency (daily / weekly / monthly), time and timezone. ' +
      'The server computes the next run, enforces ownership, and emails/alerts you on failures. Pause or delete ' +
      'schedules any time — nothing runs without your setup.',
    suggestions: ['How do I run a secret scan?', 'What does a Critical finding mean?'],
  },
]

export function answerQuestion(rawQuestion: string): AssistantAnswer {
  const q = rawQuestion.toLowerCase().trim()
  if (!q) {
    return {
      reply: 'Ask me about LeakLens — for example, how to run a scan, what a finding means, or how to check a suspicious link.',
      suggestions: SUGGESTED_QUESTIONS,
    }
  }
  let best: HelpEntry | null = null
  let bestScore = 0
  for (const entry of ENTRIES) {
    const score = entry.keywords.reduce((sum, kw) => sum + (q.includes(kw) ? kw.split(' ').length : 0), 0)
    if (score > bestScore) {
      bestScore = score
      best = entry
    }
  }
  if (best && bestScore > 0) {
    return { reply: best.reply, suggestions: best.suggestions }
  }
  return {
    reply:
      'I don’t have a verified answer for that yet — this assistant runs on a built-in knowledge base, not a live AI model. ' +
      'Try one of these, or use **Help & Tutorial** for the full guide. When an AI provider is connected, I’ll be able to answer more broadly.',
    suggestions: SUGGESTED_QUESTIONS,
  }
}
