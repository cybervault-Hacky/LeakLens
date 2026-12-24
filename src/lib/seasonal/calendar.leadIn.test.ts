import { describe, expect, it } from 'vitest'
import { EVENT_CALENDAR } from './events'
import {
  LEAD_IN_DAYS,
  activeEvent,
  isInLeadIn,
  leadInEvent,
  nextOccurrenceStart,
  upcomingEvent,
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

describe('10-day lead-in activation', () => {
  it('activates Christmas exactly 10 days before Dec 24, not a day earlier', () => {
    const christmas = byId('christmas')
    expect(isInLeadIn(christmas, d(2026, 12, 13))).toBe(false) // 11 days before
    expect(isInLeadIn(christmas, d(2026, 12, 14))).toBe(true) // 10 days before
    expect(isInLeadIn(christmas, d(2026, 12, 23))).toBe(true)
    expect(isInLeadIn(christmas, d(2026, 12, 24))).toBe(false) // in-window, not lead-in
    expect(isInLeadIn(christmas, d(2026, 12, 26))).toBe(false)
  })

  it('leadInEvent respects country configuration', () => {
    // Christmas is not configured for India — a lead-in date yields nothing.
    expect(leadInEvent('IN', d(2026, 12, 14))).toBeNull()
    expect(leadInEvent('US', d(2026, 12, 14))?.id).toBe('christmas')
    expect(leadInEvent(null, d(2026, 12, 14))).toBeNull()
  })

  it('leadInEvent picks the highest-priority lead-in event', () => {
    // Dec 31 2026: New Year (global, priority 5) is in lead-in from Dec 21;
    // Christmas (priority 18) is also in lead-in — Christmas wins.
    expect(leadInEvent('US', d(2026, 12, 22))?.id).toBe('christmas')
    // After Christmas ends, New Year remains in lead-in.
    expect(leadInEvent('US', d(2026, 12, 28))?.id).toBe('new-year-global')
  })

  it('handles year boundaries — New Year lead-in starts Dec 21', () => {
    const newYear = byId('new-year-global')
    expect(isInLeadIn(newYear, d(2026, 12, 20))).toBe(false)
    expect(isInLeadIn(newYear, d(2026, 12, 21))).toBe(true)
    expect(activeEvent(null, d(2026, 12, 31))?.id).toBe('new-year-global')
    expect(activeEvent(null, d(2027, 1, 2))?.id).toBe('new-year-global')
    expect(activeEvent(null, d(2027, 1, 3))).toBeNull()
  })

  it('handles per-year festivals — Diwali 2026 lead-in from Oct 28', () => {
    const diwali = byId('diwali') // 2026 window: Nov 7–9
    expect(isInLeadIn(diwali, d(2026, 10, 27))).toBe(false)
    expect(isInLeadIn(diwali, d(2026, 10, 28))).toBe(true)
    expect(leadInEvent('IN', d(2026, 10, 28))?.id).toBe('diwali')
    // Germany has no lead-in event that day (Christmas is its only event).
    expect(leadInEvent('DE', d(2026, 10, 28))).toBeNull()
  })

  it('never returns a lead-in for an unknown year', () => {
    const holi = byId('holi') // per-year data ends 2028
    expect(isInLeadIn(holi, d(2029, 3, 10))).toBe(false)
    expect(nextOccurrenceStart(holi, d(2029, 1, 1))).toBeNull()
  })
})

describe('upcomingEvent', () => {
  it('reports the soonest event, its activation date and countdown', () => {
    const next = upcomingEvent('US', d(2026, 12, 1))
    expect(next?.event.id).toBe('christmas')
    expect(next?.start).toEqual(new Date(2026, 11, 24, 0, 0, 0, 0))
    expect(next?.activationDate).toEqual(new Date(2026, 11, 14, 0, 0, 0, 0))
    expect(next?.daysUntilActivation).toBe(13)
    expect(LEAD_IN_DAYS).toBe(10)
  })

  it('counts down to zero and beyond once eligible', () => {
    expect(upcomingEvent('US', d(2026, 12, 14))?.daysUntilActivation).toBe(0)
    expect(upcomingEvent('US', d(2026, 12, 20))?.daysUntilActivation).toBe(-6)
  })

  it('is country-scoped; GLOBAL events apply to any country', () => {
    expect(upcomingEvent('IN', d(2026, 12, 1))?.event.id).toBe('new-year-global')
    expect(upcomingEvent('ZZ', d(2026, 12, 1))?.event.id).toBe('new-year-global')
    expect(upcomingEvent(null, d(2026, 12, 1))?.event.id).toBe('new-year-global')
  })

  it('nextOccurrenceStart finds the next window even mid-year', () => {
    const thanksgiving = byId('us-thanksgiving')
    const range = nextOccurrenceStart(thanksgiving, d(2026, 1, 1))
    // 4th Thursday of November 2026 is Nov 26.
    expect(range?.start).toEqual(new Date(2026, 10, 26, 0, 0, 0, 0))
  })
})
