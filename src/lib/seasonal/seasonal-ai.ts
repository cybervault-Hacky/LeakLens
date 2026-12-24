import { supabase } from '../supabase'
import { getAiProviderStatus } from '../ai/gateway'
import type {
  SeasonalAiConfig,
  SeasonalAiDensity,
  SeasonalAiPlacement,
  SeasonalAiSource,
  SeasonalEvent,
  StickerId,
  ThemeId,
} from './types'

/**
 * Seasonal Event AI — structured configuration over the existing AI
 * Gateway.
 *
 * Safety boundary: model output is UNTRUSTED until
 * `validateSeasonalAiConfig` accepts it against a strict allowlist.
 * The only values that reach the DOM are approved sticker ids, hex
 * accents, placements and densities, plus an optional markup-free
 * greeting rendered as plain text. Anything else is rejected and the
 * deterministic `fallbackSeasonalAiConfig` preset renders instead.
 *
 * The Seasonal Event Engine remains authoritative for dates, countries
 * and activation; this module never overrides a user's Off setting —
 * `resolveSeasonalPlan` returns null before ever consulting AI.
 * When no provider is configured the gateway answers `not_configured`
 * and the fallback is used, honestly labelled as such.
 */

export const AI_CACHE_KEY = 'leaklens.seasonal.ai.v1'
const AI_STATUS_CACHE_KEY = 'leaklens.ai.status.v1'
const AI_STATUS_TTL_MS = 60 * 60 * 1000

/** Every accent any seasonal config may ever emit (light and dark). */
export const AI_ACCENT_COLORS: ReadonlySet<string> = new Set([
  // Warm / festive
  '#f59e0b', '#fbbf24', '#d97706', '#ea580c', '#dc2626', '#f87171',
  '#b91c1c', '#7c3aed', '#a16207', '#b45309',
  // Cool / winter
  '#93c5fd', '#dbeafe', '#1d4ed8', '#60a5fa',
  // Sakura / holi
  '#f9a8d4', '#fbcfe8', '#f472b6', '#34d399', '#138808', '#ff9933',
])

const STICKER_IDS: ReadonlySet<StickerId> = new Set([
  'wreath', 'pine-branch', 'holly', 'bell', 'ornament', 'star',
  'diya', 'lantern', 'petal-branch', 'color-dot', 'pumpkin',
  'leaf', 'flag', 'spark', 'snowflake',
])

const PLACEMENTS: ReadonlySet<SeasonalAiPlacement> = new Set([
  'corners', 'top-left', 'top-right', 'bottom-left', 'bottom-right',
])

const DENSITIES: ReadonlySet<SeasonalAiDensity> = new Set(['subtle', 'standard'])

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/
const APPROVED_FIELDS = new Set(['eventId', 'accentLight', 'accentDark', 'stickers', 'placement', 'density', 'greeting'])

/**
 * Validate an untrusted seasonal AI candidate. Returns a frozen,
 * normalized config, or null. `expectedEventId` must match — a config
 * for the wrong event is rejected even if otherwise well-formed.
 */
export function validateSeasonalAiConfig(
  candidate: unknown,
  expectedEventId: string,
): SeasonalAiConfig | null {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return null
  const c = candidate as Record<string, unknown>
  const keys = Object.keys(c)
  if (
    keys.includes('__proto__') ||
    keys.includes('constructor') ||
    keys.includes('prototype') ||
    keys.some((k) => !APPROVED_FIELDS.has(k))
  ) {
    return null
  }
  if (typeof c.eventId !== 'string' || c.eventId !== expectedEventId) return null
  if (typeof c.accentLight !== 'string' || !HEX_COLOR.test(c.accentLight) || !AI_ACCENT_COLORS.has(c.accentLight)) return null
  if (typeof c.accentDark !== 'string' || !HEX_COLOR.test(c.accentDark) || !AI_ACCENT_COLORS.has(c.accentDark)) return null
  if (!Array.isArray(c.stickers) || c.stickers.length < 1 || c.stickers.length > 4) return null
  for (const sticker of c.stickers) {
    if (typeof sticker !== 'string' || !STICKER_IDS.has(sticker as StickerId)) return null
  }
  if (typeof c.placement !== 'string' || !PLACEMENTS.has(c.placement as SeasonalAiPlacement)) return null
  if (typeof c.density !== 'string' || !DENSITIES.has(c.density as SeasonalAiDensity)) return null

  let greeting: string | undefined
  if (c.greeting !== undefined) {
    if (typeof c.greeting !== 'string') return null
    const trimmed = c.greeting.trim()
    if (trimmed.length > 60) return null
    // Plain text only: reject markup, angle brackets, braces, backticks,
    // control characters and URL/script schemes outright.
    if (/[<>{}`]|javascript:|data:text|on\w+\s*=|&lt;|&gt;/i.test(trimmed)) return null
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null
    greeting = trimmed
  }

  const config: SeasonalAiConfig = {
    eventId: c.eventId,
    accentLight: c.accentLight,
    accentDark: c.accentDark,
    stickers: [...(c.stickers as StickerId[])],
    placement: c.placement as SeasonalAiPlacement,
    density: c.density as SeasonalAiDensity,
    ...(greeting ? { greeting } : {}),
  }
  return Object.freeze(config)
}

// ---------------------------------------------------------------------------
// Deterministic fallback presets — used whenever the gateway is not
// configured, unreachable, or returns invalid data. Same event + same
// theme mode ⇒ same configuration, always.
// ---------------------------------------------------------------------------

interface AiFallbackPreset {
  accentLight: string
  accentDark: string
  stickers: StickerId[]
  placement: SeasonalAiPlacement
  density: SeasonalAiDensity
  greeting?: string
}

const FALLBACK_PRESETS: Record<ThemeId, AiFallbackPreset> = {
  sparkle: {
    accentLight: '#f59e0b', accentDark: '#fbbf24',
    stickers: ['star', 'spark'], placement: 'corners', density: 'subtle',
    greeting: 'Happy New Year',
  },
  'japan-newyear': {
    accentLight: '#dc2626', accentDark: '#f87171',
    stickers: ['lantern', 'star'], placement: 'top-right', density: 'subtle',
    greeting: 'Akemashite omedetou',
  },
  'india-tricolor': {
    accentLight: '#ff9933', accentDark: '#fbbf24',
    stickers: ['flag', 'spark'], placement: 'corners', density: 'subtle',
  },
  'lunar-newyear': {
    accentLight: '#dc2626', accentDark: '#f87171',
    stickers: ['lantern', 'star'], placement: 'corners', density: 'subtle',
    greeting: 'Gong Xi Fa Cai',
  },
  sakura: {
    accentLight: '#f9a8d4', accentDark: '#fbcfe8',
    stickers: ['petal-branch'], placement: 'top-left', density: 'subtle',
  },
  holi: {
    accentLight: '#f472b6', accentDark: '#fbbf24',
    stickers: ['color-dot', 'color-dot', 'color-dot'], placement: 'corners', density: 'subtle',
  },
  independence: {
    accentLight: '#b91c1c', accentDark: '#60a5fa',
    stickers: ['flag', 'star'], placement: 'top-right', density: 'subtle',
  },
  halloween: {
    accentLight: '#ea580c', accentDark: '#7c3aed',
    stickers: ['pumpkin', 'spark'], placement: 'bottom-right', density: 'subtle',
  },
  diwali: {
    accentLight: '#f59e0b', accentDark: '#d97706',
    stickers: ['diya', 'lantern'], placement: 'corners', density: 'subtle',
    greeting: 'Shubh Diwali',
  },
  autumn: {
    accentLight: '#b45309', accentDark: '#a16207',
    stickers: ['leaf'], placement: 'top-left', density: 'subtle',
  },
  winter: {
    accentLight: '#93c5fd', accentDark: '#dbeafe',
    stickers: ['wreath', 'pine-branch', 'holly', 'bell'], placement: 'corners', density: 'standard',
    greeting: 'Season\u2019s greetings',
  },
}

/** Deterministic, always-valid configuration for an event. */
export function fallbackSeasonalAiConfig(event: SeasonalEvent): SeasonalAiConfig {
  const preset = FALLBACK_PRESETS[event.theme]
  return Object.freeze({
    eventId: event.id,
    accentLight: preset.accentLight,
    accentDark: preset.accentDark,
    stickers: [...preset.stickers],
    placement: preset.placement,
    density: preset.density,
    ...(preset.greeting ? { greeting: preset.greeting } : {}),
  } as SeasonalAiConfig)
}

// ---------------------------------------------------------------------------
// Gateway integration — the ONLY path to a model. The browser sends just
// the minimum event context; the edge function builds the prompt from its
// own allowlist and returns structured JSON. No provider keys here.
// ---------------------------------------------------------------------------

export interface SeasonalAiRequestInput {
  event: SeasonalEvent
  /** Detected/manual country, or null when unknown. */
  country: string | null
  /** Resolved light/dark theme — used to pick the matching accent. */
  themeMode: 'light' | 'dark'
  /** Test seam: replace the gateway call entirely. */
  invokeImpl?: (body: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>
}

export interface SeasonalAiResult {
  config: SeasonalAiConfig
  /** 'ai' only when a provider actually returned a validated config. */
  source: SeasonalAiSource
  configured: boolean
}

function storage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function readAiCache(eventId: string, themeMode: string): SeasonalAiConfig | null {
  const s = storage()
  if (!s) return null
  try {
    const parsed = JSON.parse(s.getItem(AI_CACHE_KEY) ?? '{}') as Record<string, unknown>
    const candidate = parsed[`${eventId}:${themeMode}`]
    return validateSeasonalAiConfig(candidate, eventId)
  } catch {
    return null
  }
}

function writeAiCache(eventId: string, themeMode: string, config: SeasonalAiConfig): void {
  const s = storage()
  if (!s) return
  try {
    const parsed = JSON.parse(s.getItem(AI_CACHE_KEY) ?? '{}') as Record<string, unknown>
    parsed[`${eventId}:${themeMode}`] = config
    s.setItem(AI_CACHE_KEY, JSON.stringify(parsed))
  } catch {
    /* storage unavailable — next load simply re-requests */
  }
}

/** Clear cached AI configs (used by "Restore default seasonal appearance"). */
export function clearSeasonalAiCache(): void {
  try {
    storage()?.removeItem(AI_CACHE_KEY)
  } catch {
    /* ignore */
  }
}

/**
 * Cheap gate before any seasonal-config request: only talk to the
 * gateway when a provider is actually configured (cached probe, 1h TTL).
 * Test environments never touch the network — fallback only.
 */
export async function probeAiConfigured(): Promise<boolean> {
  if (import.meta.env?.MODE === 'test') return false
  const s = storage()
  if (s) {
    try {
      const parsed = JSON.parse(s.getItem(AI_STATUS_CACHE_KEY) ?? 'null') as { configured?: unknown; at?: unknown } | null
      if (parsed && typeof parsed.configured === 'boolean' && typeof parsed.at === 'number' && Date.now() - parsed.at < AI_STATUS_TTL_MS) {
        return parsed.configured
      }
    } catch {
      /* fall through to a fresh probe */
    }
  }
  const status = await getAiProviderStatus()
  try {
    s?.setItem(AI_STATUS_CACHE_KEY, JSON.stringify({ configured: status.configured, at: Date.now() }))
  } catch {
    /* storage unavailable — probe again next time */
  }
  return status.configured
}

export async function requestSeasonalAiConfig(
  input: SeasonalAiRequestInput,
): Promise<SeasonalAiResult> {
  const fallback = fallbackSeasonalAiConfig(input.event)
  const cached = readAiCache(input.event.id, input.themeMode)
  if (cached) return { config: cached, source: 'ai', configured: true }
  // The invokeImpl seam replaces the whole gateway path (tests).
  if (!input.invokeImpl && !(await probeAiConfigured())) {
    return { config: fallback, source: 'fallback', configured: false }
  }

  const invoke = input.invokeImpl ?? (async (body: Record<string, unknown>) => {
    if (!supabase) return { data: null, error: new Error('demo mode') }
    return supabase.functions.invoke('ai-gateway', { body })
  })

  try {
    const { data, error } = await invoke({
      action: 'seasonal-config',
      eventId: input.event.id,
      country: input.country,
      themeMode: input.themeMode,
    })
    if (error || !data) return { config: fallback, source: 'fallback', configured: false }
    const payload = data as { ok?: boolean; code?: string; config?: unknown }
    if (!payload.ok) {
      // not_configured → no provider. rate_limited / unavailable imply a
      // provider exists but the request failed — still honest fallback.
      const configured = payload.code === 'rate_limited' || payload.code === 'unavailable'
      return { config: fallback, source: 'fallback', configured }
    }
    const validated = validateSeasonalAiConfig(payload.config, input.event.id)
    if (!validated) return { config: fallback, source: 'fallback', configured: true }
    writeAiCache(input.event.id, input.themeMode, validated)
    return { config: validated, source: 'ai', configured: true }
  } catch {
    return { config: fallback, source: 'fallback', configured: false }
  }
}

/** Transparent provider status for the Seasonal AI settings panel. */
export function getSeasonalAiStatus() {
  return getAiProviderStatus()
}
