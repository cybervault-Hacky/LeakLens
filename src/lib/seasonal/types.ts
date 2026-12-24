/**
 * Seasonal Experience — shared types and the approved decoration schema.
 *
 * AI SAFETY: decorations only ever render from a `DecorationConfig` that
 * passed `validateDecorationConfig` (see recommend.ts). The schema is a
 * strict whitelist — approved themes, shapes, animation presets, positions,
 * densities and hex colors only. No HTML, no JavaScript, no arbitrary assets
 * ever enters the render path, so an AI-generated (or corrupted) candidate
 * can at worst be rejected (null) and the plain LeakLens UI shows through.
 */

/** Inclusive local-date window kinds used by the event calendar. */
export type DateWindow =
  /** Fixed month/day range; supports year rollover (e.g. Dec 31 → Jan 2). */
  | { kind: 'fixed'; start: [month: number, day: number]; end: [month: number, day: number] }
  /** Nth weekday of a month (e.g. 4th Thursday of November) + duration. */
  | {
      kind: 'nth-weekday'
      month: number
      weekday: number // 0 = Sunday … 6 = Saturday
      nth: number // 1..5
      durationDays: number
    }
  /** Lunisolar dates hardcoded per year; unknown year ⇒ no event. */
  | { kind: 'per-year'; years: Record<string, [start: [number, number], end: [number, number]]> }

export type ThemeId =
  | 'sparkle'
  | 'japan-newyear'
  | 'india-tricolor'
  | 'lunar-newyear'
  | 'sakura'
  | 'holi'
  | 'independence'
  | 'halloween'
  | 'diwali'
  | 'autumn'
  | 'winter'

export interface SeasonalEvent {
  id: string
  name: string
  /** ISO-3166-1 alpha-2 codes, or 'GLOBAL' for events without a country. */
  countries: string[] | 'GLOBAL'
  theme: ThemeId
  /** Higher wins when two events overlap — one decoration set at a time. */
  priority: number
  window: DateWindow
  /** Human summary for the settings preview list. */
  summary: string
}

/** Whitelisted decorative shapes (inline SVG only — never external files). */
export type DecorationShape = 'dot' | 'petal' | 'star' | 'leaf' | 'diamond' | 'flame'
export type DecorationAnimation = 'drift' | 'fall' | 'float' | 'twinkle'
export type DecorationPosition = 'viewport' | 'top-right' | 'top-left'
export type DecorationDensity = 'low' | 'medium'

/** The only configuration shape the renderer accepts. */
export interface DecorationConfig {
  kind: 'ambient-particles' | 'corner-accent'
  theme: ThemeId
  /** 1–4 approved hex colors. */
  palette: string[]
  shape: DecorationShape
  animation: DecorationAnimation
  position: DecorationPosition
  density: DecorationDensity
  /** Particle count (4–16); capped by CSS on small screens. */
  count: number
}

/**
 * Seasonal Event AI — structured, validated visual configuration.
 *
 * Safety: this shape only ever renders after `validateSeasonalAiConfig`
 * accepts it against a strict allowlist (sticker ids, hex accents,
 * placements, densities, and a markup-free greeting). Model output can
 * therefore never inject HTML/CSS/JS or alter navigation, permissions or
 * app logic. When no provider is configured or validation fails, the
 * deterministic `fallbackSeasonalAiConfig` preset is used instead.
 */

/** Static sticker assets (inline SVG only — never external files). */
export type StickerId =
  | 'wreath'
  | 'pine-branch'
  | 'holly'
  | 'bell'
  | 'ornament'
  | 'star'
  | 'diya'
  | 'lantern'
  | 'petal-branch'
  | 'color-dot'
  | 'pumpkin'
  | 'leaf'
  | 'flag'
  | 'spark'
  | 'snowflake'

export type SeasonalAiPlacement =
  | 'corners'
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'

export type SeasonalAiDensity = 'subtle' | 'standard'

export interface SeasonalAiConfig {
  /** Must match the event the config was requested for. */
  eventId: string
  /** Accent for light mode — allowlisted hex only. */
  accentLight: string
  /** Accent for dark mode — allowlisted hex only. */
  accentDark: string
  /** 1–4 static sticker assets, in display order. */
  stickers: StickerId[]
  placement: SeasonalAiPlacement
  density: SeasonalAiDensity
  /** Optional short greeting — plain text only, no markup. */
  greeting?: string
}

export type SeasonalAiSource = 'ai' | 'fallback'

/** User preference — persisted under `leaklens.seasonal.v1`. */
export interface SeasonalPreference {
  /** automatic = live schedule + country detection; on = force-enabled; off = nothing. */
  mode: 'automatic' | 'on' | 'off'
  /** Manual country override (ISO code) — wins over automatic detection. */
  country: string | null
  /** Preview a supported event regardless of date/country (design testing). */
  previewEventId: string | null
}

export const DEFAULT_PREFERENCE: SeasonalPreference = {
  mode: 'automatic',
  country: null,
  previewEventId: null,
}
