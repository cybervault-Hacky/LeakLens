import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveSeasonalPlan } from './resolve'
import { fallbackSeasonalAiConfig } from './seasonal-ai'

/** Local noon on a calendar date — immune to timezone shifts. */
function d(year: number, month: number, day: number): Date {
  return new Date(year, month - 1, day, 12, 0, 0, 0)
}

const aiImpl = vi.fn(async (input: { event: { id: string } }) => ({
  config: fallbackSeasonalAiConfig({ id: input.event.id, theme: 'winter' } as never),
  source: 'fallback' as const,
  configured: false,
}))

beforeEach(() => {
  aiImpl.mockClear()
})

describe('resolveSeasonalPlan — lead-in and Off guarantees', () => {
  it('activates an eligible event 10 days before its window', async () => {
    const plan = await resolveSeasonalPlan({
      preference: { mode: 'automatic', country: 'US', previewEventId: null },
      now: d(2026, 12, 14),
      aiImpl,
    })
    expect(plan?.event.id).toBe('christmas')
    expect(plan?.viaLeadIn).toBe(true)
    expect(plan?.viaPreview).toBe(false)
  })

  it('shows no decoration before the lead-in starts', async () => {
    const plan = await resolveSeasonalPlan({
      preference: { mode: 'automatic', country: 'US', previewEventId: null },
      now: d(2026, 12, 13),
      aiImpl,
    })
    expect(plan).toBeNull()
  })

  it('never decorates a country the event is not configured for', async () => {
    const plan = await resolveSeasonalPlan({
      preference: { mode: 'automatic', country: 'IN', previewEventId: null },
      now: d(2026, 12, 14),
      aiImpl,
    })
    expect(plan).toBeNull()
  })

  it('mode off never consults detection or AI', async () => {
    const detect = vi.fn(async () => 'US')
    const plan = await resolveSeasonalPlan({
      preference: { mode: 'off', country: null, previewEventId: null },
      now: d(2026, 12, 24),
      detectImpl: detect,
      aiImpl,
    })
    expect(plan).toBeNull()
    expect(detect).not.toHaveBeenCalled()
    expect(aiImpl).not.toHaveBeenCalled()
  })

  it('preview stays deterministic and offline', async () => {
    const plan = await resolveSeasonalPlan({
      preference: { mode: 'automatic', country: null, previewEventId: 'diwali' },
      now: d(2026, 1, 1),
      aiImpl,
    })
    expect(plan?.event.id).toBe('diwali')
    expect(plan?.viaPreview).toBe(true)
    expect(plan?.aiSource).toBe('fallback')
    expect(aiImpl).not.toHaveBeenCalled()
  })

  it('in-window events are not flagged as lead-in', async () => {
    const plan = await resolveSeasonalPlan({
      preference: { mode: 'automatic', country: 'US', previewEventId: null },
      now: d(2026, 12, 25),
      aiImpl,
    })
    expect(plan?.event.id).toBe('christmas')
    expect(plan?.viaLeadIn).toBe(false)
  })
})
