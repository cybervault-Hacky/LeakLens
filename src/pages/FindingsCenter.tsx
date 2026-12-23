import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  AlertTriangle,
  ExternalLink,
  Flag,
  Loader2,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { Badge } from '../components/ui/Badge'
import { Card } from '../components/ui/Card'
import { DataTable, type Column } from '../components/ui/DataTable'
import { EmptyState } from '../components/ui/EmptyState'
import { SeverityBadge } from '../components/ui/SeverityBadge'
import { useToast } from '../components/ui/Toast'
import { formatDate } from '../lib/utils'
import { ruleTextFor } from '../services/secretScanner'
import {
  fetchFindings,
  saveFindingState,
  type UnifiedFinding,
  type UnifiedSeverity,
} from '../lib/findings'

type SeverityFilter = 'all' | UnifiedSeverity
type StatusFilter = 'all' | 'open' | 'resolved'
type SourceFilter = 'all' | 'secret' | 'website'

const SEVERITY_FILTERS: Array<{ value: SeverityFilter; label: string }> = [
  { value: 'all', label: 'All severities' },
  { value: 'critical', label: 'Critical' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
  { value: 'informational', label: 'Informational' },
]

const STATUS_FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: 'All statuses' },
  { value: 'open', label: 'Open' },
  { value: 'resolved', label: 'Resolved' },
]

const SOURCE_FILTERS: Array<{ value: SourceFilter; label: string }> = [
  { value: 'all', label: 'All sources' },
  { value: 'secret', label: 'Secret Scanner' },
  { value: 'website', label: 'Website Security' },
]

/**
 * Standard risk language for the "Potential impact" section — derived only
 * from the severity the scanner assigned, never invented evidence.
 */
const IMPACT_TEXT: Record<UnifiedSeverity, string> = {
  critical:
    'Critical severity — direct exposure with potential for immediate compromise of the affected credential or resource. Treat as an emergency.',
  high: 'High severity — significant access or data exposure if abused; remediate promptly.',
  medium: 'Medium severity — a meaningful weakness that can help further attacks; schedule remediation.',
  low: 'Low severity — limited direct impact, but still worth fixing as part of routine hygiene.',
  informational:
    'Informational — context recorded by the scanner; no direct exposure on its own.',
}

type Phase = 'loading' | 'demo' | 'error' | 'ready'

function statusPill(status: 'open' | 'resolved') {
  return status === 'resolved' ? (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 ring-1 ring-inset ring-emerald-600/20 dark:ring-emerald-400/20">
      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
      Resolved
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 dark:bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300 ring-1 ring-inset ring-amber-600/20 dark:ring-amber-400/20">
      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
      Open
    </span>
  )
}

function severityCell(severity: UnifiedSeverity) {
  if (severity === 'informational') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-0.5 text-xs font-medium text-ink-muted ring-1 ring-inset ring-black/5">
        <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
        Informational
      </span>
    )
  }
  return <SeverityBadge severity={severity} />
}

/**
 * Findings Center — one issue-management view over BOTH scanners' saved
 * findings. Resolution is an explicit overlay (finding_states); original
 * scan rows and their evidence are never modified.
 */
export function FindingsCenter() {
  const toast = useToast()
  const navigate = useNavigate()
  const location = useLocation()

  const [phase, setPhase] = useState<Phase>('loading')
  const [findings, setFindings] = useState<UnifiedFinding[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)

  const [severity, setSeverity] = useState<SeverityFilter>('all')
  const [status, setStatus] = useState<StatusFilter>('all')
  const [source, setSource] = useState<SourceFilter>('all')
  const [query, setQuery] = useState('')

  const [selectedKey, setSelectedKey] = useState<{ source: string; key: string } | null>(null)
  const [noteDraft, setNoteDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const pendingOpen = useRef<{ source: string; key: string } | null>(null)

  // Deep link from the Overview's recent activity.
  useEffect(() => {
    const st = location.state as { findingKey?: string; source?: string } | null
    if (st?.findingKey && st.source) {
      pendingOpen.current = { source: st.source, key: st.findingKey }
    }
  }, [location.state])

  const load = useCallback(async () => {
    setPhase('loading')
    const res = await fetchFindings()
    if (res.isDemo) {
      setPhase('demo')
      return
    }
    if (res.error) {
      setLoadError(
        res.error === 'auth'
          ? 'Sign in to load your findings.'
          : `Couldn’t load findings: ${res.detail ?? 'unknown error'}`,
      )
      setPhase('error')
      return
    }
    setFindings(res.findings)
    setLoadError(null)
    setPhase('ready')
    const pending = pendingOpen.current
    if (pending) {
      pendingOpen.current = null
      if (res.findings.some((f) => f.source === pending.source && f.key === pending.key)) {
        setSelectedKey(pending)
      }
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return findings.filter((f) => {
      if (severity !== 'all' && f.severity !== severity) return false
      if (status !== 'all' && f.status !== status) return false
      if (source !== 'all' && f.source !== source) return false
      if (q !== '') {
        const haystack = `${f.title} ${f.resource} ${f.scanLabel}`.toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    })
  }, [findings, severity, status, source, query])

  const selected = selectedKey
    ? findings.find((f) => f.source === selectedKey.source && f.key === selectedKey.key) ?? null
    : null

  function updateFinding(updated: UnifiedFinding) {
    setFindings((prev) => prev.map((f) => (f.key === updated.key && f.source === updated.source ? updated : f)))
  }

  async function applyStatus(next: 'open' | 'resolved', action: 'resolved' | 'reopened') {
    if (!selected) return
    setSaving(true)
    const at = new Date().toISOString()
    const res = await saveFindingState({
      source: selected.source,
      key: selected.key,
      status: next,
      event: { at, action },
    })
    setSaving(false)
    if (!res.ok) {
      if (res.reason === 'demo') {
        toast('Demo mode — connect Supabase to manage findings.', 'info')
      } else if (res.reason === 'auth') {
        toast("Sign in to update findings.", 'info')
      } else {
        toast(`Couldn't update the finding: ${(res.detail ?? 'unknown error').slice(0, 160)}`, 'info')
      }
      return
    }
    updateFinding({
      ...selected,
      status: res.status,
      notes: res.notes,
      history: res.history,
      updatedAt: at,
    })
    toast(
      action === 'resolved' ? 'Finding marked as resolved' : 'Finding reopened',
      'success',
    )
  }

  async function saveNote() {
    if (!selected) return
    const note = noteDraft.trim()
    if (note === '') {
      toast('Enter a remediation note first.', 'info')
      return
    }
    setSaving(true)
    const at = new Date().toISOString()
    const res = await saveFindingState({
      source: selected.source,
      key: selected.key,
      status: selected.status,
      note,
      event: { at, action: 'note', note },
    })
    setSaving(false)
    if (!res.ok) {
      toast(
        res.reason === 'demo'
          ? 'Demo mode — connect Supabase to manage findings.'
          : `Couldn't save the note: ${(res.detail ?? 'unknown error').slice(0, 160)}`,
        'info',
      )
      return
    }
    updateFinding({ ...selected, notes: res.notes, history: res.history, updatedAt: at })
    setNoteDraft('')
    toast('Remediation note saved', 'success')
  }

  const columns: Column<UnifiedFinding>[] = [
    {
      key: 'title',
      header: 'Finding',
      render: (f) => (
        <button
          onClick={() => {
            setSelectedKey({ source: f.source, key: f.key })
            setNoteDraft('')
          }}
          className="text-left font-medium text-ink hover:text-brand-700 dark:hover:text-brand-300 focus-ring"
        >
          {f.title}
        </button>
      ),
    },
    {
      key: 'source',
      header: 'Source',
      render: (f) => (
        <Badge className={f.source === 'secret' ? 'bg-brand-50 dark:bg-brand-500/10 text-brand-700 dark:text-brand-300' : 'bg-sky-50 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300'}>
          {f.source === 'secret' ? 'Secret Scanner' : 'Website Security'}
        </Badge>
      ),
    },
    {
      key: 'resource',
      header: 'Affected resource',
      cellClassName: 'text-ink-muted',
      render: (f) => <span className="block max-w-[220px] truncate">{f.resource}</span>,
    },
    {
      key: 'severity',
      header: 'Severity',
      render: (f) => severityCell(f.severity),
    },
    {
      key: 'discovered',
      header: 'Discovered',
      cellClassName: 'text-ink-muted',
      render: (f) => formatDate(f.discoveredAt),
    },
    {
      key: 'status',
      header: 'Status',
      render: (f) => statusPill(f.status),
    },
    {
      key: 'action',
      header: '',
      align: 'right',
      render: (f) => (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setSelectedKey({ source: f.source, key: f.key })
            setNoteDraft('')
          }}
        >
          View
        </Button>
      ),
    },
  ]

  function emptyStateNode() {
    if (findings.length === 0) {
      return (
        <EmptyState
          icon={<Flag className="h-5 w-5" />}
          title="No findings discovered"
          description="Findings from the Secret Scanner and Website Security will appear here after you run scans."
          action={
            <Button leftIcon={<ShieldCheck className="h-4 w-4" />} onClick={() => navigate('/scan/new')}>
              Start a scan
            </Button>
          }
        />
      )
    }
    if (query.trim() !== '') {
      return (
        <EmptyState
          icon={<Search className="h-5 w-5" />}
          title="No search results"
          description={`Nothing matches “${query.trim()}”. Try a different title or affected resource.`}
          action={
            <Button variant="secondary" onClick={() => setQuery('')}>
              Clear search
            </Button>
          }
        />
      )
    }
    if (severity === 'critical') {
      return (
        <EmptyState
          icon={<ShieldCheck className="h-5 w-5" />}
          title="No critical findings"
          description="Nothing at critical severity matches the current filters."
          action={
            <Button variant="secondary" onClick={() => setSeverity('all')}>
              Clear filters
            </Button>
          }
        />
      )
    }
    if (status === 'open') {
      return (
        <EmptyState
          icon={<ShieldCheck className="h-5 w-5" />}
          title="No unresolved issues"
          description="Every finding matching the other filters has been marked as resolved."
          action={
            <Button variant="secondary" onClick={() => setStatus('all')}>
              Show all statuses
            </Button>
          }
        />
      )
    }
    return (
      <EmptyState
        icon={<Search className="h-5 w-5" />}
        title="No findings match these filters"
        description="Adjust the severity, status, or source filters to see more."
        action={
          <Button
            variant="secondary"
            onClick={() => {
              setSeverity('all')
              setStatus('all')
              setSource('all')
              setQuery('')
            }}
          >
            Clear filters
          </Button>
        }
      />
    )
  }

  const openCount = findings.filter((f) => f.status === 'open').length

  return (
    <div className="space-y-6">
      <PageHeader
        title="Findings Center"
        description="Every finding from both scanners, with explicit resolution tracking. Original scan evidence is never changed."
        actions={
          phase === 'ready' ? (
            <Badge>
              {openCount} open · {findings.length - openCount} resolved
            </Badge>
          ) : undefined
        }
      />

      {phase === 'loading' && (
        <Card className="flex flex-col items-center px-6 py-12 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-brand-600" />
          <p className="mt-3 text-sm text-ink-muted">Loading findings…</p>
        </Card>
      )}

      {phase === 'demo' && (
        <EmptyState
          icon={<Flag className="h-5 w-5" />}
          title="Findings Center unavailable in demo mode"
          description="Connect Supabase to see your real findings from both scanners and track their resolution."
        />
      )}

      {phase === 'error' && (
        <Card className="p-5 sm:p-6">
          <div className="flex items-start gap-2.5 rounded-lg border border-rose-200 dark:border-rose-500/20 bg-rose-50 dark:bg-rose-500/10 px-3.5 py-3 text-sm text-rose-800 dark:text-rose-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{loadError}</p>
          </div>
          <div className="mt-4">
            <Button variant="secondary" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        </Card>
      )}

      {phase === 'ready' && (
        <>
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-subtle" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by finding title or affected resource…"
                className="w-full rounded-lg border border-line bg-surface py-2 pl-9 pr-3 text-sm text-ink shadow-sm placeholder:text-ink-subtle focus-ring"
              />
            </div>
            <select
              value={source}
              onChange={(e) => setSource(e.target.value as SourceFilter)}
              aria-label="Filter by source"
              className="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm focus-ring lg:w-48"
            >
              {SOURCE_FILTERS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as StatusFilter)}
              aria-label="Filter by status"
              className="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm focus-ring lg:w-44"
            >
              {STATUS_FILTERS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by severity">
            {SEVERITY_FILTERS.map((f) => (
              <button
                key={f.value}
                onClick={() => setSeverity(f.value)}
                aria-pressed={severity === f.value}
                className={
                  severity === f.value
                    ? 'rounded-full bg-brand-600 px-3 py-1.5 text-xs font-medium text-white focus-ring'
                    : 'rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-muted hover:text-ink focus-ring'
                }
              >
                {f.label}
              </button>
            ))}
          </div>

          <DataTable
            columns={columns}
            rows={filtered}
            emptyState={emptyStateNode()}
          />
        </>
      )}

      {selected && (
        <FindingDetail
          finding={selected}
          saving={saving}
          noteDraft={noteDraft}
          setNoteDraft={setNoteDraft}
          onClose={() => setSelectedKey(null)}
          onStatus={(next, action) => void applyStatus(next, action)}
          onSaveNote={() => void saveNote()}
          onOpenScan={() =>
            navigate('/' + (selected.source === 'secret' ? 'history' : 'website'), {
              state: { openScanId: selected.scanId },
            })
          }
        />
      )}
    </div>
  )
}

function FindingDetail({
  finding,
  saving,
  noteDraft,
  setNoteDraft,
  onClose,
  onStatus,
  onSaveNote,
  onOpenScan,
}: {
  finding: UnifiedFinding
  saving: boolean
  noteDraft: string
  setNoteDraft: (v: string) => void
  onClose: () => void
  onStatus: (next: 'open' | 'resolved', action: 'resolved' | 'reopened') => void
  onSaveNote: () => void
  onOpenScan: () => void
}) {
  const rule = finding.source === 'secret' ? ruleTextFor(finding.title) : null
  const explanation = finding.source === 'secret' ? rule?.explanation ?? null : finding.explanation
  const remediation = finding.source === 'secret' ? rule?.remediation ?? null : finding.remediation

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink/30 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Finding details: ${finding.title}`}
    >
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-2xl bg-surface p-5 shadow-2xl sm:rounded-xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {severityCell(finding.severity)}
              {statusPill(finding.status)}
              <Badge>{finding.source === 'secret' ? 'Secret Scanner' : 'Website Security'}</Badge>
            </div>
            <h2 className="mt-2 break-words text-base font-semibold text-ink">{finding.title}</h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close finding details"
            className="rounded-lg p-1.5 text-ink-muted transition-colors hover:bg-surface-2 focus-ring"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg bg-surface-2 px-4 py-3 text-sm">
          <div>
            <dt className="text-xs text-ink-subtle">Discovered</dt>
            <dd className="mt-0.5 text-ink">{formatDate(finding.discoveredAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-ink-subtle">Affected resource</dt>
            <dd className="mt-0.5 break-all text-ink">{finding.resource}</dd>
          </div>
          <div>
            <dt className="text-xs text-ink-subtle">Seen on</dt>
            <dd className="mt-0.5 text-ink">
              {finding.occurrences} scan{finding.occurrences === 1 ? '' : 's'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-ink-subtle">Last seen</dt>
            <dd className="mt-0.5 text-ink">{formatDate(finding.lastSeenAt)}</dd>
          </div>
        </dl>

        <div className="mt-5 space-y-4 text-sm">
          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-subtle">
              Evidence
            </h3>
            <p className="mt-1.5 whitespace-pre-wrap break-words font-mono text-[13px] text-ink">
              {finding.evidence || '—'}
            </p>
            {finding.source === 'secret' && finding.lineNumber !== null && (
              <p className="mt-1 text-xs text-ink-subtle">
                {finding.file ?? 'unknown file'} · line {finding.lineNumber} · masked value as
                stored — raw secrets are never shown.
              </p>
            )}
          </section>

          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-subtle">
              Explanation
            </h3>
            <p className="mt-1.5 leading-relaxed text-ink-muted">
              {explanation ?? 'Not recorded for this finding.'}
            </p>
          </section>

          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-subtle">
              Potential impact
            </h3>
            <p className="mt-1.5 leading-relaxed text-ink-muted">{IMPACT_TEXT[finding.severity]}</p>
          </section>

          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-subtle">
              Recommended remediation
            </h3>
            <p className="mt-1.5 leading-relaxed text-ink-muted">
              {remediation ?? finding.remediation ?? 'Not recorded for this finding.'}
            </p>
          </section>

          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-subtle">
              Original scan
            </h3>
            <div className="mt-1.5 flex flex-wrap items-center gap-3">
              <span className="break-all text-ink-muted">{finding.scanLabel}</span>
              <Button variant="secondary" size="sm" leftIcon={<ExternalLink className="h-3.5 w-3.5" />} onClick={onOpenScan}>
                Open original report
              </Button>
            </div>
          </section>

          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-subtle">
              Remediation note
            </h3>
            {finding.notes && (
              <p className="mt-1.5 rounded-lg bg-surface-2 px-3 py-2 text-ink">{finding.notes}</p>
            )}
            <div className="mt-2 flex gap-2">
              <textarea
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder="Add what you did to fix this…"
                rows={2}
                className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm placeholder:text-ink-subtle focus-ring"
              />
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<Save className="h-3.5 w-3.5" />}
                onClick={onSaveNote}
                disabled={saving}
              >
                Save
              </Button>
            </div>
          </section>

          {finding.history.length > 0 && (
            <section>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-subtle">
                Status history
              </h3>
              <ul className="mt-1.5 space-y-1.5">
                {finding.history.map((ev, i) => (
                  <li key={`${ev.at}-${i}`} className="flex items-start gap-2 text-xs text-ink-muted">
                    <span
                      className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                        ev.action === 'resolved'
                          ? 'bg-emerald-500'
                          : ev.action === 'reopened'
                            ? 'bg-amber-500'
                            : 'bg-slate-400'
                      }`}
                    />
                    <span>
                      {ev.action === 'resolved'
                        ? 'Marked as resolved'
                        : ev.action === 'reopened'
                          ? 'Reopened'
                          : 'Note added'}
                      {' — '}
                      {formatDate(ev.at)}
                      {ev.note ? ` · “${ev.note}”` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-line pt-4">
          {finding.status === 'open' ? (
            <Button
              leftIcon={<ShieldCheck className="h-4 w-4" />}
              onClick={() => onStatus('resolved', 'resolved')}
              disabled={saving}
            >
              Mark as resolved
            </Button>
          ) : (
            <Button
              variant="secondary"
              leftIcon={<RotateCcw className="h-4 w-4" />}
              onClick={() => onStatus('open', 'reopened')}
              disabled={saving}
            >
              Reopen finding
            </Button>
          )}
          <p className="text-xs text-ink-subtle">
            Resolving never deletes the original finding or its evidence.
          </p>
        </div>
      </div>
    </div>
  )
}
