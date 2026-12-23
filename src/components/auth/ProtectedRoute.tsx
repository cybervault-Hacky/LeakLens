import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../../lib/AuthContext'
import { AuthShell, AuthSpinner } from './AuthShell'

/**
 * Gates the app shell. When Supabase is configured, only a real
 * (non-anonymous) authenticated session may enter; anonymous and signed-out
 * visitors are sent to /login with their destination preserved. In demo
 * mode (no Supabase config) browsing stays open, as before.
 */
export function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, loading, isDemo, isAnonymous, degraded } = useAuth()
  const location = useLocation()

  if (degraded) return <>{children}</>
  if (loading) {
    return (
      <AuthShell title="LeakLens" subtitle="Checking your session…">
        <AuthSpinner label="Checking your session…" />
      </AuthShell>
    )
  }
  if (!isDemo && (!user || isAnonymous)) {
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />
  }
  return <>{children}</>
}
