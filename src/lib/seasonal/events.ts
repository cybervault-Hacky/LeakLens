import type { SeasonalEvent } from './types'

/**
 * The configurable event calendar — the SINGLE source of seasonal truth.
 *
 * UI components never hardcode dates; they resolve events through
 * `activeEvent()` in calendar.ts. Add or adjust events here only.
 *
 * Date sources (verified December 2026):
 *  - Fixed-date holidays: civil calendars.
 *  - Diwali (Lakshmi Puja): Drik Panchang / timeanddate tables — windows
 *    are ±1 day because regional panchangs can differ by a day.
 *  - Holi (Rangwali Holi): Hindu lunisolar tables — ±1 day windows.
 *  - Chinese New Year: Hong Kong Observatory / State Council tables.
 *  - Thanksgiving: computed (4th Thursday of November) — never hardcoded.
 *  - Sakura: an approximate configured window (mid-March to mid-April);
 *    bloom dates vary by year and region, so the window is deliberately
 *    generous and is documented as approximate.
 *
 * Years covered for variable-date festivals: 2025–2029. An unknown year
 * yields NO event — safe by default rather than celebrating on a guess.
 */
export const EVENT_CALENDAR: SeasonalEvent[] = [
  {
    id: 'new-year-global',
    name: 'New Year',
    countries: 'GLOBAL',
    theme: 'sparkle',
    priority: 5,
    window: { kind: 'fixed', start: [12, 31], end: [1, 2] },
    summary: 'Dec 31 – Jan 2 (worldwide)',
  },
  {
    id: 'jpn-new-year',
    name: 'Japanese New Year',
    countries: ['JP'],
    theme: 'japan-newyear',
    priority: 20, // beats the global New Year for Japanese visitors
    window: { kind: 'fixed', start: [1, 1], end: [1, 3] },
    summary: 'Jan 1 – Jan 3 (Japan)',
  },
  {
    id: 'republic-day-in',
    name: 'Republic Day (India)',
    countries: ['IN'],
    theme: 'india-tricolor',
    priority: 15,
    window: { kind: 'fixed', start: [1, 25], end: [1, 27] },
    summary: 'Jan 25 – Jan 27 (India)',
  },
  {
    id: 'chinese-new-year',
    name: 'Chinese New Year',
    countries: ['CN', 'TW', 'HK', 'SG', 'MY'],
    theme: 'lunar-newyear',
    priority: 25,
    window: {
      kind: 'per-year',
      years: {
        '2025': [
          [1, 29],
          [2, 2],
        ],
        '2026': [
          [2, 17],
          [2, 21],
        ],
        '2027': [
          [2, 6],
          [2, 10],
        ],
        '2028': [
          [1, 26],
          [1, 30],
        ],
        '2029': [
          [2, 13],
          [2, 17],
        ],
      },
    },
    summary: '5 days from lunar New Year (dates vary, 2025–2029)',
  },
  {
    id: 'sakura',
    name: 'Sakura season',
    countries: ['JP'],
    theme: 'sakura',
    priority: 8,
    // Approximate configured window — bloom timing varies yearly/regionally.
    window: { kind: 'fixed', start: [3, 15], end: [4, 20] },
    summary: 'Mar 15 – Apr 20, approximate (Japan)',
  },
  {
    id: 'holi',
    name: 'Holi',
    countries: ['IN', 'NP', 'BD'],
    theme: 'holi',
    priority: 30,
    window: {
      kind: 'per-year',
      years: {
        '2025': [
          [3, 13],
          [3, 15],
        ],
        '2026': [
          [3, 3],
          [3, 5],
        ],
        '2027': [
          [3, 21],
          [3, 23],
        ],
        '2028': [
          [3, 10],
          [3, 12],
        ],
      },
    },
    summary: 'Around Rangwali Holi (dates vary, 2025–2028)',
  },
  {
    id: 'us-independence',
    name: 'Independence Day (US)',
    countries: ['US'],
    theme: 'independence',
    priority: 15,
    window: { kind: 'fixed', start: [7, 3], end: [7, 5] },
    summary: 'Jul 3 – Jul 5 (United States)',
  },
  {
    id: 'india-independence',
    name: 'Independence Day (India)',
    countries: ['IN'],
    theme: 'india-tricolor',
    priority: 15,
    window: { kind: 'fixed', start: [8, 14], end: [8, 16] },
    summary: 'Aug 14 – Aug 16 (India)',
  },
  {
    id: 'halloween',
    name: 'Halloween',
    countries: ['US', 'CA', 'GB', 'IE', 'AU', 'NZ'],
    theme: 'halloween',
    priority: 12,
    window: { kind: 'fixed', start: [10, 30], end: [11, 1] },
    summary: 'Oct 30 – Nov 1',
  },
  {
    id: 'diwali',
    name: 'Diwali',
    countries: ['IN', 'NP', 'LK', 'SG', 'MY', 'FJ'],
    theme: 'diwali',
    priority: 30,
    window: {
      kind: 'per-year',
      years: {
        '2025': [
          [10, 19],
          [10, 21],
        ],
        '2026': [
          [11, 7],
          [11, 9],
        ],
        '2027': [
          [10, 28],
          [10, 30],
        ],
        '2028': [
          [10, 16],
          [10, 18],
        ],
      },
    },
    summary: 'Around Lakshmi Puja (dates vary, 2025–2028)',
  },
  {
    id: 'us-thanksgiving',
    name: 'Thanksgiving',
    countries: ['US'],
    theme: 'autumn',
    priority: 14,
    // Computed each year — never hardcoded in UI.
    window: { kind: 'nth-weekday', month: 11, weekday: 4, nth: 4, durationDays: 2 },
    summary: '4th Thursday of November + Friday (United States)',
  },
  {
    id: 'christmas',
    name: 'Christmas',
    countries: [
      'US',
      'CA',
      'GB',
      'IE',
      'DE',
      'FR',
      'ES',
      'IT',
      'NL',
      'SE',
      'NO',
      'DK',
      'FI',
      'PL',
      'AU',
      'NZ',
    ],
    theme: 'winter',
    priority: 18,
    window: { kind: 'fixed', start: [12, 24], end: [12, 26] },
    summary: 'Dec 24 – Dec 26',
  },
]

/** Countries with at least one calendar entry — for the manual preference. */
export const SUPPORTED_COUNTRIES: Array<{ code: string; name: string }> = (() => {
  const names: Record<string, string> = {
    AU: 'Australia',
    BD: 'Bangladesh',
    CA: 'Canada',
    CN: 'China',
    DK: 'Denmark',
    DE: 'Germany',
    ES: 'Spain',
    FI: 'Finland',
    FJ: 'Fiji',
    FR: 'France',
    HK: 'Hong Kong',
    IE: 'Ireland',
    IN: 'India',
    IT: 'Italy',
    JP: 'Japan',
    LK: 'Sri Lanka',
    MY: 'Malaysia',
    NP: 'Nepal',
    NL: 'Netherlands',
    NZ: 'New Zealand',
    NO: 'Norway',
    PL: 'Poland',
    SE: 'Sweden',
    SG: 'Singapore',
    TW: 'Taiwan',
    US: 'United States',
    GB: 'United Kingdom',
  }
  const codes = new Set<string>()
  for (const e of EVENT_CALENDAR) {
    if (e.countries !== 'GLOBAL') for (const c of e.countries) codes.add(c)
  }
  return [...codes]
    .sort()
    .map((code) => ({ code, name: names[code] ?? code }))
})()
