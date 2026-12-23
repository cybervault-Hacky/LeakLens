import { Download } from 'lucide-react'
import { cn } from '../../lib/utils'
import { Button } from '../ui/Button'
import { SeverityBadge } from '../ui/SeverityBadge'
import {
  CATEGORY_LABELS,
  SCORE_METHODOLOGY,
  type ReportFinding,
  type ReportView,
} from '../../lib/websiteReport'
import type { Category } from '../../../supabase/functions/website-scanner/index'

const CATEGORY_ORDER: Category[] = ['ssl', 'headers', 'dns', 'cookies', 'exposure', 'webapp']

const statusPill: Record<ReportFinding['status'], string> = {
  pass: 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 ring-emerald-600/20 dark:ring-emerald-400/20',
  warn: 'bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 ring-amber-600/20 dark:ring-amber-400/20',
  fail: 'bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 ring-rose-600/20 dark:ring-rose-400/20',
  info: 'bg-surface-2 text-ink-muted ring-black/5',
  not_tested: 'bg-slate-50 dark:bg-slate-500/10 text-slate-600 ring-slate-500/20',
}

const statusLabel: Record<ReportFinding['status'], string> = {
  pass: 'Pass',
  warn: 'Warning',
  fail: 'Fail',
  info: 'Info',
  not_tested: 'Not tested',
}

const statusDot: Record<ReportFinding['status'], string> = {
  pass: 'bg-emerald-500',
  warn: 'bg-amber-500',
  fail: 'bg-rose-500',
  info: 'bg-ink-subtle',
  not_tested: 'bg-slate-400',
}

const kindBadge: Record<ReportFinding['kind'], string> = {
  confirmed: 'bg-ink text-white',
  potential: 'bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 ring-1 ring-inset ring-amber-600/20 dark:ring-amber-400/20',
  informational: 'bg-surface-2 text-ink-muted ring-1 ring-inset ring-black/5',
}

const kindLabel: Record<ReportFinding['kind'], string> = {
  confirmed: 'Confirmed',
  potential: 'Potential',
  informational: 'Info',
}

function StatusPill({ status }: { status: ReportFinding['status'] }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset',
        statusPill[status],
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', statusDot[status])} />
      {statusLabel[status]}
    </span>
  )
}

function KindBadge({ kind }: { kind: ReportFinding['kind'] }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium',
        kindBadge[kind],
      )}
    >
      {kindLabel[kind]}
    </span>
  )
}

function SummaryTile({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
      <p className={cn('text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl', tone)}>
        {value.toLocaleString()}
      </p>
      <p className="mt-1 text-sm text-ink-muted">{label}</p>
    </div>
  )
}

function PostureRing({ score }: { score: number }) {
  const r = 44
  const circumference = 2 * Math.PI * r
  const dash = (Math.min(100, Math.max(0, score)) / 100) * circumference
  const tone = score >= 80 ? 'stroke-emerald-500' : score >= 60 ? 'stroke-amber-500' : 'stroke-rose-500'
  return (
    <div className="relative h-28 w-28 shrink-0">
      <svg viewBox="0 0 100 100" className="h-28 w-28 -rotate-90">
        <circle cx="50" cy="50" r={r} fill="none" strokeWidth="10" className="stroke-black/[0.06]" />
        <circle
          cx="50"
          cy="50"
          r={r}
          fill="none"
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={`${dash} ${circumference - dash}`}
          className={cn('transition-all duration-500', tone)}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-3xl font-semibold tracking-tight tabular-nums text-ink">{score}</span>
        <span className="text-[11px] text-ink-muted">/ 100</span>
      </div>
    </div>
  )
}

function CategoryBar({ label, score }: { label: string; score: number | null }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-32 shrink-0 truncate text-sm text-ink-muted">{label}</span>
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-3">
        <div
          className={cn(
            'h-full rounded-full',
            score === null
              ? 'bg-transparent'
              : score >= 80
                ? 'bg-emerald-500'
                : score >= 60
                  ? 'bg-amber-500'
                  : 'bg-rose-500',
          )}
          style={{ width: `${score ?? 0}%` }}
        />
      </div>
      <span className="w-14 shrink-0 text-right text-sm font-medium tabular-nums text-ink">
        {score === null ? '—' : score}
      </span>
    </div>
  )
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`
  return `${(ms / 1000).toFixed(1)} s`
}

/**
 * Security report — one component for both scan modes (normalised
 * `ReportView`). Shows posture + category scores (server scans), every
 * finding with evidence/why/remediation/doc link, explicit not-tested
 * disclosure, and a print/PDF export.
 */
export function WebsiteReport({ view }: { view: ReportView }) {
  const grouped = CATEGORY_ORDER.map((category) => ({
    category,
    findings: view.findings.filter((f) => f.category === category),
  })).filter((g) => g.findings.length > 0)

  const scoreFor = (category: Category) =>
    view.posture?.categories.find((c) => c.category === category)?.score ?? null

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold tracking-tight text-ink">Security report</h2>
            <span
              className={cn(
                'rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset',
                view.mode === 'server'
                  ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 ring-emerald-600/20 dark:ring-emerald-400/20'
                  : 'bg-sky-50 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 ring-sky-600/20 dark:ring-sky-400/20',
              )}
            >
              {view.mode === 'server' ? 'Server-side scan' : 'Browser-limited scan'}
            </span>
            <span className="rounded-full bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-muted">
              {view.summary.total} checks
            </span>
          </div>
          <p className="mt-1 truncate font-mono text-[13px] text-ink-muted">{view.url}</p>
          <p className="mt-1 text-xs text-ink-subtle">
            {view.scannedAt && <>Scanned {new Date(view.scannedAt).toLocaleString()}</>}
            {view.durationMs !== null && view.scannedAt && <> · </>}
            {view.durationMs !== null && <>took {formatDuration(view.durationMs)}</>}
          </p>
        </div>
        <Button
          variant="secondary"
          leftIcon={<Download className="h-4 w-4" />}
          onClick={() => window.print()}
          className="no-print"
        >
          Export PDF
        </Button>
      </div>

      {/* Posture (server scans only — honest about browser mode) */}
      {view.posture ? (
        <div className="rounded-xl border border-line bg-surface p-5 shadow-card">
          <div className="flex flex-col gap-6 sm:flex-row sm:items-center">
            <div className="flex flex-col items-center gap-2">
              <PostureRing score={view.posture.total} />
              <p className="text-sm font-medium text-ink">Posture score</p>
            </div>
            <div className="min-w-0 flex-1 space-y-2.5">
              {view.posture.categories.map((c) => (
                <CategoryBar key={c.category} label={c.label} score={c.score} />
              ))}
            </div>
          </div>
          <details className="mt-4 border-t border-line pt-3">
            <summary className="cursor-pointer select-none text-sm font-medium text-ink-muted">
              How the score is calculated
            </summary>
            <p className="mt-2 text-sm leading-6 text-ink-muted">{SCORE_METHODOLOGY}</p>
          </details>
        </div>
      ) : (
        <div className="rounded-xl border border-line bg-surface p-5 shadow-card">
          <p className="text-sm font-medium text-ink">Posture score unavailable</p>
          <p className="mt-1 text-sm leading-6 text-ink-muted">
            A 0–100 score needs the full server-side check set. This browser-limited scan only
            measured transport and DNS, so no score is shown rather than a misleading one.
          </p>
        </div>
      )}

      {/* Summary counts */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryTile label="Passed" value={view.summary.passed} tone="text-emerald-600 dark:text-emerald-400" />
        <SummaryTile label="Warnings" value={view.summary.warnings} tone="text-amber-600 dark:text-amber-400" />
        <SummaryTile label="Failed" value={view.summary.failed} tone="text-rose-600 dark:text-rose-400" />
        <SummaryTile label="Info" value={view.summary.info} tone="text-ink-muted" />
      </div>

      {/* Not-tested disclosure */}
      {view.notTested.length > 0 && (
        <details className="rounded-xl border border-line bg-surface px-5 py-4 shadow-card">
          <summary className="cursor-pointer select-none text-sm font-medium text-ink">
            Not tested ({view.notTested.length})
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6 text-ink-muted">
            {view.notTested.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </details>
      )}

      {/* Findings, grouped by category */}
      <div className="space-y-4">
        {grouped.map((group) => (
          <div key={group.category} className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
            <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
              <p className="text-sm font-semibold text-ink">{CATEGORY_LABELS[group.category]}</p>
              {view.posture && (
                <span className="text-xs font-medium text-ink-muted">
                  {scoreFor(group.category) === null
                    ? 'no applicable checks'
                    : `category score ${scoreFor(group.category)}`}
                </span>
              )}
            </div>
            <ul className="divide-y divide-line">
              {group.findings.map((f) => (
                <FindingRow key={`${group.category}-${f.id}`} finding={f} />
              ))}
            </ul>
          </div>
        ))}
      </div>

      {view.mode === 'browser' && (
        <p className="text-xs leading-5 text-ink-subtle">
          Based on public DNS records and a browser network probe — potential issues, not
          guaranteed vulnerabilities. Run a server-side scan for the complete report.
        </p>
      )}
    </div>
  )
}

function FindingRow({ finding: f }: { finding: ReportFinding }) {
  return (
    <li className="px-5 py-4 sm:px-6">
      <div className="flex flex-wrap items-center gap-2.5">
        <StatusPill status={f.status} />
        {f.severity && <SeverityBadge severity={f.severity} />}
        {(f.kind === 'confirmed' || f.kind === 'potential') && <KindBadge kind={f.kind} />}
        <span className="text-sm font-medium text-ink">{f.title}</span>
      </div>
      <p className="mt-1.5 text-sm leading-6 text-ink-muted">{f.evidence}</p>
      <p className="mt-1 text-xs text-ink-subtle">Affected: {f.affected}</p>
      {f.why && (
        <p className="mt-1.5 text-sm leading-6 text-ink-muted">
          <span className="font-medium text-ink">Why it matters: </span>
          {f.why}
        </p>
      )}
      {f.remediation && (
        <p className="mt-1.5 text-sm leading-6 text-ink">
          <span className="font-medium">Fix: </span>
          {f.remediation}
        </p>
      )}
      {f.docUrl && (
        <a
          href={f.docUrl}
          target="_blank"
          rel="noreferrer"
          className="focus-ring mt-2 inline-block text-sm font-medium text-brand-600 hover:text-brand-700 dark:hover:text-brand-300"
        >
          Documentation →
        </a>
      )}
    </li>
  )
}
