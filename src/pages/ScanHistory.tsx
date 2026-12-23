import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { FileSearch, Loader2, Plus, Search, X } from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { Badge } from '../components/ui/Badge'
import { Card } from '../components/ui/Card'
import { StatusBadge } from '../components/ui/StatusBadge'
import { DataTable, type Column } from '../components/ui/DataTable'
import { EmptyState } from '../components/ui/EmptyState'
import { SeverityBadge } from '../components/ui/SeverityBadge'
import { useScans } from '../lib/useScans'
import { fetchScanFindings, type SavedScanFinding } from '../lib/persistence'
import { ruleTextFor } from '../services/secretScanner'
import { formatDate } from '../lib/utils'
import type { Scan, ScanStatus } from '../lib/types'

const STATUS_FILTERS: { value: ScanStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All statuses' },
  { value: 'completed', label: 'Completed' },
  { value: 'failed', label: 'Failed' },
]

type DetailState =
  | { phase: 'loading' }
  | { phase: 'demo' }
  | { phase: 'error'; text: string }
  | { phase: 'ready'; items: SavedScanFinding[] }

export function ScanHistory() {
  const navigate = useNavigate()
  const location = useLocation()
  const { scans, isSample } = useScans()
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<ScanStatus | 'all'>('all')
  const [detailScan, setDetailScan] = useState<Scan | null>(null)
  const [detail, setDetail] = useState<DetailState | null>(null)
  const openedFromState = useRef(false)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return scans.filter((s) => {
      const matchesQuery = q === '' || s.name.toLowerCase().includes(q)
      const matchesStatus = status === 'all' || s.status === status
      return matchesQuery && matchesStatus
    })
  }, [scans, query, status])

  async function openDetail(scan: Scan) {
    setDetailScan(scan)
    setDetail({ phase: 'loading' })
    const res = await fetchScanFindings(scan.id)
    if (res.isDemo) {
      setDetail({ phase: 'demo' })
      return
    }
    if (res.error) {
      setDetail({
        phase: 'error',
        text:
          res.error === 'auth'
            ? 'Not signed in — enable Anonymous sign-ins to load this report.'
            : `Couldn’t load findings: ${res.detail ?? 'unknown error'}`,
      })
      return
    }
    setDetail({ phase: 'ready', items: res.items })
  }

  // Deep link: /history with { state: { openScanId } } opens that report.
  useEffect(() => {
    const st = location.state as { openScanId?: string } | null
    if (st?.openScanId && !openedFromState.current) {
      const scan = scans.find((s) => s.id === st.openScanId)
      // Latch only once the target scan exists — useScans may still be loading.
      if (scan) {
        openedFromState.current = true
        void openDetail(scan)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state, scans])

  const columns: Column<Scan>[] = [
    {
      key: 'name',
      header: 'Scan Name',
      render: (s) => <span className="font-medium text-ink">{s.name}</span>,
    },
    {
      key: 'date',
      header: 'Date',
      cellClassName: 'text-ink-muted',
      render: (s) => formatDate(s.createdAt),
    },
    {
      key: 'files',
      header: 'Files',
      align: 'right',
      cellClassName: 'tabular-nums text-ink-muted',
      render: (s) => s.filesScanned.toLocaleString(),
    },
    {
      key: 'findings',
      header: 'Findings',
      align: 'right',
      cellClassName: 'tabular-nums',
      render: (s) =>
        s.findingsCount > 0 ? (
          <span className="font-medium text-ink">{s.findingsCount}</span>
        ) : (
          <span className="text-ink-subtle">—</span>
        ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (s) => <StatusBadge status={s.status} />,
    },
    {
      key: 'action',
      header: '',
      align: 'right',
      render: (s) => (
        <Button variant="ghost" size="sm" onClick={() => void openDetail(s)}>
          View
        </Button>
      ),
    },
  ]

  const findingColumns: Column<SavedScanFinding>[] = [
    {
      key: 'type',
      header: 'Finding',
      render: (f) => <span className="font-medium text-ink">{f.type}</span>,
    },
    {
      key: 'value',
      header: 'Value (masked)',
      render: (f) => <span className="font-mono text-xs text-ink-muted">{f.maskedValue}</span>,
    },
    {
      key: 'location',
      header: 'Location',
      cellClassName: 'text-ink-muted',
      render: (f) => (
        <span>
          {f.fileName ?? '—'}
          {f.lineNumber ? ` · L${f.lineNumber}` : ''}
        </span>
      ),
    },
    {
      key: 'severity',
      header: 'Severity',
      render: (f) => <SeverityBadge severity={f.severity} />,
    },
  ]

  return (
    <div className="space-y-6">
      <PageHeader
        title="Scan History"
        description="Review previous scans and the potential secrets LeakLens flagged."
        actions={isSample ? <Badge>Sample data</Badge> : undefined}
      />

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-subtle" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search scans by name…"
            className="w-full rounded-lg border border-line bg-white py-2 pl-9 pr-3 text-sm text-ink shadow-sm placeholder:text-ink-subtle focus-ring"
          />
        </div>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as ScanStatus | 'all')}
          className="rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink shadow-sm focus-ring sm:w-48"
        >
          {STATUS_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
      </div>

      <DataTable
        columns={columns}
        rows={filtered}
        emptyState={
          scans.length === 0 ? (
            <EmptyState
              icon={<FileSearch className="h-6 w-6" />}
              title="No scan history yet"
              description="Once you run scans, they’ll show up here with a summary of what LeakLens found."
              action={
                <Button leftIcon={<Plus className="h-4 w-4" />} onClick={() => navigate('/scan/new')}>
                  Start a scan
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={<Search className="h-6 w-6" />}
              title="No matching scans"
              description="Try a different search term or clear your filters to see all scans."
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    setQuery('')
                    setStatus('all')
                  }}
                >
                  Clear filters
                </Button>
              }
            />
          )
        }
      />

      {detailScan && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-ink/30 p-0 sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Scan report: ${detailScan.name}`}
        >
          <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-t-2xl bg-canvas p-5 shadow-2xl sm:rounded-xl sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge>Secret Scan Report</Badge>
                  <StatusBadge status={detailScan.status} />
                  {detailScan.severity && <SeverityBadge severity={detailScan.severity} />}
                </div>
                <h2 className="mt-2 text-base font-semibold text-ink">{detailScan.name}</h2>
                <p className="mt-0.5 text-sm text-ink-muted">
                  {formatDate(detailScan.createdAt)} · {detailScan.filesScanned} files ·{' '}
                  {detailScan.findingsCount} findings
                </p>
              </div>
              <button
                onClick={() => {
                  setDetailScan(null)
                  setDetail(null)
                }}
                aria-label="Close scan report"
                className="rounded-lg p-1.5 text-ink-muted transition-colors hover:bg-black/[0.04] focus-ring"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4">
              {detail === null || detail.phase === 'loading' ? (
                <Card className="flex flex-col items-center px-6 py-10 text-center">
                  <Loader2 className="h-6 w-6 animate-spin text-brand-600" />
                  <p className="mt-3 text-sm text-ink-muted">Loading findings…</p>
                </Card>
              ) : detail.phase === 'demo' ? (
                <EmptyState
                  icon={<FileSearch className="h-5 w-5" />}
                  title="Report unavailable in demo mode"
                  description="Connect Supabase to open saved scan reports."
                />
              ) : detail.phase === 'error' ? (
                <Card className="p-5">
                  <p className="text-sm text-rose-700">{detail.text}</p>
                  <div className="mt-3">
                    <Button variant="secondary" size="sm" onClick={() => void openDetail(detailScan)}>
                      Try again
                    </Button>
                  </div>
                </Card>
              ) : (
                <>
                  <DataTable
                    columns={findingColumns}
                    rows={detail.items}
                    emptyState={
                      <EmptyState
                        icon={<FileSearch className="h-5 w-5" />}
                        title="No findings recorded"
                        description="This scan completed without flagging any potential secrets."
                      />
                    }
                  />
                  {detail.items.length > 0 && (
                    <div className="mt-4 space-y-3">
                      {[
                        ...new Set(detail.items.map((f) => f.type)),
                      ].slice(0, 6).map((type) => {
                        const rule = ruleTextFor(type)
                        if (!rule) return null
                        return (
                          <div key={type} className="rounded-lg border border-line bg-surface p-4">
                            <h3 className="text-sm font-semibold text-ink">{type}</h3>
                            <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">
                              {rule.explanation}
                            </p>
                            <p className="mt-2 text-sm leading-relaxed text-ink-muted">
                              <span className="font-medium text-ink">Recommended fix: </span>
                              {rule.remediation}
                            </p>
                          </div>
                        )
                      })}
                    </div>
                  )}
                  <p className="mt-4 text-xs text-ink-subtle">
                    All values are shown exactly as stored — masked. Raw secrets are never saved or
                    exported.
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
