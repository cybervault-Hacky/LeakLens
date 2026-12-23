import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Activity, AlertTriangle, Bell, CalendarClock, Globe, RefreshCw, ShieldCheck } from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { SummaryCard } from '../components/ui/SummaryCard'
import { useToast } from '../components/ui/Toast'
import { loadGuardianData, type GuardianData } from '../lib/guardianData'
import { severityRank, type GuardianSeverity } from '../lib/guardian'
import { cn } from '../lib/utils'

const SEVERITY_STYLES: Record<GuardianSeverity, string> = {
  critical: 'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/20',
  high: 'bg-orange-50 text-orange-700 ring-orange-600/20 dark:bg-orange-500/10 dark:text-orange-300 dark:ring-orange-400/20',
  medium: 'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20',
  low: 'bg-sky-50 text-sky-700 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-400/20',
  info: 'bg-surface-2 text-ink-muted ring-line',
}

function SeverityBadge({ severity }: { severity: GuardianSeverity }) {
  return (
    <span className={cn('inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ring-1 ring-inset', SEVERITY_STYLES[severity])}>
      {severity === 'info' ? 'Informational' : severity}
    </span>
  )
}

export function Guardian() {
  const toast = useToast()
  const [data, setData] = useState<GuardianData | null>(null)
  const [loading, setLoading] = useState(true)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    void loadGuardianData().then((result) => {
      if (!active) return
      setData(result)
      setLoading(false)
    })
    return () => {
      active = false
    }
  }, [reloadKey])

  if (loading || !data) {
    return (
      <div className="space-y-6">
        <PageHeader title="Guardian AI" description="Loading your monitoring data…" />
        <Card className="p-6 text-sm text-ink-muted">Checking your account’s alerts, scheduled scans and domain posture…</Card>
      </div>
    )
  }

  if (data.isDemo) {
    return (
      <div className="space-y-6">
        <PageHeader title="Guardian AI" description="Central security monitoring for your account and your verified domains." />
        <Card className="p-6 text-sm text-ink-muted">
          Demo mode — connect Supabase and sign in to see real Guardian data. Guardian reports only
          telemetry that actually exists for your account; it never invents incidents.
        </Card>
      </div>
    )
  }

  if (data.error === 'auth') {
    return (
      <div className="space-y-6">
        <PageHeader title="Guardian AI" description="Sign in to see monitoring data for your account." />
        <Card className="p-6 text-sm text-ink-muted">
          <p>Guardian reads only your own rows. Sign in to view alerts, timelines and domain posture.</p>
          <Button variant="secondary" className="mt-4" onClick={() => setReloadKey((k) => k + 1)}>
            <RefreshCw className="h-4 w-4" /> Try again
          </Button>
        </Card>
      </div>
    )
  }

  const criticalCount = data.alerts.filter((a) => severityRank(a.severity) >= 3).length
  const openFindings = data.domainPosture?.openFindings ?? 0

  return (
    <div className="space-y-6">
      <PageHeader
        title="Guardian AI"
        description="Detects and recommends — never acts on its own. Account changes, deletions and policy changes always require human approval."
        actions={
          <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
            <RefreshCw className="h-4 w-4" /> Refresh
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <SummaryCard icon={<AlertTriangle className="h-4 w-4" />} label="Active alerts" value={data.alerts.length} hint={`${criticalCount} high/critical`} />
        <SummaryCard icon={<CalendarClock className="h-4 w-4" />} label="Timeline events" value={data.timeline.length} />
        <SummaryCard icon={<Globe className="h-4 w-4" />} label="Verified domains" value={data.domainPosture?.verifiedSites ?? 0} />
        <SummaryCard icon={<ShieldCheck className="h-4 w-4" />} label="Open domain findings" value={openFindings} />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <section className="lg:col-span-2 space-y-6">
          <Card className="p-5 sm:p-6">
            <h2 className="text-sm font-semibold text-ink">Active alerts</h2>
            {data.alerts.length === 0 ? (
              <p className="mt-3 text-sm text-ink-muted">No alerts. Guardian found no failed scheduled scans, unread critical notifications, or failed scans in your recent data.</p>
            ) : (
              <ul className="mt-4 space-y-3">
                {data.alerts.map((alert) => (
                  <li key={alert.id} className="rounded-lg border border-line bg-surface-2 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <SeverityBadge severity={alert.severity} />
                      <span className="text-xs capitalize text-ink-subtle">{alert.source.replace('_', ' ')}</span>
                      <span className="ml-auto text-xs text-ink-subtle">{new Date(alert.createdAt).toLocaleString()}</span>
                    </div>
                    <p className="mt-2 text-sm font-medium text-ink">{alert.title}</p>
                    <p className="mt-1 text-sm text-ink-muted">{alert.detail}</p>
                    <p className="mt-2 text-xs text-ink-muted"><span className="font-medium text-ink">Recommendation:</span> {alert.recommendation}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-5 sm:p-6">
            <h2 className="text-sm font-semibold text-ink">Incident timeline</h2>
            {data.timeline.length === 0 ? (
              <p className="mt-3 text-sm text-ink-muted">No recorded events yet.</p>
            ) : (
              <ul className="mt-4 space-y-3">
                {data.timeline.map((entry, i) => (
                  <li key={`${entry.at}-${i}`} className="flex items-start gap-3">
                    <span className={cn('mt-1 h-2 w-2 shrink-0 rounded-full', entry.severity === 'critical' ? 'bg-rose-500' : entry.severity === 'high' ? 'bg-orange-500' : entry.severity === 'medium' ? 'bg-amber-500' : 'bg-surface-3 ring-1 ring-line-strong')} />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink">{entry.label}</p>
                      <p className="text-xs text-ink-subtle">{new Date(entry.at).toLocaleString()}{entry.detail ? ` · ${entry.detail}` : ''}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>

        <div className="space-y-6">
          <Card className="p-5 sm:p-6">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><Activity className="h-4 w-4" /> Monitoring status</h2>
            <ul className="mt-4 space-y-3">
              {data.monitoring.checks.map((check) => (
                <li key={check.label} className="rounded-lg border border-line bg-surface-2 p-3">
                  <div className="flex items-center gap-2">
                    <span className={cn('h-2 w-2 rounded-full', check.status === 'ok' ? 'bg-emerald-500' : check.status === 'attention' ? 'bg-amber-500' : 'bg-surface-3 ring-1 ring-line-strong')} />
                    <p className="text-sm font-medium text-ink">{check.label}</p>
                  </div>
                  <p className="mt-1 text-xs text-ink-muted">{check.detail}</p>
                </li>
              ))}
            </ul>
          </Card>

          <Card className="p-5 sm:p-6">
            <h2 className="text-sm font-semibold text-ink">Customer Domain Guardian</h2>
            <p className="mt-2 text-sm text-ink-muted">
              Only domains you have verified ownership of are monitored. Posture comes from the existing
              Website Security scans and schedules — no duplicate scanner.
            </p>
            <dl className="mt-4 space-y-2 text-sm">
              <div className="flex justify-between"><dt className="text-ink-muted">Verified domains</dt><dd className="font-medium text-ink">{data.domainPosture?.verifiedSites ?? 0}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-muted">Open findings</dt><dd className="font-medium text-ink">{openFindings}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-muted">Critical findings</dt><dd className="font-medium text-ink">{data.domainPosture?.criticalFindings ?? 0}</dd></div>
            </dl>
            <div className="mt-4 flex gap-2">
              <Link to="/website" className="rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 focus-ring">Open Website Security</Link>
              <Link to="/scheduled-scans" className="rounded-lg border border-line bg-surface px-3 py-2 text-sm font-medium text-ink hover:bg-surface-2 focus-ring">Scheduled Scans</Link>
            </div>
          </Card>

          <Card className="p-5 sm:p-6">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><Bell className="h-4 w-4" /> Human approval</h2>
            <p className="mt-2 text-sm text-ink-muted">
              Guardian never suspends accounts, deletes data, shuts down services, disables scans, or
              changes policies. Every recommendation above is for a person to review and decide.
            </p>
          </Card>
        </div>
      </div>
      {data.error === 'load' && (
        <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300">
          Some monitoring data could not be loaded. Showing what was available — refresh to retry.
          <Button variant="secondary" size="sm" className="ml-3" onClick={() => toast('Guardian refresh requested', 'success')}>Dismiss</Button>
        </p>
      )}
    </div>
  )
}
