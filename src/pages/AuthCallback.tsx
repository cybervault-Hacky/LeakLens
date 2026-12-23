import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { AuthAlert, AuthShell, AuthSpinner } from '../components/auth/AuthShell'
import { Button } from '../components/ui/Button'
import { supabase } from '../lib/supabase'
import { safeNextPath } from '../lib/auth'

/**
 * Single landing point for Supabase Auth redirects: email confirmation,
 * Google OAuth, and magic-link sign-ins. With PKCE the server sends a
 * `?code=`; exchange it here. Implicit tokens in the URL fragment are
 * picked up by supabase-js `detectSessionInUrl` — a final getSession()
 * check covers both. `PASSWORD_RECOVERY` hands off to /reset-password.
 */
export function AuthCallback() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [error, setError] = useState<string | null>(null)
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    let cancelled = false
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    const hashError = hash.get('error_description') || hash.get('error')
    const queryError = params.get('error_description') || params.get('error')
    const shownError = hashError || queryError
    if (shownError) {
      setError(shownError.replace(/\+/g, ' '))
      setChecking(false)
      return
    }
    if (!supabase) {
      setError('Authentication is unavailable in demo mode — connect Supabase first.')
      setChecking(false)
      return
    }

    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (cancelled) return
      if (event === 'PASSWORD_RECOVERY') navigate('/reset-password', { replace: true })
    })

    void (async () => {
      const code = params.get('code')
      if (code) {
        const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code)
        if (exchangeError && !cancelled) {
          setError(exchangeError.message)
          setChecking(false)
          return
        }
      }
      // Give the subscription a tick to deliver the session, then poll once.
      await new Promise((r) => setTimeout(r, 150))
      if (cancelled) return
      const { data } = await supabase.auth.getSession()
      if (cancelled) return
      if (data.session?.user && !data.session.user.is_anonymous) {
        navigate(safeNextPath(params.get('next')), { replace: true })
      } else if (data.session?.user?.is_anonymous) {
        // An anonymous session was restored but nothing signed in.
        navigate('/login', { replace: true })
      } else {
        setError('We could not sign you in from that link. It may have expired — try signing in again.')
        setChecking(false)
      }
    })()

    return () => {
      cancelled = true
      data.subscription.unsubscribe()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (checking && !error) {
    return (
      <AuthShell title="Signing you in…" subtitle="Confirming your secure link.">
        <AuthSpinner label="Signing you in…" />
      </AuthShell>
    )
  }

  return (
    <AuthShell
      title="Sign-in link problem"
      subtitle="That link could not be used. It may have expired or already been used — sign in again to get a fresh one."
      footer={
        <Link to="/signup" className="font-medium text-brand-600 hover:text-brand-700 dark:hover:text-brand-300 dark:text-brand-400 dark:hover:text-brand-300 focus-ring">
          Create an account
        </Link>
      }
    >
      {error && <AuthAlert message={error} />}
      <Button className="mt-5 w-full" onClick={() => navigate('/login', { replace: true })}>
        Go to sign in
      </Button>
    </AuthShell>
  )
}
