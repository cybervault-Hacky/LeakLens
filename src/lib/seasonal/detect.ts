/**
 * Privacy-conscious country detection.
 *
 * Guarantees:
 *  - NEVER calls navigator.geolocation — no GPS, no precise location, ever.
 *  - Uses approved country-level (IP-based) services that return only an
 *    ISO country code; responses are validated (^[A-Z]{2}$) and anything
 *    else is discarded.
 *  - A manual country preference always wins over detection.
 *  - Results are cached on-device for 7 days so the network call happens
 *    at most once a week and never blocks first paint (callers await this
 *    AFTER the UI is up; failure resolves to null — decorations simply
 *    don't show, the app is unaffected).
 */

const CACHE_KEY = 'leaklens.seasonal.country'
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const TIMEOUT_MS = 4000

/** Approved country-level endpoints (ISO code only, CORS-enabled). */
export const COUNTRY_ENDPOINTS: Array<{
  url: string
  pick: (data: unknown) => unknown
}> = [
  { url: 'https://ipwho.is/?fields=success,country_code', pick: (d) => (d as { country_code?: unknown })?.country_code },
  { url: 'https://ipapi.co/json/', pick: (d) => (d as { country_code?: unknown })?.country_code },
]

export type SeasonalStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export interface DetectOptions {
  fetchImpl?: typeof fetch
  now?: () => number
  storage?: SeasonalStorage
  timeoutMs?: number
}

function defaultStorage(): SeasonalStorage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function readCache(storage: SeasonalStorage | null, now: number): string | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { cc?: unknown; at?: unknown }
    if (
      typeof parsed.cc !== 'string' ||
      typeof parsed.at !== 'number' ||
      now - parsed.at > CACHE_TTL_MS
    ) {
      return null
    }
    const cc = parsed.cc.trim().toUpperCase()
    return /^[A-Z]{2}$/.test(cc) ? cc : null
  } catch {
    return null
  }
}

function writeCache(storage: SeasonalStorage | null, cc: string, now: number): void {
  if (!storage) return
  try {
    storage.setItem(CACHE_KEY, JSON.stringify({ cc, at: now }))
  } catch {
    /* storage full / private mode — detection simply re-runs next time */
  }
}

/** Validate an endpoint payload and return a normalized country code. */
export function parseCountryCode(payload: unknown): string | null {
  if (typeof payload !== 'string') return null
  const cc = payload.trim().toUpperCase()
  return /^[A-Z]{2}$/.test(cc) ? cc : null
}

/**
 * Resolve the visitor's country (ISO code) or null. Never throws, never
 * calls geolocation, never blocks: callers treat null as "unknown".
 */
export async function detectCountry(options: DetectOptions = {}): Promise<string | null> {
  const storage = options.storage === undefined ? defaultStorage() : options.storage
  const now = (options.now ?? Date.now)()
  const fetchImpl = options.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : undefined)

  // 1. Fresh cache wins — no network at all.
  const cached = readCache(storage, now)
  if (cached) return cached
  if (!fetchImpl) return null

  // Test environment (unless a fetch was injected by the test itself):
  // never touch the network — existing suites must stay hermetic and fast.
  if (!options.fetchImpl && import.meta.env?.MODE === 'test') return null

  // 2. Try approved endpoints in order with a hard timeout each.
  for (const endpoint of COUNTRY_ENDPOINTS) {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
      const timer = controller
        ? setTimeout(() => controller.abort(), options.timeoutMs ?? TIMEOUT_MS)
        : null
      const res = await fetchImpl(endpoint.url, {
        signal: controller?.signal,
        // Country-level lookup only — no precise location requested.
        headers: { Accept: 'application/json' },
      })
      if (timer) clearTimeout(timer)
      if (!res.ok) continue
      const cc = parseCountryCode(endpoint.pick(await res.json()))
      if (cc) {
        writeCache(storage, cc, now)
        return cc
      }
    } catch {
      // Network error / timeout / bad payload — fall through to next source.
    }
  }
  // 3. All sources failed → unknown country (caller shows no decoration
  //    beyond global events; the app itself is untouched).
  return null
}

/** Clear the cached country (used by tests / future "reset" controls). */
export function clearCountryCache(storage?: SeasonalStorage): void {
  const s = storage === undefined ? defaultStorage() : storage
  try {
    s?.removeItem(CACHE_KEY)
  } catch {
    /* ignore */
  }
}
