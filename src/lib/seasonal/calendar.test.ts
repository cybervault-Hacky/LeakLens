import { describe, expect, it } from 'vitest'
import { EVENT_CALENDAR } from './events'
import {
  activeEvent,
  eventMatchesCountry,
  isEventActive,
  normalizeCountry,
  windowRange,
} from './calendar'

/** Local noon on a calendar date — immune to timezone shifts. */
function d(year: number, month: number, day: number): Date {
  return new Date(year, month - 1, day, 12, 0, 0, 0)
}

const byId = (id: string) => {
  const e = EVENT_CALENDAR.find((x) => x.id === id)
  if (!e) throw new Error(`missing event ${id}`)
  return e
}

describe('normalizeCountry', () => {
  it('uppercases and validates ISO alpha-2 codes', () => {
    expect(normalizeCountry('in')).toBe('IN')
    expect(normalizeCountry(' US ')).toBe('US')
    expect(normalizeCountry('usa')).toBeNull()
    expect(normalizeCountry('1')).toBeNull()
    expect(normalizeCountry('')).toBeNull()
    expect(normalizeCountry(null)).toBeNull()
    expect(normalizeCountry(undefined)).toBeNull()
    expect(normalizeCountry(42 as unknown as string)).toBeNull()
  })
})

describe('country matching', () => {
  it('never assumes every country celebrates the same festival', () => {
    // Diwali on its 2026 date: active for India…
    expect(activeEvent('IN', d(2026, 11, 8))?.id).toBe('diwali')
    // …but a US visitor gets nothing that day.
    expect(activeEvent('US', d(2026, 11, 8))).toBeNull()
    // Independence Day (India) vs the US on the same date.
    expect(activeEvent('IN', d(2026, 8, 15))?.id).toBe('india-independence')
    expect(activeEvent('US', d(2026, 8, 15))).toBeNull()
    // Thanksgiving is US-only.
    expect(activeEvent('US', d(2026, 11, 26))?.id).toBe('us-thanksgiving')
    expect(activeEvent('GB', d(2026, 11, 26))).toBeNull()
  })

  it('matches GLOBAL events for any (or no) country', () => {
    expect(activeEvent(null, d(2026, 12, 31))?.id).toBe('new-year-global')
    expect(activeEvent('ZZ', d(2026, 12, 31))?.id).toBe('new-year-global')
    expect(eventMatchesCountry(byId('new-year-global'), null)).toBe(true)
    expect(eventMatchesCountry(byId('diwali'), 'NP')).toBe(true)
    expect(eventMatchesCountry(byId('diwali'), 'US')).toBe(false)
  })

  it('an unknown country only ever matches GLOBAL events', () => {
    expect(activeEvent('NOT_A_CODE', d(2026, 11, 8))).toBeNull()
    expect(activeEvent('NOT_A_CODE', d(2026, 12, 31))?.id).toBe('new-year-global')
  })
})

describe('date windows', () => {
  it('fixed windows include both endpoints and exclude neighbours', () => {
    expect(isEventActive(byId('christmas'), d(2026, 12, 24))).toBe(true)
    expect(isEventActive(byId('christmas'), d(2026, 12, 26))).toBe(true)
    expect(isEventActive(byId('christmas'), d(2026, 12, 23))).toBe(false)
    expect(isEventActive(byId('christmas'), d(2026, 12, 27))).toBe(false)
  })

  it('rollover windows span the new year (Dec 31 → Jan 2)', () => {
    expect(isEventActive(byId('new-year-global'), d(2026, 12, 31))).toBe(true)
    expect(isEventActive(byId('new-year-global'), d(2027, 1, 1))).toBe(true)
    expect(isEventActive(byId('new-year-global'), d(2027, 1, 2))).toBe(true)
    expect(isEventActive(byId('new-year-global'), d(2027, 1, 3))).toBe(false)
    // …and the window that started LAST year still matches in January.
    expect(activeEvent('JP', d(2027, 1, 1))?.id).toBe('jpn-new-year') // JP priority
    expect(activeEvent('US', d(2027, 1, 1))?.id).toBe('new-year-global')
  })

  it('computes the 4th Thursday of November (Thanksgiving) per year', () => {
    const tg = byId('us-thanksgiving')
    expect(isEventActive(tg, d(2025, 11, 27))).toBe(true) // 4th Thu 2025
    expect(isEventActive(tg, d(2026, 11, 26))).toBe(true) // 4th Thu 2026
    expect(isEventActive(tg, d(2027, 11, 25))).toBe(true) // 4th Thu 2027
    expect(isEventActive(tg, d(2028, 11, 23))).toBe(true) // 4th Thu 2028
    // Duration covers Friday, not Wednesday.
    expect(isEventActive(tg, d(2026, 11, 27))).toBe(true)
    expect(isEventActive(tg, d(2026, 11, 25))).toBe(false)
    const range = windowRange(tg.window, 2026)
    expect(range?.start.getDate()).toBe(26)
    expect(range?.end.getDate()).toBe(27)
  })

  it('per-year festivals are inert in years without configured dates', () => {
    // Diwali configured for 2025–2028 only — 2030 must produce nothing.
    expect(isEventActive(byId('diwali'), d(2030, 11, 8))).toBe(false)
    expect(activeEvent('IN', d(2030, 11, 8))).toBeNull()
    // …while the configured 2026 window (Nov 7–9) works.
    expect(isEventActive(byId('diwali'), d(2026, 11, 7))).toBe(true)
    expect(isEventActive(byId('diwali'), d(2026, 11, 9))).toBe(true)
    expect(isEventActive(byId('diwali'), d(2026, 11, 10))).toBe(false)
  })

  it('Chinese New Year uses the published per-year dates', () => {
    expect(activeEvent('CN', d(2026, 2, 17))?.id).toBe('chinese-new-year')
    expect(activeEvent('HK', d(2027, 2, 6))?.id).toBe('chinese-new-year')
    expect(activeEvent('CN', d(2026, 2, 22))).toBeNull()
    expect(activeEvent('US', d(2026, 2, 17))).toBeNull()
  })

  it('Holi uses the published per-year dates', () => {
    expect(activeEvent('IN', d(2026, 3, 4))?.id).toBe('holi')
    expect(activeEvent('NP', d(2027, 3, 22))?.id).toBe('holi')
    expect(activeEvent('IN', d(2026, 3, 20))).toBeNull()
  })
})

describe('overlap resolution', () => {
  it('picks exactly one event — the higher priority wins', () => {
    // Jan 1: Japanese New Year (prio 20) overlaps global New Year (prio 5).
    const winner = activeEvent('JP', d(2026, 1, 1))
    expect(winner?.id).toBe('jpn-new-year')
    // Non-JP visitors on the same day get the global event instead.
    expect(activeEvent('US', d(2026, 1, 1))?.id).toBe('new-year-global')
    // Never two events at once.
    const active = EVENT_CALENDAR.filter(
      (e) => eventMatchesCountry(e, 'JP') && isEventActive(e, d(2026, 1, 1)),
    )
    expect(active.length).toBe(2) // both match…
    expect(activeEvent('JP', d(2026, 1, 1))).not.toBeNull() // …but one winner
  })

  it('returns null when nothing applies', () => {
    expect(activeEvent('US', d(2026, 6, 15))).toBeNull()
    expect(activeEvent(null, d(2026, 6, 15))).toBeNull()
  })
})
