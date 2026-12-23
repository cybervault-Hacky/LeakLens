// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  loadSeasonalPreference,
  saveSeasonalPreference,
  subscribeSeasonalPreferences,
} from './store'
import { DEFAULT_PREFERENCE } from './types'

const KEY = 'leaklens.seasonal.v1'

beforeEach(() => {
  localStorage.clear()
})

describe('loadSeasonalPreference', () => {
  it('returns the defaults when nothing is stored', () => {
    expect(loadSeasonalPreference()).toEqual(DEFAULT_PREFERENCE)
    expect(DEFAULT_PREFERENCE.mode).toBe('automatic')
    expect(DEFAULT_PREFERENCE.country).toBeNull()
    expect(DEFAULT_PREFERENCE.previewEventId).toBeNull()
  })

  it('returns defaults for corrupt or hostile JSON without throwing', () => {
    localStorage.setItem(KEY, 'not-json{{')
    expect(loadSeasonalPreference()).toEqual(DEFAULT_PREFERENCE)
    localStorage.setItem(KEY, '"a string"')
    expect(loadSeasonalPreference()).toEqual(DEFAULT_PREFERENCE)
    localStorage.setItem(KEY, '[]')
    expect(loadSeasonalPreference()).toEqual(DEFAULT_PREFERENCE)
  })

  it('coerces bad fields instead of trusting them', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ mode: 'banana', country: 42, previewEventId: { evil: 1 } }),
    )
    expect(loadSeasonalPreference()).toEqual(DEFAULT_PREFERENCE)

    localStorage.setItem(
      KEY,
      JSON.stringify({ mode: 'OFF', country: 'in', previewEventId: 'diwali' }),
    )
    expect(loadSeasonalPreference()).toEqual({
      mode: 'off',
      country: 'IN',
      previewEventId: 'diwali',
    })
  })

  it('survives a throwing localStorage (private mode)', () => {
    const spy = vi
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('denied')
      })
    expect(loadSeasonalPreference()).toEqual(DEFAULT_PREFERENCE)
    spy.mockRestore()
  })
})

describe('saveSeasonalPreference', () => {
  it('persists, normalizes and returns the saved preference', () => {
    const saved = saveSeasonalPreference({
      mode: 'on',
      country: 'jp',
      previewEventId: 'jpn-new-year',
    })
    expect(saved).toEqual({ mode: 'on', country: 'JP', previewEventId: 'jpn-new-year' })
    expect(loadSeasonalPreference()).toEqual(saved)
    expect(JSON.parse(localStorage.getItem(KEY)!).mode).toBe('on')
  })

  it('merges with the existing preference (partial updates)', () => {
    saveSeasonalPreference({ mode: 'on', country: 'IN' })
    const next = saveSeasonalPreference({ previewEventId: 'diwali' })
    expect(next.mode).toBe('on')
    expect(next.country).toBe('IN')
    expect(next.previewEventId).toBe('diwali')
  })

  it('does not throw when storage rejects the write', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    expect(() => saveSeasonalPreference({ mode: 'off' })).not.toThrow()
    spy.mockRestore()
  })
})

describe('subscribeSeasonalPreferences', () => {
  it('notifies listeners on save and stops after unsubscribe', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeSeasonalPreferences(listener)
    saveSeasonalPreference({ mode: 'on' })
    expect(listener).toHaveBeenCalledTimes(1)
    saveSeasonalPreference({ mode: 'off' })
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
    saveSeasonalPreference({ mode: 'automatic' })
    expect(listener).toHaveBeenCalledTimes(2)
  })
})

describe('preference round-trip through the whole feature', () => {
  it('off stays off, manual country survives reloads', () => {
    saveSeasonalPreference({ mode: 'off', country: 'US' })
    expect(loadSeasonalPreference()).toEqual({
      mode: 'off',
      country: 'US',
      previewEventId: null,
    })
    saveSeasonalPreference({ mode: 'automatic' })
    expect(loadSeasonalPreference().country).toBe('US') // country kept for later
  })
})
