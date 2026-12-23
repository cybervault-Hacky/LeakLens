import { DEFAULT_PREFERENCE, type SeasonalPreference } from './types'

/**
 * Seasonal preference store — device-local, corrupt-proof, observable.
 * Key: `leaklens.seasonal.v1`. Writes are best-effort; reads always fall
 * back to a valid default so the UI never breaks on bad storage.
 */

export const PREFERENCE_KEY = 'leaklens.seasonal.v1'

type Listener = () => void
const listeners = new Set<Listener>()

const MODES = new Set(['automatic', 'on', 'off'])
const ISO_COUNTRY = /^[A-Z]{2}$/

function storage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/** Sanitize any parsed value into a valid preference (never throws). */
export function coercePreference(raw: unknown): SeasonalPreference {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ...DEFAULT_PREFERENCE }
  }
  const o = raw as Record<string, unknown>
  const rawMode = typeof o.mode === 'string' ? o.mode.toLowerCase() : ''
  const mode = MODES.has(rawMode) ? (rawMode as SeasonalPreference['mode']) : DEFAULT_PREFERENCE.mode
  const country =
    typeof o.country === 'string' && ISO_COUNTRY.test(o.country.trim().toUpperCase())
      ? o.country.trim().toUpperCase()
      : null
  const previewEventId = typeof o.previewEventId === 'string' && o.previewEventId !== ''
    ? o.previewEventId
    : null
  return {
    mode: mode as SeasonalPreference['mode'],
    country,
    previewEventId,
  }
}

export function loadSeasonalPreference(): SeasonalPreference {
  const s = storage()
  if (!s) return { ...DEFAULT_PREFERENCE }
  try {
    const raw = s.getItem(PREFERENCE_KEY)
    if (!raw) return { ...DEFAULT_PREFERENCE }
    return coercePreference(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_PREFERENCE }
  }
}

export function saveSeasonalPreference(patch: Partial<SeasonalPreference>): SeasonalPreference {
  const safe = coercePreference({ ...loadSeasonalPreference(), ...patch })
  const s = storage()
  if (s) {
    try {
      s.setItem(PREFERENCE_KEY, JSON.stringify(safe))
    } catch {
      /* storage unavailable — in-memory state still applies */
    }
  }
  for (const l of [...listeners]) {
    try {
      l()
    } catch {
      /* a broken listener must not break others */
    }
  }
  return safe
}

/** Subscribe to preference changes (same tab). Returns an unsubscribe fn. */
export function subscribeSeasonalPreferences(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
