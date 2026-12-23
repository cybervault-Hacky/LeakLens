import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Logo } from '../ui/Logo'
import { cn } from '../../lib/utils'

/**
 * Shared shell for /login, /signup, /forgot-password, /reset-password and
 * /auth/callback — a quiet, centred card over the app canvas. Theme-aware
 * through the semantic tokens, so it follows Light/Dark/System.
 */
export function AuthShell({
  title,
  subtitle,
  children,
  footer,
  wide = false,
}: {
  title: string
  subtitle?: string
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}) {
  return (
    <div className="flex min-h-screen flex-col bg-canvas px-4 py-10 sm:py-14">
      <header className="mx-auto w-full max-w-md">
        <Link to="/" className="flex items-center gap-2.5 focus-ring" aria-label="LeakLens home">
          <span className="text-brand-600 dark:text-brand-400">
            <Logo />
          </span>
          <span className="text-[15px] font-semibold tracking-tight text-ink">LeakLens</span>
        </Link>
      </header>

      <main className="mx-auto flex w-full max-w-md flex-1 items-center py-8">
        <div
          className={cn(
            'w-full rounded-2xl border border-line bg-surface p-6 shadow-card sm:p-8',
            wide && 'sm:p-9',
          )}
        >
          <h1 className="text-xl font-semibold tracking-tight text-ink">{title}</h1>
          {subtitle && <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">{subtitle}</p>}
          <div className="mt-6">{children}</div>
          {footer && <div className="mt-6 border-t border-line pt-5 text-center text-sm text-ink-muted">{footer}</div>}
        </div>
      </main>

      <p className="mx-auto w-full max-w-md text-center text-xs text-ink-subtle">
        Catch secrets before they leak. Source code is analysed in your browser only.
      </p>
    </div>
  )
}

export function AuthAlert({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300"
    >
      {message}
    </p>
  )
}

export function AuthDivider() {
  return (
    <div className="flex items-center gap-3 py-4" aria-hidden="true">
      <span className="h-px flex-1 bg-line" />
      <span className="text-xs font-medium text-ink-subtle">or continue with email</span>
      <span className="h-px flex-1 bg-line" />
    </div>
  )
}

export function AuthSpinner({ label }: { label: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-10 text-center" role="status" aria-label={label}>
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-line-strong border-t-brand-600" />
      <p className="mt-4 text-sm text-ink-muted">{label}</p>
    </div>
  )
}
