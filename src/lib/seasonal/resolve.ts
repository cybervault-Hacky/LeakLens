import { activeEvent, normalizeCountry } from './calendar'
import { detectCountry, type DetectOptions } from './detect'
import { recommendDecoration } from './recommend'
import { loadSeasonalPreference } from './store'
import type { DecorationConfig, SeasonalEvent, SeasonalPreference } from './types'

/**
 * Orchestration: preference → country → calendar event → AI recommendation
 * → schema validation → render plan (or null).
 *
 * Fallback ladder (any failure ⇒ fewer decorations, never a broken page):
 *   off            → null (layer never even loads)
 *   preview set    → that event, skipping detection entirely
 *   manual country → used as-is
 *   detection      → cached / country-level services / null on failure
 *   no event       → null (plain LeakLens UI)
 *   AI invalid     → null (schema rejected the recommendation)
 */

export interface ResolveInput {
  preference?: SeasonalPreference
  now?: Date
  detectOptions?: DetectOptions
  /** Test seam: override country detection entirely. */
  detectImpl?: () => Promise<string | null>
}

export interface SeasonalPlan {
  event: SeasonalEvent
  config: DecorationConfig
  country: string | null
  /** True when shown because of the preview control (not the live schedule). */
  viaPreview: boolean
}

export async function resolveSeasonalPlan(
  input: ResolveInput = {},
): Promise<SeasonalPlan | null> {
  const pref = input.preference ?? loadSeasonalPreference()
  if (pref.mode === 'off') return null

  const now = input.now ?? new Date()

  // Preview wins over schedule and detection — deterministic design testing.
  if (pref.previewEventId) {
    const { EVENT_CALENDAR } = await import('./events')
    const event = EVENT_CALENDAR.find((e) => e.id === pref.previewEventId) ?? null
    if (!event) return null // unknown preview id → nothing (never a wrong festival)
    return planFor(event, null, true)
  }

  // Country: manual preference first, else privacy-conscious detection.
  const manual = normalizeCountry(pref.country)
  let country = manual
  if (!country) {
    try {
      const detect = input.detectImpl ?? (() => detectCountry(input.detectOptions))
      country = normalizeCountry(await detect())
    } catch {
      country = null // detection failure is harmless
    }
  }

  const event = activeEvent(country, now)
  if (!event) return null
  return planFor(event, country, false)
}

function planFor(
  event: SeasonalEvent,
  country: string | null,
  viaPreview: boolean,
): SeasonalPlan | null {
  const config = recommendDecoration({ event })
  if (!config) return null // schema rejected it → no decoration
  return { event, config, country, viaPreview }
}
