/**
 * Digital Footprint analysis — deterministic and consent-gated.
 *
 * Only URLs the user submits (public profile / public page links) are
 * analysed, and only structurally: what the link itself exposes. No
 * scraping, no login bypass, no breach-database lookups, and no claims of
 * dark-web coverage. Anything beyond structural checks is reported as
 * "not checked".
 */

export interface FootprintSignal {
  id: string
  label: string
  detail: string
  severity: 'low' | 'medium' | 'high'
}

export interface FootprintAnalysis {
  url: string
  host: string
  signals: FootprintSignal[]
  /** What this check actually did — always shown to the user. */
  checked: string[]
  notChecked: string[]
  recommendations: string[]
}

export const FOOTPRINT_CHECKLIST = [
  'Use a separate email address for public sign-ups and profiles.',
  'Set new profiles to private by default, then review each sharing setting.',
  'Remove phone numbers and home addresses from public bios and listings.',
  'Turn off location tagging and precise location sharing in photos.',
  'Review app permissions: camera, microphone, contacts, and location.',
  'Use unique passwords per service and enable two-factor authentication.',
  'Search your own name periodically to see what is publicly findable.',
  'Delete old accounts you no longer use.',
]

const CHECKED = [
  'Link structure: protocol, host, and path shape of the submitted URL.',
  'Whether contact details (email / phone-like patterns) appear in the URL itself.',
  'Whether the URL looks like a public profile, listing, or social page.',
]

const NOT_CHECKED = [
  'The contents of the linked page (no page is fetched or scraped).',
  'Breach or dark-web databases — LeakLens has no authorised data source for this.',
  'Private accounts, login-protected pages, or other people’s information.',
  'What third-party sites have stored about you.',
]

export function analyzePublicUrl(raw: string): FootprintAnalysis | null {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const host = url.hostname.toLowerCase()
  const signals: FootprintSignal[] = []
  const path = url.pathname.toLowerCase()
  const full = url.toString()

  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(full)) {
    signals.push({ id: 'email-in-url', label: 'Email address visible in the link', detail: 'Anyone with this link can harvest the email address for spam and phishing.', severity: 'high' })
  }
  if (/\b(?:\+?\d[\d\s().-]{7,}\d)\b/.test(full)) {
    signals.push({ id: 'phone-in-url', label: 'Phone-number-like pattern in the link', detail: 'Phone numbers in URLs are easily scraped and used for SIM-swap and spam attacks.', severity: 'high' })
  }
  if (url.protocol === 'http:') {
    signals.push({ id: 'http-only', label: 'Not encrypted (http://)', detail: 'Public links over plain http can be observed or altered in transit.', severity: 'medium' })
  }
  if (/(profile|user|u\/|users\/|member|people|listing|property|for-sale|classified)/.test(path)) {
    signals.push({ id: 'public-profile', label: 'Looks like a public profile or listing', detail: 'Public profiles aggregate name, photo, location and interests in one place.', severity: 'medium' })
  }
  if (/(maps|location|lat=|lng=|geo:)/i.test(full)) {
    signals.push({ id: 'location-hint', label: 'Location information in the link', detail: 'Coordinates or map links reveal where you (or a home) are.', severity: 'medium' })
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    signals.push({ id: 'ip-host', label: 'Raw IP address instead of a domain', detail: 'IP-based links are harder to attribute and often less trustworthy.', severity: 'low' })
  }
  const recommendations = signals.length === 0
    ? ['No exposure indicators were found in the link itself. Still review the linked page’s privacy settings.', ...FOOTPRINT_CHECKLIST.slice(0, 4)]
    : [...FOOTPRINT_CHECKLIST]
  return { url: url.toString(), host, signals, checked: CHECKED, notChecked: NOT_CHECKED, recommendations }
}

export function footprintExposureLevel(signals: FootprintSignal[]): 'low' | 'medium' | 'high' {
  if (signals.some((s) => s.severity === 'high')) return 'high'
  if (signals.some((s) => s.severity === 'medium')) return 'medium'
  return 'low'
}
