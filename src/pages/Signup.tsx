import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { AuthAlert, AuthDivider, AuthShell } from '../components/auth/AuthShell'
import { GoogleButton } from '../components/auth/GoogleButton'
import { PasswordField } from '../components/auth/PasswordField'
import { Button } from '../components/ui/Button'
import { TextField } from '../components/ui/TextField'
import { resendEmailConfirmation, safeNextPath, signInWithGoogle, signUpWithEmail } from '../lib/auth'
import {
  validateDisplayName,
  validateEmail,
  validatePassword,
  validatePasswordConfirmation,
} from '../lib/authValidation'
import { useAuth } from '../lib/AuthContext'

export function Signup() {
  const navigate = useNavigate()
  const { user, loading: authLoading } = useAuth()
  const [params] = useSearchParams()
  const next = safeNextPath(params.get('next'))

  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [errors, setErrors] = useState<Record<string, string | null>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [googleBusy, setGoogleBusy] = useState(false)
  const [pendingEmail, setPendingEmail] = useState<string | null>(null)
  const [resent, setResent] = useState(false)

  useEffect(() => {
    if (!authLoading && user && !user.is_anonymous) navigate(next, { replace: true })
  }, [authLoading, user, next, navigate])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    setResent(false)
    const nextErrors = {
      name: validateDisplayName(name),
      email: validateEmail(email),
      password: validatePassword(password),
      confirmation: validatePasswordConfirmation(password, confirmation),
    }
    setErrors(nextErrors)
    if (Object.values(nextErrors).some(Boolean)) return
    setBusy(true)
    try {
      const result = await signUpWithEmail({ name, email, password })
      if (!result.ok) {
        setFormError(result.error)
        return
      }
      if (result.needsEmailConfirmation) {
        setPendingEmail(email.trim())
      } else {
        navigate(next, { replace: true })
      }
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
  }

  async function onResend() {
    if (!pendingEmail) return
    setBusy(true)
    const result = await resendEmailConfirmation(pendingEmail)
    setBusy(false)
    if (result.ok) setResent(true)
    else setFormError(result.error)
  }

  if (pendingEmail) {
    return (
      <AuthShell
        title="Check your inbox"
        subtitle={`We sent a confirmation link to ${pendingEmail}. Click it to finish creating your account — your scans will then be tied to it.`}
        footer={
          <>
            Already confirmed?{' '}
            <Link to={`/login?next=${encodeURIComponent(next)}`} className="font-medium text-brand-600 hover:text-brand-700 dark:hover:text-brand-300 dark:text-brand-400 dark:hover:text-brand-300 focus-ring">
              Sign in
            </Link>
          </>
        }
      >
        <div className="flex items-start gap-3 rounded-lg border border-line bg-surface-2 p-4 text-sm text-ink-muted">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <p>
            No confirmation email yet? Check spam, or resend the link. The link expires after one hour
            and can only be used once.
          </p>
        </div>
        {formError && <div className="mt-4"><AuthAlert message={formError} /></div>}
        {resent && (
          <p role="status" className="mt-4 text-sm font-medium text-emerald-700 dark:text-emerald-300 dark:text-emerald-400">
            Confirmation email resent — check your inbox.
          </p>
        )}
        <Button variant="secondary" className="mt-5 w-full" onClick={onResend} disabled={busy}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          Resend confirmation email
        </Button>
      </AuthShell>
    )
  }

  return (
    <AuthShell
      title="Create your account"
      subtitle="Start scanning for leaked secrets in minutes. Your account keeps scans, findings and schedules private to you."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login" className="font-medium text-brand-600 hover:text-brand-700 dark:hover:text-brand-300 dark:text-brand-400 dark:hover:text-brand-300 focus-ring">
            Sign in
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
          label="Display name"
          name="name"
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={errors.name ?? undefined}
          hint="Optional. Used to personalise your workspace."
        />
        <TextField
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={errors.email ?? undefined}
          placeholder="you@company.com"
        />
        <PasswordField
          label="Password"
          name="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.password ?? undefined}
          hint="At least 8 characters, with a letter and a number."
        />
        <PasswordField
          label="Confirm password"
          name="password_confirmation"
          autoComplete="new-password"
          value={confirmation}
          onChange={(e) => setConfirmation(e.target.value)}
          error={errors.confirmation ?? undefined}
        />
        <Button type="submit" size="lg" className="w-full" disabled={busy || googleBusy}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {busy ? 'Creating account…' : 'Create account'}
        </Button>
      </form>
    </AuthShell>
  )
}
