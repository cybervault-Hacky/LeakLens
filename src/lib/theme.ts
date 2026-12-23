/**
 * Theme preference model (Light / Dark / System).
 *
 * Pure, side-effect-light helpers so the logic is unit-testable without a
 * DOM provider. The provider (`ThemeContext`) owns state; the inline script
 * in `index.html` applies the same resolution before first paint so there
 * is no flash of the wrong theme.
 */

export type ThemePreference = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'leaklens.theme.v1'

export const THEME_PREFERENCES: { value: ThemePreference; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
]

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system'
}

/** Resolve a preference against the OS setting. `prefersDark` is passed in
 *  (from `matchMedia`) so this stays pure. */
export function resolveTheme(preference: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (preference === 'dark') return 'dark'
  if (preference === 'light') return 'light'
  return prefersDark ? 'dark' : 'light'
}

/** Read the stored preference; falls back to `system` on any failure. */
export function readStoredThemePreference(): ThemePreference {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY)
    return isThemePreference(raw) ? raw : 'system'
  } catch {
    return 'system'
  }
}

/** Persist the preference; never throws (private mode etc.). */
export function writeStoredThemePreference(preference: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference)
  } catch {
    // Theme still applies for this session; persistence is best-effort.
  }
}

/** Apply a resolved theme to the document root + `color-scheme`. */
export function applyResolvedTheme(resolved: ResolvedTheme): void {
  const root = document.documentElement
  root.classList.toggle('dark', resolved === 'dark')
  root.style.colorScheme = resolved
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) {
    meta.setAttribute('content', resolved === 'dark' ? '#0a0b0d' : '#f7f8fa')
  }
}

export function systemPrefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  } catch {
    return false
  }
}
