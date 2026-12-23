import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { AuthAlert, AuthShell, AuthSpinner } from '../components/auth/AuthShell'
import { PasswordField } from '../components/auth/PasswordField'
import { Button } from '../components/ui/Button'
import { supabase } from '../lib/supabase'
import { updatePassword } from '../lib/auth'
import { validatePassword, validatePasswordConfirmation } from '../lib/authValidation'
import { useAuth } from '../lib/AuthContext'

/**
 * Landed on from the emailed reset link (PKCE `?code=`, exchanged by the
 * Supabase client on load, or an implicit token in the fragment).
 * `PASSWORD_RECOVERY` marks a valid recovery session; an existing session
 * is also accepted because Supabase establishes it during the exchange.
 */
export function ResetPassword() {
  const navigate = useNavigate()
  const { user, loading } = useAuth()
  const [ready, setReady] = useState(false)
  const [checking, setChecking] = useState(true)
  const [invalid, setInvalid] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [errors, setErrors] = useState<Record<string, string | null>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    if (!supabase) {
      setInvalid(true)
      setChecking(false)
      return
    }
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') setReady(true)
    })
    void supabase.auth.getSession().then(({ data }) => {
      if (data.session) setReady(true)
      setChecking(false)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!loading && user && !user.is_anonymous) setReady(true)
  }, [loading, user])

  if (done) {
    return (
      <AuthShell
        title="Password updated"
        subtitle="Your new password is active. You can now sign in with it."
        footer={
          <Link to="/login" className="font-medium text-brand-600 hover:text-brand-700 dark:hover:text-brand-300 dark:text-brand-400 dark:hover:text-brand-300 focus-ring">
            Sign in
          </Link>
        }
      >
        <div className="flex items-start gap-3 rounded-lg border border-line bg-surface-2 p-4 text-sm text-ink-muted">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <p>Password updated successfully. For your security, other devices will need to sign in again.</p>
        </div>
        <Button className="mt-5 w-full" onClick={() => navigate('/login', { replace: true })}>
          Sign in with new password
        </Button>
      </AuthShell>
    )
  }

  if (checking || loading) {
    return (
      <AuthShell title="Reset your password" subtitle="Verifying your reset link…">
        <AuthSpinner label="Verifying your reset link…" />
      </AuthShell>
    )
  }

  if (invalid || !ready) {
    return (
      <AuthShell
        title="Reset your password"
        subtitle="Open the reset link from your email to choose a new password. Links expire after one hour and can only be used once."
        footer={
          <Link to="/forgot-password" className="font-medium text-brand-600 hover:text-brand-700 dark:hover:text-brand-300 dark:text-brand-400 dark:hover:text-brand-300 focus-ring">
            Request a new reset link
          </Link>
        }
      >
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300">
          This reset link is invalid or has expired. Request a new one and open it straight away.
        </div>
        <Button variant="secondary" className="mt-5 w-full" onClick={() => navigate('/forgot-password')}>
          Request a new reset link
        </Button>
      </AuthShell>
    )
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    const nextErrors = {
      password: validatePassword(password),
      confirmation: validatePasswordConfirmation(password, confirmation),
    }
    setErrors(nextErrors)
    if (Object.values(nextErrors).some(Boolean)) return
    setBusy(true)
    try {
      const result = await updatePassword(password)
      if (!result.ok) {
        setFormError(result.error)
        return
      }
      setDone(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell
      title="Choose a new password"
      subtitle="Pick a password you don’t use anywhere else. It will take effect immediately."
      footer={
        <Link to="/login" className="font-medium text-brand-600 hover:text-brand-700 dark:hover:text-brand-300 dark:text-brand-400 dark:hover:text-brand-300 focus-ring">
          Back to sign in
        </Link>
      }
    >
      {formError && (
        <div className="mb-4">
          <AuthAlert message={formError} />
        </div>
      )}
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <PasswordField
          label="New password"
          name="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.password ?? undefined}
          hint="At least 8 characters, with a letter and a number."
        />
        <PasswordField
          label="Confirm new password"
          name="password_confirmation"
          autoComplete="new-password"
          value={confirmation}
          onChange={(e) => setConfirmation(e.target.value)}
          error={errors.confirmation ?? undefined}
        />
        <Button type="submit" size="lg" className="w-full" disabled={busy}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {busy ? 'Updating…' : 'Update password'}
        </Button>
      </form>
    </AuthShell>
  )
}
