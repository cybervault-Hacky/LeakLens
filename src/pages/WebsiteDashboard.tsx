import { useCallback, useEffect, useState } from 'react'
import {
  AlertTriangle,
  Globe,
  History as HistoryIcon,
  LayoutDashboard,
  Loader2,
  ScanLine,
  ShieldAlert,
} from 'lucide-react'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { DataTable, type Column } from '../components/ui/DataTable'
import { EmptyState } from '../components/ui/EmptyState'
import { SeverityBadge } from '../components/ui/SeverityBadge'
import { SummaryCard } from '../components/ui/SummaryCard'
import { formatDate } from '../lib/utils'
import {
  fetchWebsiteDashboard,
  type DashboardScanRow,
  type WebsiteDashboard as DashboardData,
} from '../lib/websitePersistence'

type LoadState =
  | { phase: 'loading' }
  | { phase: 'demo' }
  | { phase: 'error'; text: string }
  | { phase: 'ready'; data: DashboardData }

/**
 * Website Security dashboard — every figure comes from this user's actual
 * Supabase rows (RLS-scoped). Demo mode and load failures are shown
 * honestly instead of zero-filled fake numbers.
 */
export function WebsiteDashboard({ onOpenScan }: { onOpenScan: (scan: DashboardScanRow) => void }) {
  const [state, setState] = useState<LoadState>({ phase: 'loading' })

  const load = useCallback(async () => {
    setState({ phase: 'loading' })
    const res = await fetchWebsiteDashboard()
    if (res.isDemo) {
      setState({ phase: 'demo' })
      return
    }
    if (res.error || !res.data) {
      setState({
        phase: 'error',
        text:
          res.error === 'auth'
            ? 'Sign in to load your dashboard.'
            : `Couldn’t load the dashboard: ${res.detail ?? 'unknown error'}`,
      })
      return
    }
    setState({ phase: 'ready', data: res.data })
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (state.phase === 'loading') {
    return (
      <Card className="flex flex-col items-center px-6 py-12 text-center">
        <Loader2 className="h-7 w-7 animate-spin text-brand-600" />
        <p className="mt-3 text-sm text-ink-muted">Loading dashboard…</p>
      </Card>
    )
  }

  if (state.phase === 'demo') {
    return (
      <EmptyState
        icon={<LayoutDashboard className="h-5 w-5" />}
        title="Dashboard unavailable in demo mode"
        description="Connect Supabase to load verified sites, scan history, and findings analytics."
      />
    )
  }

  if (state.phase === 'error') {
    return (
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
    )
  }

  const data = state.data

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <SummaryCard
          icon={<Globe className="h-4 w-4" />}
          label="Verified sites"
          value={data.verifiedSites}
        />
        <SummaryCard
          icon={<ScanLine className="h-4 w-4" />}
          label="Total scans"
          value={data.totalScans}
        />
        <SummaryCard
          icon={<AlertTriangle className="h-4 w-4" />}
          label="Open findings"
          value={data.openFindings}
          hint="latest scan per site"
        />
        <SummaryCard
          icon={<ShieldAlert className="h-4 w-4" />}
          label="Critical findings"
          value={data.criticalFindings}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Score trend */}
        <Card className="p-5 lg:col-span-2">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-ink">Score trend</h3>
            <span className="text-xs text-ink-subtle">last {data.scoreTrend.length} scored scans</span>
          </div>
          {data.scoreTrend.length === 0 ? (
            <p className="mt-3 text-sm text-ink-muted">
              No scored scans yet — run a server-side scan to start the trend.
            </p>
          ) : (
            <div className="mt-4 flex h-36 items-end gap-2">
              {data.scoreTrend.map((point, i) => (
                <div key={`${point.at}-${i}`} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
                  <span className="text-[11px] font-medium tabular-nums text-ink">{point.score}</span>
                  <div
                    className={
                      'w-full rounded-t ' +
                      (point.score >= 80
                        ? 'bg-emerald-400'
                        : point.score >= 60
                          ? 'bg-amber-400'
                          : 'bg-rose-400')
                    }
                    style={{ height: `${Math.max(6, point.score)}%` }}
                    title={`${formatDate(point.at)} — ${point.score}/100`}
                  />
                  <span className="w-full truncate text-center text-[10px] text-ink-subtle">
                    {new Date(point.at).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* Scan comparison */}
        <Card className="p-5">
          <h3 className="text-sm font-semibold text-ink">Scan comparison</h3>
          {data.comparison ? (
            <div className="mt-3 space-y-2">
              <p className="truncate font-mono text-[13px] text-ink-muted">{data.comparison.domain}</p>
              <div className="flex items-end gap-3">
                <div>
                  <p className="text-2xl font-semibold tabular-nums text-ink">
                    {data.comparison.previous.score}
                  </p>
                  <p className="text-[11px] text-ink-subtle">{formatDate(data.comparison.previous.at)}</p>
                </div>
                <span className="pb-3 text-ink-subtle">→</span>
                <div>
                  <p
                    className={
                      'text-2xl font-semibold tabular-nums ' +
                      (data.comparison.latest.score >= data.comparison.previous.score
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400')
                    }
                  >
                    {data.comparison.latest.score}
                  </p>
                  <p className="text-[11px] text-ink-subtle">{formatDate(data.comparison.latest.at)}</p>
                </div>
                <span
                  className={
                    'pb-3 text-sm font-medium ' +
                    (data.comparison.latest.score >= data.comparison.previous.score
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400')
                  }
                >
                  {data.comparison.latest.score - data.comparison.previous.score >= 0 ? '+' : ''}
                  {data.comparison.latest.score - data.comparison.previous.score}
                </span>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-sm text-ink-muted">
              Scan the same site twice with a posture score to compare results here.
            </p>
          )}
        </Card>
      </div>

      {/* Recent scans */}
      <div>
        <h3 className="mb-2 text-sm font-semibold text-ink">Recent scans</h3>
        <DataTable
          columns={recentColumns(onOpenScan)}
          rows={data.recentScans}
          emptyState={
            <EmptyState
              icon={<HistoryIcon className="h-5 w-5" />}
              title="No website scans yet"
              description="Run your first scan to populate the dashboard."
            />
          }
        />
      </div>

      {/* Previously identified issues */}
      <div>
        <h3 className="mb-2 text-sm font-semibold text-ink">Previously identified issues</h3>
        {data.pastIssues.length === 0 ? (
          <Card className="p-5">
            <p className="text-sm text-ink-muted">
              No earlier issues recorded — problems found in past scans will appear here.
            </p>
          </Card>
        ) : (
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card">
            {data.pastIssues.map((issue) => (
              <li key={issue.checkId} className="flex flex-wrap items-center gap-2.5 px-5 py-3.5">
                {issue.severity && <SeverityBadge severity={issue.severity as 'critical' | 'high' | 'medium' | 'low'} />}
                <span className="text-sm font-medium text-ink">{issue.title}</span>
                {issue.stillOpen && (
                  <span className="rounded-full bg-rose-50 dark:bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:text-rose-300 ring-1 ring-inset ring-rose-600/20 dark:ring-rose-400/20">
                    Still open
                  </span>
                )}
                <span className="ml-auto text-xs text-ink-subtle">
                  {issue.occurrences} scan{issue.occurrences === 1 ? '' : 's'} ·{' '}
                  {issue.domains} site{issue.domains === 1 ? '' : 's'} · last {formatDate(issue.lastSeen)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function recentColumns(onOpenScan: (scan: DashboardScanRow) => void): Column<DashboardScanRow>[] {
  return [
    {
      key: 'domain',
      header: 'Site',
      render: (row) => <span className="font-medium">{row.domain}</span>,
    },
    {
      key: 'date',
      header: 'Date',
      render: (row) => <span className="text-ink-muted">{formatDate(row.createdAt)}</span>,
    },
    {
      key: 'score',
      header: 'Score',
      align: 'right',
      render: (row) =>
        row.score === null ? (
          <span className="text-ink-subtle">—</span>
        ) : (
          <span className="font-medium tabular-nums">{row.score}</span>
        ),
    },
    {
      key: 'counts',
      header: 'P / W / F',
      align: 'right',
      render: (row) => (
        <span className="tabular-nums text-ink-muted">
          {row.passed} / {row.warnings} / {row.failed}
        </span>
      ),
    },
    {
      key: 'mode',
      header: 'Mode',
      render: (row) => (
        <span className="text-xs text-ink-subtle">{row.mode === 'server' ? 'Server' : 'Browser'}</span>
      ),
    },
    {
      key: 'action',
      header: '',
      align: 'right',
      render: (row) => (
        <Button variant="ghost" size="sm" onClick={() => onOpenScan(row)}>
          View
        </Button>
      ),
    },
  ]
}
