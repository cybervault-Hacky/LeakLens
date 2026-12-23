// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest'
import {
  applyResolvedTheme,
  readStoredThemePreference,
  resolveTheme,
  THEME_STORAGE_KEY,
  writeStoredThemePreference,
} from './theme'

describe('resolveTheme', () => {
  it('explicit light/dark always win over the OS setting', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('light', false)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('dark', true)).toBe('dark')
  })

  it('system follows the OS', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })
})

describe('theme persistence', () => {
  beforeEach(() => window.localStorage.clear())

  it('defaults to system when nothing is stored or the value is garbage', () => {
    expect(readStoredThemePreference()).toBe('system')
    window.localStorage.setItem(THEME_STORAGE_KEY, 'neon')
    expect(readStoredThemePreference()).toBe('system')
  })

  it('round-trips a stored preference', () => {
    writeStoredThemePreference('dark')
    expect(readStoredThemePreference()).toBe('dark')
    writeStoredThemePreference('light')
    expect(readStoredThemePreference()).toBe('light')
  })
})

describe('applyResolvedTheme', () => {
  it('toggles the dark class and color-scheme on the root element', () => {
    applyResolvedTheme('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.style.colorScheme).toBe('dark')

    applyResolvedTheme('light')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.documentElement.style.colorScheme).toBe('light')
  })
})
