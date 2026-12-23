import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { FileSearch, Plus, Search } from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { StatusBadge } from '../components/ui/StatusBadge'
import { DataTable, type Column } from '../components/ui/DataTable'
import { EmptyState } from '../components/ui/EmptyState'
import { Badge } from '../components/ui/Badge'
import { useScans } from '../lib/useScans'
import { formatDate } from '../lib/utils'
import type { Scan, ScanStatus } from '../lib/types'

const STATUS_FILTERS: { value: ScanStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All statuses' },
  { value: 'completed', label: 'Completed' },
  { value: 'failed', label: 'Failed' },
]

export function ScanHistory() {
  const navigate = useNavigate()
  const { scans, isSample } = useScans()
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<ScanStatus | 'all'>('all')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return scans.filter((s) => {
      const matchesQuery = q === '' || s.name.toLowerCase().includes(q)
      const matchesStatus = status === 'all' || s.status === status
      return matchesQuery && matchesStatus
    })
  }, [scans, query, status])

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
                <Button
                  leftIcon={<Plus className="h-4 w-4" />}
                  onClick={() => navigate('/scan/new')}
                >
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
    </div>
  )
}
