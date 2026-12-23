import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

/**
 * The app intentionally degrades gracefully when Supabase is not configured:
 * `supabase` is null and the UI falls back to sample data so nothing crashes
 * and no screen is left blank.
 */
export const isSupabaseConfigured = Boolean(url && anonKey)

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url as string, anonKey as string, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
      },
    })
  : null

/**
 * Resolves the current user id, signing in anonymously if needed.
 *
 * The database schema requires `auth.uid()` (user_id NOT NULL + RLS), so every
 * read/write must happen within a session. Anonymous sign-in must be enabled
 * in the Supabase dashboard; if it is not, this resolves to null and callers
 * surface a clear error instead of failing silently.
 *
 * The result (success or failure) is memoized for the lifetime of the page so
 * concurrent callers never create duplicate anonymous users.
 */
let userIdPromise: Promise<string | null> | null = null

export function ensureUserId(): Promise<string | null> {
  if (!supabase) return Promise.resolve(null)
  if (!userIdPromise) {
    userIdPromise = (async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession()
        if (session) return session.user.id

        const { data, error } = await supabase.auth.signInAnonymously()
        if (error || !data.session) {
          // Surface the actual auth error (message only — no credentials).
          console.error(
            '[LeakLens] anonymous sign-in failed —',
            error?.message ?? 'no session returned',
          )
          return null
        }
        return data.session.user.id
      } catch (e) {
        console.error(
          '[LeakLens] anonymous sign-in failed —',
          e instanceof Error ? e.message : String(e),
        )
        return null
      }
    })()
  }
  return userIdPromise
}
