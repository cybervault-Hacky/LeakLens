import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  applyResolvedTheme,
  readStoredThemePreference,
  resolveTheme,
  systemPrefersDark,
  writeStoredThemePreference,
  type ResolvedTheme,
  type ThemePreference,
} from './theme'

export type { ResolvedTheme, ThemePreference }
export { THEME_PREFERENCES } from './theme'

interface ThemeContextValue {
  /** What the user picked: light, dark, or follow the OS. */
  preference: ThemePreference
  /** What is actually rendered right now. */
  resolved: ResolvedTheme
  setPreference: (preference: ThemePreference) => void
}

const ThemeContext = createContext<ThemeContextValue>({
  preference: 'system',
  resolved: 'light',
  setPreference: () => {},
})

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>(() =>
    typeof window === 'undefined' ? 'system' : readStoredThemePreference(),
  )
  const [resolved, setResolved] = useState<ResolvedTheme>(() =>
    typeof window === 'undefined' ? 'light' : resolveTheme(preference, systemPrefersDark()),
  )

  const apply = useCallback((pref: ThemePreference) => {
    const next = resolveTheme(pref, systemPrefersDark())
    setResolved(next)
    applyResolvedTheme(next)
  }, [])

  // First mount: sync the DOM with React state (the inline <head> script
  // already painted the right theme; this keeps state authoritative).
  useEffect(() => {
    apply(preference)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Follow OS changes only while "System" is selected.
  useEffect(() => {
    if (preference !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => apply('system')
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [preference, apply])

  const setPreference = useCallback(
    (next: ThemePreference) => {
      setPreferenceState(next)
      writeStoredThemePreference(next)
      apply(next)
    },
    [apply],
  )

  const value = useMemo(
    () => ({ preference, resolved, setPreference }),
    [preference, resolved, setPreference],
  )
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext)
}
