import { activeEvent, leadInEvent, normalizeCountry } from './calendar'
import { detectCountry, type DetectOptions } from './detect'
import { recommendDecoration } from './recommend'
import { requestSeasonalAiConfig, fallbackSeasonalAiConfig } from './seasonal-ai'
import { loadSeasonalPreference } from './store'
import type {
  DecorationConfig,
  SeasonalAiConfig,
  SeasonalAiSource,
  SeasonalEvent,
  SeasonalPreference,
} from './types'

/**
 * Orchestration: preference → country → calendar event (in-window, or in
 * the 10-day lead-in) → AI configuration (gateway-validated, deterministic
 * fallback) → schema validation → render plan (or null).
 *
 * Fallback ladder (any failure ⇒ fewer decorations, never a broken page):
 *   off            → null (layer never even loads; AI is never consulted)
 *   preview set    → that event, deterministic fallback config
 *   manual country → used as-is
 *   detection      → cached / country-level services / null on failure
 *   no event       → null (plain LeakLens UI)
 *   AI invalid     → deterministic fallback config
 * The engine stays authoritative for dates, countries and activation; AI
 * only decorates an already-eligible event.
 */

export interface ResolveInput {
  preference?: SeasonalPreference
  now?: Date
  detectOptions?: DetectOptions
  /** Test seam: override country detection entirely. */
  detectImpl?: () => Promise<string | null>
  /** Resolved light/dark theme for accent selection. */
  themeMode?: 'light' | 'dark'
  /** Test seam: override the seasonal AI request entirely. */
  aiImpl?: (input: {
    event: SeasonalEvent
    country: string | null
    themeMode: 'light' | 'dark'
  }) => Promise<{ config: SeasonalAiConfig; source: SeasonalAiSource; configured: boolean }>
}

export interface SeasonalPlan {
  event: SeasonalEvent
  config: DecorationConfig
  country: string | null
  /** True when shown because of the preview control (not the live schedule). */
  viaPreview: boolean
  /** True when shown during the 10-day pre-activation lead-in. */
  viaLeadIn: boolean
  /** Seasonal AI configuration (validated; deterministic fallback when AI is unavailable). */
  aiConfig: SeasonalAiConfig
  /** 'ai' only when a provider actually produced the config. */
  aiSource: SeasonalAiSource
}

export async function resolveSeasonalPlan(
  input: ResolveInput = {},
): Promise<SeasonalPlan | null> {
  const pref = input.preference ?? loadSeasonalPreference()
  if (pref.mode === 'off') return null

  const now = input.now ?? new Date()
  const themeMode = input.themeMode ?? 'light'

  // Preview wins over schedule and detection — deterministic design testing.
  if (pref.previewEventId) {
    const { EVENT_CALENDAR } = await import('./events')
    const event = EVENT_CALENDAR.find((e) => e.id === pref.previewEventId) ?? null
    if (!event) return null // unknown preview id → nothing (never a wrong festival)
    return planFor(event, null, true, false, themeMode, input)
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

  // In-window event first; otherwise the 10-day lead-in activation.
  const inWindow = activeEvent(country, now)
  const event = inWindow ?? leadInEvent(country, now)
  if (!event) return null
  return planFor(event, country, false, !inWindow, themeMode, input)
}

async function planFor(
  event: SeasonalEvent,
  country: string | null,
  viaPreview: boolean,
  viaLeadIn: boolean,
  themeMode: 'light' | 'dark',
  input: ResolveInput,
): Promise<SeasonalPlan | null> {
  const config = recommendDecoration({ event })
  if (!config) return null // schema rejected it → no decoration

  // Previews stay deterministic and offline; live events consult the
  // gateway (cached + validated, deterministic fallback on any failure).
  let aiResult: { config: SeasonalAiConfig; source: SeasonalAiSource; configured: boolean }
  if (viaPreview) {
    aiResult = { config: fallbackSeasonalAiConfig(event), source: 'fallback', configured: false }
  } else {
    try {
      aiResult = input.aiImpl
        ? await input.aiImpl({ event, country, themeMode })
        : await requestSeasonalAiConfig({ event, country, themeMode })
    } catch {
      aiResult = { config: fallbackSeasonalAiConfig(event), source: 'fallback', configured: false }
    }
  }

  return {
    event,
    config,
    country,
    viaPreview,
    viaLeadIn,
    aiConfig: aiResult.config,
    aiSource: aiResult.source,
  }
}
