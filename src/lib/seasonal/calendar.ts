import { EVENT_CALENDAR } from './events'
import type { DateWindow, SeasonalEvent } from './types'

/**
 * Event calendar resolution: turns a configured DateWindow into local-date
 * membership tests and picks the single event a visitor should see.
 *
 * Rules enforced here:
 *  - country matching is exact — no festival is assumed universal;
 *  - overlapping windows resolve to ONE event (highest priority);
 *  - unknown years for variable-date festivals produce no event;
 *  - everything is evaluated against an injected date (testable, no
 *    hidden clock reads in logic).
 */

const ISO_COUNTRY = /^[A-Z]{2}$/

export function normalizeCountry(code: string | null | undefined): string | null {
  if (typeof code !== 'string') return null
  const up = code.trim().toUpperCase()
  return ISO_COUNTRY.test(up) ? up : null
}

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

function daysInMonth(year: number, month: number): number {
  return month === 2 && isLeap(year) ? 29 : DAYS_IN_MONTH[month - 1]
}

/** Local midnight for (year, month1-12, day). */
function localDate(year: number, month: number, day: number): Date {
  return new Date(year, month - 1, day, 0, 0, 0, 0)
}

/** Inclusive [start, end] local dates a window covers in `year`, or null. */
export function windowRange(
  window: DateWindow,
  year: number,
): { start: Date; end: Date } | null {
  if (window.kind === 'fixed') {
    const [sm, sd] = window.start
    const [em, ed] = window.end
    if (sm <= em) {
      // Same-year range.
      if (sd > daysInMonth(year, sm) || ed > daysInMonth(year, em)) return null
      return { start: localDate(year, sm, sd), end: localDate(year, em, ed) }
    }
    // Year rollover (e.g. Dec 31 → Jan 2): spans into the next year.
    if (sd > daysInMonth(year, sm)) return null
    const start = localDate(year, sm, sd)
    const end = localDate(year + 1, em, ed)
    return { start, end }
  }

  if (window.kind === 'nth-weekday') {
    const { month, weekday, nth, durationDays } = window
    // Find the first `weekday` of the month, then step to the nth one.
    const first = localDate(year, month, 1)
    let day = 1 + ((weekday - first.getDay() + 7) % 7)
    day += (nth - 1) * 7
    if (day > daysInMonth(year, month)) return null
    const start = localDate(year, month, day)
    const end = new Date(start)
    end.setDate(end.getDate() + durationDays - 1)
    return { start, end }
  }

  // per-year
  const range = window.years[String(year)]
  if (!range) return null
  const [[sm, sd], [em, ed]] = range
  if (sd > daysInMonth(year, sm) || ed > daysInMonth(year, em)) return null
  return { start: localDate(year, sm, sd), end: localDate(year, em, ed) }
}

function inRange(date: Date, range: { start: Date; end: Date }): boolean {
  const t = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  return t >= range.start.getTime() && t <= range.end.getTime()
}

/** True when `date` falls inside the event's configured window (any relevant year). */
export function isEventActive(event: SeasonalEvent, date: Date): boolean {
  const year = date.getFullYear()
  // Check this year and — for rollover windows — the previous year too,
  // so Jan 1 still matches a window that began Dec 31.
  for (const y of [year - 1, year]) {
    const range = windowRange(event.window, y)
    if (range && inRange(date, range)) return true
  }
  return false
}

export function eventMatchesCountry(event: SeasonalEvent, country: string | null): boolean {
  if (event.countries === 'GLOBAL') return true
  const cc = normalizeCountry(country)
  return cc !== null && event.countries.includes(cc)
}

/**
 * The single event a visitor should celebrate right now: in-window,
 * country-relevant, highest priority (overlap → one winner). Returns null
 * when nothing applies — the UI then shows zero decorations.
 */
export function activeEvent(
  country: string | null,
  date: Date,
  calendar: SeasonalEvent[] = EVENT_CALENDAR,
): SeasonalEvent | null {
  const cc = normalizeCountry(country)
  const active = calendar.filter(
    (e) => eventMatchesCountry(e, cc) && isEventActive(e, date),
  )
  if (active.length === 0) return null
  // Priority first, then calendar order for stable ties.
  let winner = active[0]
  let winnerIdx = calendar.indexOf(active[0])
  for (let i = 1; i < active.length; i += 1) {
    const idx = calendar.indexOf(active[i])
    if (active[i].priority > winner.priority || (active[i].priority === winner.priority && idx < winnerIdx)) {
      winner = active[i]
      winnerIdx = idx
    }
  }
  return winner
}
