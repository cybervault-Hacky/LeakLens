import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

/**
 * The app intentionally degrades gracefully when Supabase is not configured:
 * `supabase` is null and the UI falls back to sample data so nothing crashes
 * and no screen is left blank. When Supabase IS configured, real Supabase
 * Auth governs access — see `src/lib/AuthContext.tsx` and
 * `src/components/auth/ProtectedRoute.tsx`.
 */
export const isSupabaseConfigured = Boolean(url && anonKey)

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url as string, anonKey as string, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // PKCE so OAuth / email links return a `?code=` that
        // /auth/callback can exchange explicitly (no implicit-flow tokens
        // leaked into the URL fragment on shared devices).
        flowType: 'pkce',
        detectSessionInUrl: true,
      },
    })
  : null

/**
 * Resolves the current authenticated user id from the persisted session.
 *
 * Unlike the previous anonymous-visitor behaviour, this NEVER creates a
 * session on its own: it returns the id only when a real session already
 * exists (email/password or OAuth, persisted in localStorage by
 * supabase-js). Callers that need data and get `null` must ask the user to
 * sign in — anonymous sign-ins are no longer used to gate data access.
 *
 * Anonymous users who were created under the old behaviour can be turned
 * into permanent accounts without losing their rows: calling
 * `supabase.auth.updateUser({ email, password })` on an anonymous session
 * links the credentials to the SAME auth.users id (see
 * `signUpWithEmail` in `src/lib/auth.ts`), so every row owned by that id
 * stays attached.
 */
export async function ensureUserId(): Promise<string | null> {
  if (!supabase) return null
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession()
    return session?.user?.id ?? null
  } catch (e) {
    console.error(
      '[LeakLens] session lookup failed —',
      e instanceof Error ? e.message : String(e),
    )
    return null
  }
}
