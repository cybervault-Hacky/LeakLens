import { describe, expect, it } from 'vitest'
import { EVENT_CALENDAR } from './events'
import {
  aiRecommendDecoration,
  recommendDecoration,
  validateDecorationConfig,
} from './recommend'
import type { DecorationConfig, ThemeId } from './types'

const validCandidate = (): DecorationConfig => ({
  kind: 'ambient-particles',
  theme: 'diwali',
  palette: ['#f59e0b', '#d97706'],
  shape: 'flame',
  animation: 'twinkle',
  position: 'viewport',
  density: 'medium',
  count: 12,
})

describe('validateDecorationConfig — approved schema only', () => {
  it('accepts a well-formed, fully approved configuration', () => {
    const result = validateDecorationConfig(validCandidate())
    expect(result).not.toBeNull()
    expect(Object.isFrozen(result)).toBe(true)
    expect(result!.palette).toEqual(['#f59e0b', '#d97706'])
  })

  it('rejects non-objects, arrays and primitives', () => {
    expect(validateDecorationConfig(null)).toBeNull()
    expect(validateDecorationConfig('diwali')).toBeNull()
    expect(validateDecorationConfig(42)).toBeNull()
    expect(validateDecorationConfig([])).toBeNull()
    expect(validateDecorationConfig([validCandidate()])).toBeNull()
  })

  it('rejects unknown kinds, themes, shapes, animations, positions, densities', () => {
    const base = validCandidate()
    expect(validateDecorationConfig({ ...base, kind: 'iframe' })).toBeNull()
    expect(validateDecorationConfig({ ...base, theme: 'random-theme' })).toBeNull()
    expect(validateDecorationConfig({ ...base, shape: 'skull' })).toBeNull()
    expect(validateDecorationConfig({ ...base, animation: 'spin-forever' })).toBeNull()
    expect(validateDecorationConfig({ ...base, position: 'fullscreen' })).toBeNull()
    expect(validateDecorationConfig({ ...base, density: 'ultra' })).toBeNull()
  })

  it('rejects a config whose theme does not match the event', () => {
    expect(validateDecorationConfig(validCandidate(), 'sakura')).toBeNull()
    expect(validateDecorationConfig(validCandidate(), 'diwali')).not.toBeNull()
  })

  it('rejects out-of-range or non-integer particle counts', () => {
    const base = validCandidate()
    expect(validateDecorationConfig({ ...base, count: 3 })).toBeNull()
    expect(validateDecorationConfig({ ...base, count: 17 })).toBeNull()
    expect(validateDecorationConfig({ ...base, count: 12.5 })).toBeNull()
    expect(validateDecorationConfig({ ...base, count: '12' })).toBeNull()
    expect(validateDecorationConfig({ ...base, count: NaN })).toBeNull()
  })

  it('rejects unapproved or malformed palette colors', () => {
    const base = validCandidate()
    expect(validateDecorationConfig({ ...base, palette: [] })).toBeNull()
    expect(validateDecorationConfig({ ...base, palette: ['#ff0000'] })).toBeNull() // well-formed, unapproved
    expect(validateDecorationConfig({ ...base, palette: ['#fff'] })).toBeNull() // malformed
    expect(validateDecorationConfig({ ...base, palette: ['red'] })).toBeNull()
    expect(validateDecorationConfig({ ...base, palette: [42] })).toBeNull()
    expect(validateDecorationConfig({ ...base, palette: ['#f59e0b', '#d97706', '#f59e0b', '#d97706', '#f59e0b'] })).toBeNull() // >4
  })

  it('never accepts HTML or script payloads anywhere', () => {
    const base = validCandidate()
    expect(validateDecorationConfig({ ...base, kind: '<script>alert(1)</script>' })).toBeNull()
    expect(validateDecorationConfig({ ...base, shape: '<img src=x onerror=1>' })).toBeNull()
    expect(
      validateDecorationConfig({ ...base, html: '<iframe src="evil"></iframe>' }),
    ).toBeNull() // unknown key — rejected, the schema is a strict whitelist
    expect(validateDecorationConfig({ ...base, style: 'position:fixed' })).toBeNull()
  })

  it('rejects prototype-pollution style keys', () => {
    const polluted = JSON.parse('{"__proto__": {"polluted": true}}') as object
    expect(validateDecorationConfig({ ...validCandidate(), ...polluted })).toBeNull()

    const nullProto = Object.create(null) as Record<string, unknown>
    Object.assign(nullProto, validCandidate())
    nullProto['__proto__'] = { polluted: true }
    expect(validateDecorationConfig(nullProto)).toBeNull()

    const withCtor = { ...validCandidate(), constructor: 'hacked' }
    expect(validateDecorationConfig(withCtor)).toBeNull()
  })
})

describe('AI recommendation pipeline', () => {
  it('every calendar event produces a schema-valid recommendation', () => {
    for (const event of EVENT_CALENDAR) {
      const recommended = aiRecommendDecoration({ event })
      const validated = validateDecorationConfig(recommended, event.theme)
      expect(validated, `event ${event.id}`).not.toBeNull()
      expect(validated!.theme).toBe(event.theme)
    }
  })

  it('is deterministic — same event, same recommendation', () => {
    const event = EVENT_CALENDAR[0]
    expect(aiRecommendDecoration({ event })).toEqual(aiRecommendDecoration({ event }))
  })

  it('recommendDecoration is the only path to a renderable config', () => {
    const diwali = EVENT_CALENDAR.find((e) => e.id === 'diwali')!
    const config = recommendDecoration({ event: diwali })
    expect(config).not.toBeNull()
    expect(config!.theme).toBe('diwali')
  })

  it('fails soft when the event/theme is corrupted — null, never a throw', () => {
    const broken = { ...EVENT_CALENDAR[0], theme: 'not-a-theme' as ThemeId }
    expect(() => recommendDecoration({ event: broken })).not.toThrow()
    expect(recommendDecoration({ event: broken })).toBeNull()
  })
})
