// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { EVENT_CALENDAR } from './events'
import {
  AI_ACCENT_COLORS,
  clearSeasonalAiCache,
  fallbackSeasonalAiConfig,
  requestSeasonalAiConfig,
  validateSeasonalAiConfig,
} from './seasonal-ai'

const christmas = EVENT_CALENDAR.find((e) => e.id === 'christmas')!
const diwali = EVENT_CALENDAR.find((e) => e.id === 'diwali')!

const validConfig = {
  eventId: 'christmas',
  accentLight: '#93c5fd',
  accentDark: '#dbeafe',
  stickers: ['wreath', 'pine-branch', 'holly', 'bell'],
  placement: 'corners',
  density: 'standard',
  greeting: 'Season’s greetings',
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('validateSeasonalAiConfig — strict allowlist', () => {
  it('accepts a well-formed, fully approved configuration', () => {
    const result = validateSeasonalAiConfig(validConfig, 'christmas')
    expect(result).toMatchObject({ eventId: 'christmas', placement: 'corners' })
    expect(Object.isFrozen(result)).toBe(true)
  })

  it('rejects non-objects, arrays and primitives', () => {
    for (const bad of [null, undefined, 42, 'christmas', [], () => {}]) {
      expect(validateSeasonalAiConfig(bad, 'christmas')).toBeNull()
    }
  })

  it('rejects unknown keys, including injection-shaped ones', () => {
    expect(validateSeasonalAiConfig({ ...validConfig, html: '<script>alert(1)</script>' }, 'christmas')).toBeNull()
    expect(validateSeasonalAiConfig({ ...validConfig, style: 'position:fixed' }, 'christmas')).toBeNull()
    expect(validateSeasonalAiConfig({ ...validConfig, onClick: 'evil()' }, 'christmas')).toBeNull()
    // Parsing raw JSON creates an own "__proto__" key (spread and
    // assignment would only set the prototype) — how a malicious
    // model payload would actually arrive.
    const protoPayload = JSON.parse(
      '{"eventId":"christmas","accentLight":"#93c5fd","accentDark":"#dbeafe","stickers":["star"],"placement":"corners","density":"subtle","__proto__":{"polluted":true}}',
    )
    expect(Object.keys(protoPayload)).toContain('__proto__')
    expect(validateSeasonalAiConfig(protoPayload, 'christmas')).toBeNull()
  })

  it('rejects configs for the wrong event', () => {
    expect(validateSeasonalAiConfig(validConfig, 'diwali')).toBeNull()
  })

  it('rejects unapproved or malformed accent colors', () => {
    expect(validateSeasonalAiConfig({ ...validConfig, accentLight: '#123456' }, 'christmas')).toBeNull()
    expect(validateSeasonalAiConfig({ ...validConfig, accentLight: 'red' }, 'christmas')).toBeNull()
    expect(validateSeasonalAiConfig({ ...validConfig, accentDark: '#93c5fd00' }, 'christmas')).toBeNull()
  })

  it('rejects unknown stickers, empty or oversized sticker lists', () => {
    expect(validateSeasonalAiConfig({ ...validConfig, stickers: ['tinsel'] }, 'christmas')).toBeNull()
    expect(validateSeasonalAiConfig({ ...validConfig, stickers: [] }, 'christmas')).toBeNull()
    expect(
      validateSeasonalAiConfig(
        { ...validConfig, stickers: ['star', 'star', 'star', 'star', 'star'] },
        'christmas',
      ),
    ).toBeNull()
  })

  it('rejects unknown placements and densities', () => {
    expect(validateSeasonalAiConfig({ ...validConfig, placement: 'full-screen' }, 'christmas')).toBeNull()
    expect(validateSeasonalAiConfig({ ...validConfig, density: 'heavy' }, 'christmas')).toBeNull()
  })

  it('rejects markup or script-shaped greetings, accepts plain text', () => {
    expect(validateSeasonalAiConfig({ ...validConfig, greeting: '<img src=x onerror=alert(1)>' }, 'christmas')).toBeNull()
    expect(validateSeasonalAiConfig({ ...validConfig, greeting: 'javascript:alert(1)' }, 'christmas')).toBeNull()
    expect(validateSeasonalAiConfig({ ...validConfig, greeting: 'x'.repeat(61) }, 'christmas')).toBeNull()
    expect(validateSeasonalAiConfig({ ...validConfig, greeting: 'Happy holidays!' }, 'christmas')?.greeting).toBe('Happy holidays!')
    const { greeting: _omit, ...noGreeting } = validConfig
    expect(validateSeasonalAiConfig(noGreeting, 'christmas')).not.toBeNull()
  })
})

describe('fallbackSeasonalAiConfig — deterministic and always valid', () => {
  it('every calendar event produces a schema-valid fallback', () => {
    for (const event of EVENT_CALENDAR) {
      const config = fallbackSeasonalAiConfig(event)
      expect(validateSeasonalAiConfig(config, event.id)).not.toBeNull()
    }
  })

  it('is deterministic — same event, same configuration', () => {
    expect(fallbackSeasonalAiConfig(christmas)).toEqual(fallbackSeasonalAiConfig(christmas))
    expect(fallbackSeasonalAiConfig(diwali)).toEqual(fallbackSeasonalAiConfig(diwali))
  })

  it('uses Christmas-appropriate, event-specific sticker sets', () => {
    expect(fallbackSeasonalAiConfig(christmas).stickers).toEqual(['wreath', 'pine-branch', 'holly', 'bell'])
    expect(fallbackSeasonalAiConfig(diwali).stickers).toContain('diya')
    expect(fallbackSeasonalAiConfig(EVENT_CALENDAR.find((e) => e.id === 'halloween')!).stickers).toContain('pumpkin')
    expect(fallbackSeasonalAiConfig(EVENT_CALENDAR.find((e) => e.id === 'holi')!).stickers).toEqual(['color-dot', 'color-dot', 'color-dot'])
  })

  it('only emits allowlisted accents', () => {
    for (const event of EVENT_CALENDAR) {
      const config = fallbackSeasonalAiConfig(event)
      expect(AI_ACCENT_COLORS.has(config.accentLight)).toBe(true)
      expect(AI_ACCENT_COLORS.has(config.accentDark)).toBe(true)
    }
  })
})

describe('requestSeasonalAiConfig — gateway integration', () => {
  it('uses a validated AI config when the gateway returns one', async () => {
    const invoke = vi.fn().mockResolvedValue({ data: { ok: true, provider: 'gemini', config: validConfig }, error: null })
    const result = await requestSeasonalAiConfig({
      event: christmas,
      country: 'US',
      themeMode: 'light',
      invokeImpl: invoke,
    })
    expect(result.source).toBe('ai')
    expect(result.config.stickers).toContain('wreath')
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'seasonal-config', eventId: 'christmas', country: 'US', themeMode: 'light' }),
    )
  })

  it('falls back when the gateway says not_configured', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: { ok: false, code: 'not_configured', error: 'No AI provider is configured yet.' },
      error: null,
    })
    const result = await requestSeasonalAiConfig({ event: christmas, country: 'US', themeMode: 'dark', invokeImpl: invoke })
    expect(result.source).toBe('fallback')
    expect(result.config).toEqual(fallbackSeasonalAiConfig(christmas))
  })

  it('falls back when the gateway returns invalid model output', async () => {
    const invoke = vi.fn().mockResolvedValue({
      data: { ok: true, provider: 'gemini', config: { ...validConfig, stickers: ['<script>'] } },
      error: null,
    })
    const result = await requestSeasonalAiConfig({ event: christmas, country: 'US', themeMode: 'light', invokeImpl: invoke })
    expect(result.source).toBe('fallback')
    expect(result.config.stickers).toEqual(['wreath', 'pine-branch', 'holly', 'bell'])
  })

  it('falls back when the gateway is unreachable', async () => {
    const invoke = vi.fn().mockResolvedValue({ data: null, error: new Error('Failed to fetch') })
    const result = await requestSeasonalAiConfig({ event: diwali, country: 'IN', themeMode: 'light', invokeImpl: invoke })
    expect(result.source).toBe('fallback')
    expect(result.config.eventId).toBe('diwali')
  })

  it('caches a validated AI config and clears on restore', async () => {
    const invoke = vi.fn().mockResolvedValue({ data: { ok: true, provider: 'groq', config: validConfig }, error: null })
    await requestSeasonalAiConfig({ event: christmas, country: 'US', themeMode: 'light', invokeImpl: invoke })
    await requestSeasonalAiConfig({ event: christmas, country: 'US', themeMode: 'light', invokeImpl: invoke })
    expect(invoke).toHaveBeenCalledTimes(1)
    clearSeasonalAiCache()
    await requestSeasonalAiConfig({ event: christmas, country: 'US', themeMode: 'light', invokeImpl: invoke })
    expect(invoke).toHaveBeenCalledTimes(2)
  })
})
