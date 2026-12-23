import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { AuthAlert, AuthDivider, AuthShell } from '../components/auth/AuthShell'
import { GoogleButton } from '../components/auth/GoogleButton'
import { PasswordField } from '../components/auth/PasswordField'
import { Button } from '../components/ui/Button'
import { TextField } from '../components/ui/TextField'
import { useToast } from '../components/ui/Toast'
import { signInWithEmail, signInWithGoogle, safeNextPath } from '../lib/auth'
import { validateEmail, validatePassword } from '../lib/authValidation'
import { useAuth } from '../lib/AuthContext'

export function Login() {
  const navigate = useNavigate()
  const toast = useToast()
  const { user, loading: authLoading } = useAuth()
  const [params] = useSearchParams()
  const next = safeNextPath(params.get('next'))

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [googleBusy, setGoogleBusy] = useState(false)

  // Already signed in (e.g. returning from an email link): go straight in.
  useEffect(() => {
    if (!authLoading && user && !user.is_anonymous) navigate(next, { replace: true })
  }, [authLoading, user, next, navigate])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    const emailIssue = validateEmail(email)
    const passwordIssue = validatePassword(password)
    setEmailError(emailIssue)
    setPasswordError(passwordIssue)
    if (emailIssue || passwordIssue) return
    setBusy(true)
    try {
      const result = await signInWithEmail({ email, password })
      if (!result.ok) {
        setFormError(result.error)
        return
      }
      navigate(next, { replace: true })
    } finally {
      setBusy(false)
    }
  }

  async function onGoogle() {
    setFormError(null)
    setGoogleBusy(true)
    const result = await signInWithGoogle(next)
    if (!result.ok) {
      setFormError(result.error)
      setGoogleBusy(false)
    }
    // On success the browser is redirecting to Google.
  }

  return (
    <AuthShell
      title="Sign in to LeakLens"
      subtitle="Welcome back. Sign in to view your scans, findings and schedules."
      footer={
        <>
          New to LeakLens?{' '}
          <Link to="/signup" className="font-medium text-brand-600 hover:text-brand-700 dark:hover:text-brand-300 dark:text-brand-400 dark:hover:text-brand-300 focus-ring">
            Create an account
          </Link>
        </>
      }
    >
      {formError && (
        <div className="mb-4">
          <AuthAlert message={formError} />
        </div>
      )}
      <GoogleButton onClick={onGoogle} disabled={googleBusy || busy}>
        {googleBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
        {googleBusy ? 'Redirecting…' : 'Continue with Google'}
      </GoogleButton>
      <AuthDivider />
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <TextField
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={emailError ?? undefined}
          placeholder="you@company.com"
        />
        <div>
          <PasswordField
            label="Password"
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={passwordError ?? undefined}
          />
          <div className="mt-1.5 text-right">
            <Link
              to="/forgot-password"
              className="text-sm font-medium text-brand-600 hover:text-brand-700 dark:hover:text-brand-300 dark:text-brand-400 dark:hover:text-brand-300 focus-ring"
            >
              Forgot password?
            </Link>
          </div>
        </div>
        <Button type="submit" size="lg" className="w-full" disabled={busy || googleBusy}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
      <p className="mt-4 text-center text-xs text-ink-subtle">
        Protected by Supabase Auth. We never store your password.
      </p>
    </AuthShell>
  )
}
