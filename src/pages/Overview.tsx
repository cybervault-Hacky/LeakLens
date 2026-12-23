import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FileText,
  Globe,
  LayoutDashboard,
  ListChecks,
  Loader2,
  Plus,
  ScanLine,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { OverviewStrip } from '../components/scheduled/OverviewStrip'
import { EmptyState } from '../components/ui/EmptyState'
import { SummaryCard } from '../components/ui/SummaryCard'
import { DayBarsChart, ScoreLineChart, SeverityBars } from '../components/charts'
import { formatDate, greeting } from '../lib/utils'
import {
  fetchSecurityOverview,
  SECURITY_SCORE_METHODOLOGY,
  type SecurityOverview,
} from '../lib/securityOverview'
import type { UnifiedSeverity } from '../lib/findings'

type LoadState =
  | { phase: 'loading' }
  | { phase: 'demo' }
  | { phase: 'error'; text: string }
  | { phase: 'ready'; data: SecurityOverview }

const QUICK_ACTIONS = [
  {
    to: '/scan/new',
    label: 'Start Secret Scan',
    description: 'Paste code or upload files to detect exposed credentials.',
    icon: ScanLine,
  },
  {
    to: '/website',
    label: 'Open Website Security',
    description: 'Run server-side scans on your verified domains.',
    icon: Globe,
  },
  {
    to: '/findings',
    label: 'View Findings Center',
    description: 'Manage every finding from both scanners in one place.',
    icon: ListChecks,
  },
  {
    to: '/reports',
    label: 'View Security Reports',
    description: 'Generate professional PDF reports from saved scans.',
    icon: FileText,
  },
]

/**
 * Security Overview — the upgraded main dashboard. Every number comes from
 * this user's actual Supabase rows (RLS-scoped) via fetchSecurityOverview;
 * demo mode and load failures are shown honestly instead of zero-filled
 * fake metrics.
 */
export function Overview() {
  const navigate = useNavigate()
  const [state, setState] = useState<LoadState>({ phase: 'loading' })

  const load = useCallback(async () => {
    setState({ phase: 'loading' })
    const res = await fetchSecurityOverview()
    if (res.isDemo) {
      setState({ phase: 'demo' })
      return
    }
    if (res.error || !res.data) {
      setState({
        phase: 'error',
        text:
          res.error === 'auth'
            ? 'Sign in to load your security overview.'
            : `Couldn’t load the overview: ${res.detail ?? 'unknown error'}`,
      })
      return
    }
    setState({ phase: 'ready', data: res.data })
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="space-y-6">
      <PageHeader
        title={greeting()}
        description="Your security posture across both LeakLens scanners, in real time."
        actions={
          <Button leftIcon={<Plus className="h-4 w-4" />} onClick={() => navigate('/scan/new')}>
            New Scan
          </Button>
        }
      />

      {/* Quick actions — navigation, always available. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {QUICK_ACTIONS.map((action) => (
          <Link
            key={action.to}
            to={action.to}
            className="group rounded-xl border border-line bg-surface p-4 shadow-card transition-colors hover:border-brand-200 dark:hover:border-brand-500/20 focus-ring"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-50 dark:bg-brand-500/10 text-brand-600">
              <action.icon className="h-[18px] w-[18px]" strokeWidth={2} />
            </span>
            <p className="mt-3 text-sm font-semibold text-ink">{action.label}</p>
            <p className="mt-1 text-xs leading-relaxed text-ink-muted">{action.description}</p>
            <span className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-brand-600">
              Open <ArrowRight className="h-3 w-3" />
            </span>
          </Link>
        ))}
      </div>

      {state.phase === 'loading' && (
        <Card className="flex flex-col items-center px-6 py-12 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-brand-600" />
          <p className="mt-3 text-sm text-ink-muted">Loading your security overview…</p>
        </Card>
      )}

      {state.phase === 'demo' && (
        <EmptyState
          icon={<LayoutDashboard className="h-5 w-5" />}
          title="Overview unavailable in demo mode"
          description="Connect Supabase to see real statistics, your security score, trends, and recent activity — never sample numbers."
        />
      )}

      {state.phase === 'error' && (
        <Card className="p-5 sm:p-6">
          <div className="flex items-start gap-2.5 rounded-lg border border-rose-200 dark:border-rose-500/20 bg-rose-50 dark:bg-rose-500/10 px-3.5 py-3 text-sm text-rose-800 dark:text-rose-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{state.text}</p>
          </div>
          <div className="mt-4">
            <Button variant="secondary" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        </Card>
      )}

      {state.phase === 'ready' && <OverviewBody data={state.data} />}
    </div>
  )
}

function OverviewBody({ data }: { data: SecurityOverview }) {
  const navigate = useNavigate()
  const { stats, score, trends, activity } = data

  const scoreColor =
    score.value === null ? '#9aa1ab' : score.value >= 80 ? '#10b981' : score.value >= 60 ? '#f59e0b' : '#f43f5e'

  return (
    <>
      {/* A. Overall security summary — real rows only. */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <SummaryCard
          icon={<ShieldCheck className="h-4 w-4" />}
          label="Verified websites"
          value={stats.verifiedSites}
        />
        <SummaryCard
          icon={<ScanLine className="h-4 w-4" />}
          label="Secret scans"
          value={stats.secretScans}
        />
        <SummaryCard
          icon={<Globe className="h-4 w-4" />}
          label="Website scans"
          value={stats.websiteScans}
        />
        <SummaryCard
          icon={<ListChecks className="h-4 w-4" />}
          label="Open findings"
          value={stats.openFindings}
        />
        <SummaryCard
          icon={<ShieldAlert className="h-4 w-4" />}
          label="Critical findings"
          value={stats.criticalFindings}
        />
        <SummaryCard
          icon={<CheckCircle2 className="h-4 w-4" />}
          label="Resolved findings"
          value={stats.resolvedFindings}
        />
      </div>

      {/* B. Security posture score */}
      <Card className="p-5 sm:p-6">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-center">
          <div className="flex items-center gap-5">
            <div className="relative h-32 w-32 shrink-0" role="img"
              aria-label={
                score.value === null
                  ? 'Security score unavailable'
                  : `Security score ${score.value} out of 100`
              }
            >
              <svg viewBox="0 0 120 120" className="h-32 w-32 -rotate-90">
                <circle cx="60" cy="60" r="52" fill="none" stroke="#eceef1" strokeWidth="10" />
                {score.value !== null && (
                  <circle
                    cx="60"
                    cy="60"
                    r="52"
                    fill="none"
                    stroke={scoreColor}
                    strokeWidth="10"
                    strokeLinecap="round"
                    strokeDasharray={2 * Math.PI * 52}
                    strokeDashoffset={2 * Math.PI * 52 * (1 - score.value / 100)}
                  />
                )}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-3xl font-semibold tabular-nums text-ink">
                  {score.value === null ? '—' : score.value}
                </span>
                <span className="text-[11px] text-ink-subtle">
                  {score.value === null ? 'unavailable' : 'of 100'}
                </span>
              </div>
            </div>
            <div>
              <h2 className="text-sm font-semibold text-ink">Security posture score</h2>
              <p className="mt-1 max-w-xs text-xs leading-relaxed text-ink-muted">
                {score.value === null
                  ? 'No scans yet — a score is unavailable until real scan data exists. This is deliberately different from a score of 0.'
                  : 'Recalculated from your saved findings on every load — resolving a finding changes it.'}
              </p>
            </div>
          </div>

          <div className="min-w-0 flex-1 lg:border-l lg:border-line lg:pl-6">
            <div className="grid gap-2 sm:grid-cols-2">
              <ComponentRow
                label="Website checks"
                value={score.websiteComponent}
                hint="latest scan per site"
              />
              <ComponentRow
                label="Secret exposure"
                value={score.secretComponent}
                hint="open findings deducted"
              />
            </div>
            <p className="mt-2 text-xs text-ink-subtle">
              {score.included.length === 0
                ? 'No components have data yet.'
                : `Included: ${score.included
                    .map((c) => (c === 'website' ? 'website checks' : 'secret exposure'))
                    .join(' + ')}${
                    score.uncoveredSites > 0
                      ? ` · ${score.uncoveredSites} site${score.uncoveredSites === 1 ? '' : 's'} not yet covered by a scored scan`
                      : ''
                  }`}
            </p>
            <details className="mt-3 rounded-lg bg-surface-2 px-3 py-2 focus-ring">
              <summary className="cursor-pointer text-xs font-medium text-ink-muted">
                How the score is calculated
              </summary>
              <p className="mt-2 text-xs leading-relaxed text-ink-muted">
                {SECURITY_SCORE_METHODOLOGY}
              </p>
            </details>
          </div>
        </div>
      </Card>

      {/* C. Security trends */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-ink">Security score over time</h3>
            <span className="text-xs text-ink-subtle">persisted posture scores</span>
          </div>
          {trends.score.length === 0 ? (
            <p className="mt-4 text-sm text-ink-muted">
              No scored scans yet — run a server-side website scan to start the trend.
            </p>
          ) : (
            <ScoreLineChart points={trends.score} />
          )}
        </Card>

        <Card className="p-5">
          <h3 className="text-sm font-semibold text-ink">Severity distribution</h3>
          <p className="text-xs text-ink-subtle">open findings across both scanners</p>
          {trends.severity.critical +
            trends.severity.high +
            trends.severity.medium +
            trends.severity.low +
            trends.severity.informational ===
          0 ? (
            <p className="mt-4 text-sm text-ink-muted">No findings yet — run a scan.</p>
          ) : (
            <SeverityBars counts={trends.severity} />
          )}
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card className="p-5">
          <h3 className="text-sm font-semibold text-ink">Findings discovered</h3>
          <p className="text-xs text-ink-subtle">first time each finding was recorded, last 14 days</p>
          {trends.discovered.reduce((s, d) => s + d.count, 0) === 0 ? (
            <p className="mt-4 text-sm text-ink-muted">
              Nothing discovered in the last 14 days — run scans to start tracking.
            </p>
          ) : (
            <DayBarsChart points={trends.discovered} label="Findings discovered per day" />
          )}
        </Card>
        <Card className="p-5">
          <h3 className="text-sm font-semibold text-ink">Findings resolved</h3>
          <p className="text-xs text-ink-subtle">explicit resolutions in Findings Center, last 14 days</p>
          {trends.resolved.reduce((s, d) => s + d.count, 0) === 0 ? (
            <p className="mt-4 text-sm text-ink-muted">
              No resolutions recorded yet — mark findings as resolved in the Findings Center.
            </p>
          ) : (
            <DayBarsChart
              points={trends.resolved}
              color="#10b981"
              label="Findings resolved per day"
            />
          )}
        </Card>
      </div>

      {/* D. Recent activity */}
      <div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-ink">Recent activity</h2>
          <button
            onClick={() => navigate('/findings')}
            className="inline-flex items-center gap-1 rounded text-sm font-medium text-brand-600 transition-colors hover:text-brand-700 dark:hover:text-brand-300 focus-ring"
          >
            Findings Center <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <ActivityCard
            title="Latest secret scans"
            empty="No secret scans yet."
            items={activity.secretScans.map((s) => ({
              id: s.id,
              primary: s.label,
              secondary: `${formatDate(s.createdAt)} · ${s.detail}`,
              onClick: () => navigate('/history', { state: { openScanId: s.id } }),
            }))}
          />
          <ActivityCard
            title="Latest website scans"
            empty="No website scans yet."
            items={activity.websiteScans.map((s) => ({
              id: s.id,
              primary: s.label,
              secondary: `${formatDate(s.createdAt)} · ${s.detail}${
                s.score !== null ? ` · score ${s.score}` : ''
              }`,
              onClick: () => navigate('/website', { state: { openScanId: s.id } }),
            }))}
          />
          <ActivityCard
            title="Newly discovered"
            empty="No findings discovered yet."
            items={activity.newFindings.map((f) => ({
              id: `${f.source}-${f.key}`,
              primary: f.title,
              secondary: `${f.resource} · ${formatDate(f.discoveredAt)}`,
              onClick: () =>
                navigate('/findings', { state: { findingKey: f.key, source: f.source } }),
            }))}
          />
          <ActivityCard
            title="Recently resolved"
            empty="Nothing resolved yet."
            items={activity.resolvedFindings.map((f) => ({
              id: `${f.source}-${f.key}`,
              primary: f.title,
              secondary: `${f.resource} · resolved`,
              onClick: () =>
                navigate('/findings', { state: { findingKey: f.key, source: f.source } }),
            }))}
          />
        </div>
      </div>

      {/* Scheduled Scans — compact strip appended after existing sections. */}
      <OverviewStrip />
    </>
  )
}

function ComponentRow({ label, value, hint }: { label: string; value: number | null; hint: string }) {
  return (
    <div className="rounded-lg border border-line bg-surface px-3.5 py-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-ink-muted">{label}</span>
        <span className="text-lg font-semibold tabular-nums text-ink">
          {value === null ? '—' : value}
        </span>
      </div>
      <p className="mt-0.5 text-[11px] text-ink-subtle">
        {value === null ? `no data · ${hint}` : `${hint} · out of 100`}
      </p>
    </div>
  )
}

function ActivityCard({
  title,
  items,
  empty,
}: {
  title: string
  items: Array<{ id: string; primary: string; secondary: string; onClick: () => void }>
  empty: string
}) {
  return (
    <Card className="p-4">
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      {items.length === 0 ? (
        <p className="mt-3 text-xs text-ink-muted">{empty}</p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {items.map((item) => (
            <li key={item.id}>
              <button
                onClick={item.onClick}
                className="w-full rounded px-1 py-2 text-left transition-colors hover:bg-surface-2 focus-ring"
              >
                <span className="block truncate text-sm font-medium text-ink">{item.primary}</span>
                <span className="mt-0.5 block truncate text-xs text-ink-subtle">
                  {item.secondary}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
