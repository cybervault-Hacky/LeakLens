import { useEffect, useState, type ReactNode } from 'react'
import { Bell, Check, Mail, X } from 'lucide-react'
import { Button } from '../ui/Button'
import { Toggle } from '../ui/Toggle'
import { useToast } from '../ui/Toast'
import {
  DEFAULT_NOTIFICATION_PREFS,
  loadAccountEmail,
  loadNotificationPreferences,
  loadProviderStatus,
  saveNotificationPreferences,
  type NotificationPrefs,
} from '../../lib/notifications'

/**
 * Notification Preferences — a single Settings section (server-persisted via
 * RLS on notification_preferences). The delivery address always comes from
 * the auth account, never from the device-local profile field. Email
 * sending itself is server-side; the provider status line reflects the
 * engine's real configuration (boolean only — no secrets).
 */
export function NotificationSection() {
  const toast = useToast()
  const [prefs, setPrefs] = useState<NotificationPrefs>({ ...DEFAULT_NOTIFICATION_PREFS })
  const [email, setEmail] = useState<string | null>(null)
  const [emailVerified, setEmailVerified] = useState(false)
  const [providerConfigured, setProviderConfigured] = useState(false)
  const [isDemo, setIsDemo] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const [prefsResult, account, provider] = await Promise.all([
        loadNotificationPreferences(),
        loadAccountEmail(),
        loadProviderStatus(),
      ])
      if (cancelled) return
      if (prefsResult.ok) setPrefs(prefsResult.prefs)
      setIsDemo(prefsResult.isDemo || account.isDemo)
      setEmail(account.email)
      setEmailVerified(account.verified)
      setProviderConfigured(provider.providerConfigured)
      setLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  function update(patch: Partial<NotificationPrefs>) {
    setPrefs((prev) => ({ ...prev, ...patch }))
  }

  async function save() {
    setSaving(true)
    const result = await saveNotificationPreferences(prefs)
    setSaving(false)
    if (result.ok) {
      toast('Notification preferences saved', 'success')
      return
    }
    if (result.reason === 'demo') {
      toast('Connect Supabase to save notification preferences.', 'info')
      return
    }
    if (result.reason === 'auth') {
      toast("Couldn't save — no active session. Try again shortly.", 'info')
      return
    }
    toast(`Couldn't save notification preferences: ${(result.detail ?? 'unknown error').slice(0, 140)}`, 'info')
  }

  const emailOff = !prefs.email_enabled

  return (
    <section className="rounded-xl border border-line bg-surface p-5 shadow-card sm:p-6">
      <div className="mb-5 flex items-start gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-50 dark:bg-brand-500/10 text-brand-600">
          <Bell className="h-4 w-4" />
        </div>
        <div>
          <h2 className="text-sm font-semibold text-ink">Notification Preferences</h2>
          <p className="mt-0.5 text-sm text-ink-muted">
            Choose which security events reach your inbox and this notification centre.
          </p>
        </div>
      </div>

      <div className="space-y-4">
        {/* Delivery address (from the auth account — never edited here) */}
        <div className="flex items-center justify-between gap-4 rounded-lg border border-line bg-surface px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <Mail className="h-4 w-4 shrink-0 text-ink-subtle" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm font-medium text-ink">Delivery address</p>
              <p className="mt-0.5 truncate text-xs text-ink-muted" data-testid="account-email">
                {loading
                  ? 'Checking…'
                  : email ?? 'No email on this account — alerts stay in the notification centre only.'}
              </p>
            </div>
          </div>
          {!loading && email && (
            emailVerified ? (
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                <Check className="h-3.5 w-3.5" aria-hidden="true" /> Verified
              </span>
            ) : (
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-amber-50 dark:bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                <X className="h-3.5 w-3.5" aria-hidden="true" /> Unverified
              </span>
            )
          )}
        </div>

        {/* Master toggle */}
        <SettingRow
          title="Email notifications"
          description="Master switch for every email alert below. In-app notifications always appear here regardless."
          control={
            <Toggle
              checked={prefs.email_enabled}
              onChange={(v) => update({ email_enabled: v })}
              label="Email notifications"
            />
          }
        />

        {/* Per-type toggles */}
        <SettingRow
          title="Critical finding alerts"
          description="New critical-severity findings from Website Security or the Secret Scanner."
          control={
            <Toggle
              checked={prefs.critical_alerts}
              onChange={(v) => update({ critical_alerts: v })}
              label="Critical finding alerts"
              disabled={emailOff}
            />
          }
        />
        <SettingRow
          title="High severity alerts"
          description="New high-severity website findings (off by default)."
          control={
            <Toggle
              checked={prefs.high_alerts}
              onChange={(v) => update({ high_alerts: v })}
              label="High severity alerts"
              disabled={emailOff}
            />
          }
        />
        <SettingRow
          title="Secret leak alerts"
          description="Newly detected exposed secrets — values are always masked in email."
          control={
            <Toggle
              checked={prefs.secret_alerts}
              onChange={(v) => update({ secret_alerts: v })}
              label="Secret leak alerts"
              disabled={emailOff}
            />
          }
        />
        <SettingRow
          title="Website scan completion"
          description="A confirmation when a Website Security scan finishes."
          control={
            <Toggle
              checked={prefs.website_scan_completion}
              onChange={(v) => update({ website_scan_completion: v })}
              label="Website scan completion"
              disabled={emailOff}
            />
          }
        />
        <SettingRow
          title="Posture change alerts"
          description="Meaningful security score movements (±10 points) after a scan."
          control={
            <Toggle
              checked={prefs.posture_alerts}
              onChange={(v) => update({ posture_alerts: v })}
              label="Posture change alerts"
              disabled={emailOff}
            />
          }
        />
        <SettingRow
          title="Scheduled scan failures"
          description="When an automatic scheduled scan fails or needs re-verification."
          control={
            <Toggle
              checked={prefs.scheduled_scan_failure}
              onChange={(v) => update({ scheduled_scan_failure: v })}
              label="Scheduled scan failures"
              disabled={emailOff}
            />
          }
        />
        <SettingRow
          title="Scheduled scan success"
          description="A completion summary after each successful scheduled scan (off by default)."
          control={
            <Toggle
              checked={prefs.scheduled_scan_success}
              onChange={(v) => update({ scheduled_scan_success: v })}
              label="Scheduled scan success"
              disabled={emailOff}
            />
          }
        />
        <SettingRow
          title="Weekly security summary"
          description="A weekly digest of scans, findings, resolutions and your current posture (off by default)."
          control={
            <Toggle
              checked={prefs.weekly_summary}
              onChange={(v) => update({ weekly_summary: v })}
              label="Weekly security summary"
              disabled={emailOff}
            />
          }
        />

        {/* Honest provider status (boolean from the engine — no secrets) */}
        <div className="rounded-lg border border-line bg-surface-2 px-4 py-3 text-xs text-ink-muted">
          {isDemo ? (
            <>Demo mode — connect Supabase to load and save notification preferences.</>
          ) : providerConfigured ? (
            <>Transactional email provider: configured. Emails are only sent to verified addresses.</>
          ) : (
            <>
              Transactional email provider: <span className="font-medium text-amber-700 dark:text-amber-300">not configured</span>{' '}
              — no emails are sent until the operator sets RESEND_API_KEY. Alerts still appear in
              the notification centre and are recorded as “provider not configured”.
            </>
          )}
        </div>

        <div className="pt-1">
          <Button onClick={() => void save()} disabled={saving || loading}>
            {saving ? 'Saving…' : 'Save preferences'}
          </Button>
        </div>
      </div>
    </section>
  )
}

function SettingRow({
  title,
  description,
  control,
}: {
  title: string
  description: string
  control: ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-line bg-surface px-4 py-3">
      <div>
        <p className="text-sm font-medium text-ink">{title}</p>
        <p className="mt-0.5 text-xs text-ink-muted">{description}</p>
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  )
}
