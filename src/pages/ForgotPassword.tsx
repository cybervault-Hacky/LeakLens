import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { AuthAlert, AuthShell } from '../components/auth/AuthShell'
import { Button } from '../components/ui/Button'
import { TextField } from '../components/ui/TextField'
import { requestPasswordReset } from '../lib/auth'
import { validateEmail } from '../lib/authValidation'

export function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    const issue = validateEmail(email)
    setEmailError(issue)
    if (issue) return
    setBusy(true)
    try {
      const result = await requestPasswordReset(email)
      if (!result.ok) {
        setFormError(result.error)
        return
      }
      setSent(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell
      title="Reset your password"
      subtitle="Enter the email for your account and we’ll send you a secure link to choose a new password."
      footer={
        <>
          Remembered it?{' '}
          <Link to="/login" className="font-medium text-brand-600 hover:text-brand-700 dark:hover:text-brand-300 dark:text-brand-400 dark:hover:text-brand-300 focus-ring">
            Back to sign in
          </Link>
        </>
      }
    >
      {sent ? (
        <div className="flex items-start gap-3 rounded-lg border border-line bg-surface-2 p-4 text-sm text-ink-muted">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <p>
            If an account exists for <span className="font-medium text-ink">{email.trim()}</span>, a
            reset link is on its way. It expires after one hour and can only be used once. Check your
            spam folder if you don’t see it.
          </p>
        </div>
      ) : (
        <>
          {formError && (
            <div className="mb-4">
              <AuthAlert message={formError} />
            </div>
          )}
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
            <Button type="submit" size="lg" className="w-full" disabled={busy}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {busy ? 'Sending…' : 'Send reset link'}
            </Button>
          </form>
        </>
      )}
    </AuthShell>
  )
}
