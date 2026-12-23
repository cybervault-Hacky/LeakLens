import type {
  DecorationAnimation,
  DecorationConfig,
  DecorationDensity,
  DecorationPosition,
  DecorationShape,
  SeasonalEvent,
  ThemeId,
} from './types'

/**
 * The AI Seasonal Decoration Engine.
 *
 * `aiRecommendDecoration` plays the role of the AI step: given an approved
 * event and the existing LeakLens design context it proposes a decoration
 * configuration (theme, placement, density). The proposal is an UNTRUSTED
 * value — it only ever reaches the DOM after `validateDecorationConfig`
 * accepts it against the approved schema. Validation is a strict whitelist:
 * unknown kinds/shapes/animations/positions/densities, non-hex colors,
 * oversized counts, HTML/script payloads or prototype-pollution keys are
 * all rejected with null, and the plain LeakLens UI renders untouched.
 */

/** Approved theme → preset (the only assets/styles allowed on screen). */
interface ThemePreset {
  kind: DecorationConfig['kind']
  palette: string[]
  shape: DecorationShape
  animation: DecorationAnimation
  position: DecorationPosition
  density: DecorationDensity
  count: number
}

const THEME_PRESETS: Record<ThemeId, ThemePreset> = {
  sparkle: {
    kind: 'ambient-particles',
    palette: ['#f59e0b', '#fbbf24'],
    shape: 'star',
    animation: 'twinkle',
    position: 'viewport',
    density: 'low',
    count: 10,
  },
  'japan-newyear': {
    kind: 'corner-accent',
    palette: ['#dc2626', '#f87171'],
    shape: 'dot',
    animation: 'twinkle',
    position: 'top-right',
    density: 'low',
    count: 8,
  },
  'india-tricolor': {
    kind: 'ambient-particles',
    palette: ['#ff9933', '#138808', '#1d4ed8'],
    shape: 'dot',
    animation: 'float',
    position: 'viewport',
    density: 'low',
    count: 9,
  },
  'lunar-newyear': {
    kind: 'ambient-particles',
    palette: ['#dc2626', '#f59e0b'],
    shape: 'flame',
    animation: 'drift',
    position: 'viewport',
    density: 'low',
    count: 10,
  },
  sakura: {
    kind: 'ambient-particles',
    palette: ['#f9a8d4', '#fbcfe8'],
    shape: 'petal',
    animation: 'fall',
    position: 'viewport',
    density: 'medium',
    count: 13,
  },
  holi: {
    kind: 'ambient-particles',
    palette: ['#f472b6', '#fbbf24', '#60a5fa', '#34d399'],
    shape: 'dot',
    animation: 'float',
    position: 'viewport',
    density: 'medium',
    count: 14,
  },
  independence: {
    kind: 'ambient-particles',
    palette: ['#b91c1c', '#1d4ed8'],
    shape: 'star',
    animation: 'twinkle',
    position: 'viewport',
    density: 'low',
    count: 10,
  },
  halloween: {
    kind: 'ambient-particles',
    palette: ['#ea580c', '#7c3aed'],
    shape: 'dot',
    animation: 'drift',
    position: 'viewport',
    density: 'low',
    count: 9,
  },
  diwali: {
    kind: 'ambient-particles',
    palette: ['#f59e0b', '#d97706'],
    shape: 'flame',
    animation: 'twinkle',
    position: 'viewport',
    density: 'medium',
    count: 13,
  },
  autumn: {
    kind: 'ambient-particles',
    palette: ['#b45309', '#a16207'],
    shape: 'leaf',
    animation: 'fall',
    position: 'viewport',
    density: 'low',
    count: 11,
  },
  winter: {
    kind: 'ambient-particles',
    palette: ['#93c5fd', '#dbeafe'],
    shape: 'diamond',
    animation: 'fall',
    position: 'viewport',
    density: 'medium',
    count: 14,
  },
}

// ---------------------------------------------------------------------------
// Schema — the hard safety boundary
// ---------------------------------------------------------------------------

const APPROVED_THEMES = new Set(Object.keys(THEME_PRESETS))
const APPROVED_SHAPES = new Set<DecorationShape>(['dot', 'petal', 'star', 'leaf', 'diamond', 'flame'])
const APPROVED_ANIMATIONS = new Set<DecorationAnimation>(['drift', 'fall', 'float', 'twinkle'])
const APPROVED_POSITIONS = new Set<DecorationPosition>(['viewport', 'top-right', 'top-left'])
const APPROVED_DENSITIES = new Set<DecorationDensity>(['low', 'medium'])
const APPROVED_KINDS = new Set(['ambient-particles', 'corner-accent'])
/** Every color any preset may ever emit. */
const APPROVED_COLORS = new Set(
  Object.values(THEME_PRESETS).flatMap((p) => p.palette),
)
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/
const APPROVED_FIELDS = new Set<string>([
  'kind',
  'theme',
  'palette',
  'shape',
  'animation',
  'position',
  'density',
  'count',
])

/**
 * Validate an untrusted decoration candidate against the approved schema.
 * Returns a frozen, normalized config, or null (render nothing).
 * `expectedTheme`, when given, must match — a config for the wrong event
 * is rejected even if otherwise well-formed.
 */
export function validateDecorationConfig(
  candidate: unknown,
  expectedTheme?: ThemeId,
): DecorationConfig | null {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return null
  const c = candidate as Record<string, unknown>

  // Reject prototype-pollution style keys outright (own enumerable keys).
  const candidateKeys = Object.keys(c)
  if (
    candidateKeys.includes('__proto__') ||
    candidateKeys.includes('constructor') ||
    candidateKeys.includes('prototype')
  ) {
    return null
  }
  // Unknown keys are rejected outright (e.g. `html`, `style`, `onClick`).
  if (candidateKeys.some((key) => !APPROVED_FIELDS.has(key))) return null

  if (typeof c.kind !== 'string' || !APPROVED_KINDS.has(c.kind)) return null
  if (typeof c.theme !== 'string' || !APPROVED_THEMES.has(c.theme)) return null
  if (expectedTheme !== undefined && c.theme !== expectedTheme) return null
  if (typeof c.shape !== 'string' || !APPROVED_SHAPES.has(c.shape as DecorationShape)) return null
  if (
    typeof c.animation !== 'string' ||
    !APPROVED_ANIMATIONS.has(c.animation as DecorationAnimation)
  ) {
    return null
  }
  if (typeof c.position !== 'string' || !APPROVED_POSITIONS.has(c.position as DecorationPosition)) {
    return null
  }
  if (typeof c.density !== 'string' || !APPROVED_DENSITIES.has(c.density as DecorationDensity)) {
    return null
  }
  if (typeof c.count !== 'number' || !Number.isInteger(c.count) || c.count < 4 || c.count > 16) {
    return null
  }
  if (!Array.isArray(c.palette) || c.palette.length < 1 || c.palette.length > 4) return null
  for (const color of c.palette) {
    if (typeof color !== 'string' || !HEX_COLOR.test(color) || !APPROVED_COLORS.has(color)) {
      return null
    }
  }

  const config: DecorationConfig = {
    kind: c.kind as DecorationConfig['kind'],
    theme: c.theme as ThemeId,
    palette: [...(c.palette as string[])],
    shape: c.shape as DecorationShape,
    animation: c.animation as DecorationAnimation,
    position: c.position as DecorationPosition,
    density: c.density as DecorationDensity,
    count: c.count,
  }
  return Object.freeze(config)
}

// ---------------------------------------------------------------------------
// The AI recommendation step (untrusted until validated)
// ---------------------------------------------------------------------------

export interface AiRecommendationInput {
  event: SeasonalEvent
  /** Design context from the existing LeakLens theme (never modified). */
  designTokens?: { brand?: string }
}

/**
 * Propose a decoration configuration for an event. Deterministic by design:
 * same event → same recommendation (stable visuals, testable output). The
 * result is a plain object — it is NOT trusted until the schema validator
 * accepts it. In an LLM-backed pipeline this is where the model's tool-call
 * payload would land; the validator below is what makes that safe.
 */
export function aiRecommendDecoration(input: AiRecommendationInput): DecorationConfig {
  const preset = THEME_PRESETS[input.event.theme]
  // The brand token is part of the analysis context; presets are already
  // harmonised with the LeakLens palette, so it only anchors the choice.
  void input.designTokens
  return {
    kind: preset.kind,
    theme: input.event.theme,
    palette: [...preset.palette],
    shape: preset.shape,
    animation: preset.animation,
    position: preset.position,
    density: preset.density,
    count: preset.count,
  }
}

/** Full pipeline: AI recommendation → schema validation (null ⇒ no decoration). */
export function recommendDecoration(
  input: AiRecommendationInput,
): DecorationConfig | null {
  try {
    return validateDecorationConfig(aiRecommendDecoration(input), input.event.theme)
  } catch {
    // AI/engine failure never breaks the page.
    return null
  }
}
