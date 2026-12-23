import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { Session, User } from '@supabase/supabase-js'
import { ensureUserId, isSupabaseConfigured, supabase } from './supabase'

interface AuthContextValue {
  user: User | null
  session: Session | null
  /** True until the initial session has been restored. */
  loading: boolean
  /** Supabase not configured — the app is browsing in demo mode. */
  isDemo: boolean
  /** Signed in only as an anonymous visitor (legacy sessions). */
  isAnonymous: boolean
  /**
   * Test doubles mock `supabase` without an `auth` API. In that degraded
   * mode the gate renders the app immediately and `ensureUserId` governs,
   * exactly as before this auth upgrade. Never true in production.
   */
  degraded: boolean
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  session: null,
  loading: true,
  isDemo: !isSupabaseConfigured,
  isAnonymous: false,
  degraded: false,
  signOut: async () => {},
})

/** Supabase client exists but exposes no auth API (test doubles only). */
const degradedAuth =
  Boolean(supabase) && typeof (supabase as { auth?: unknown } | null)?.auth !== 'object'

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState<boolean>(isSupabaseConfigured && !degradedAuth)

  useEffect(() => {
    if (!supabase) {
      setLoading(false)
      return
    }
    // Defensive fallback for test doubles that mock `supabase` without an
    // `auth` API (the audit suites): fall back to the ensureUserId contract
    // instead of leaving every route gated forever.
    if (typeof supabase.auth?.getSession !== 'function') {
      let active = true
      void ensureUserId().then((id) => {
        if (!active) return
        if (id) {
          setUser({
            id,
            aud: 'authenticated',
            role: '',
            email: undefined,
            email_confirmed_at: null,
            phone: undefined,
            confirmation_sent_at: undefined,
            recovery_sent_at: undefined,
            email_change_sent_at: undefined,
            new_email: undefined,
            app_metadata: {},
            user_metadata: {},
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            identities: [],
            is_anonymous: false,
          } as unknown as User)
        }
        setLoading(false)
      })
      return () => {
        active = false
      }
    }

    let active = true
    void supabase.auth.getSession().then(({ data }) => {
      if (!active) return
      setSession(data.session)
      setUser(data.session?.user ?? null)
      setLoading(false)
    })

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession)
      setUser(nextSession?.user ?? null)
      setLoading(false)
    })
    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  const signOut = useCallback(async () => {
    if (supabase && typeof supabase.auth?.signOut === 'function') {
      await supabase.auth.signOut().catch(() => {})
    }
    setSession(null)
    setUser(null)
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      session,
      loading,
      isDemo: !isSupabaseConfigured,
      isAnonymous: Boolean(user?.is_anonymous),
      degraded: degradedAuth,
      signOut,
    }),
    [user, session, loading, signOut],
  )
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext)
}

/** Human-friendly display name from auth metadata, falling back to email. */
export function displayName(user: User | null): string {
  const meta = (user?.user_metadata ?? {}) as Record<string, unknown>
  const name = typeof meta.display_name === 'string' && meta.display_name.trim()
    ? meta.display_name.trim()
    : typeof meta.full_name === 'string' && meta.full_name.trim()
      ? meta.full_name.trim()
      : typeof meta.name === 'string' && meta.name.trim()
        ? meta.name.trim()
        : ''
  return name || user?.email || 'LeakLens user'
}

export function initialsFor(user: User | null): string {
  const name = displayName(user)
  const parts = name.split(/[\s@]+/).filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
  return name.slice(0, 2).toUpperCase()
}
