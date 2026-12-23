import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, FileSearch, Files, Plus, ScanLine, ShieldAlert } from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { StatusBadge } from '../components/ui/StatusBadge'
import { DataTable, type Column } from '../components/ui/DataTable'
import { EmptyState } from '../components/ui/EmptyState'
import { Badge } from '../components/ui/Badge'
import { SummaryCard } from '../components/ui/SummaryCard'
import { useScans } from '../lib/useScans'
import { formatRelative, greeting } from '../lib/utils'
import type { Scan } from '../lib/types'

export function Overview() {
  const navigate = useNavigate()
  const { scans, isSample } = useScans()

  const stats = useMemo(() => {
    const files = scans.reduce((sum, s) => sum + s.filesScanned, 0)
    const findings = scans.reduce((sum, s) => sum + s.findingsCount, 0)
    return { total: scans.length, files, findings }
  }, [scans])

  const recent = scans.slice(0, 5)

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
      render: (s) => formatRelative(s.createdAt),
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
    <div className="space-y-8">
      <PageHeader
        title={greeting()}
        description="Here's an overview of your security scans."
        actions={
          <Button leftIcon={<Plus className="h-4 w-4" />} onClick={() => navigate('/scan/new')}>
            New Scan
          </Button>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <SummaryCard icon={<ScanLine className="h-5 w-5" />} label="Total Scans" value={stats.total} />
        <SummaryCard
          icon={<ShieldAlert className="h-5 w-5" />}
          label="Potential Findings"
          value={stats.findings}
        />
        <SummaryCard icon={<Files className="h-5 w-5" />} label="Files Scanned" value={stats.files} />
      </div>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-ink">Recent Activity</h2>
            {isSample && <Badge>Sample data</Badge>}
          </div>
          <button
            onClick={() => navigate('/history')}
            className="inline-flex items-center gap-1 rounded text-sm font-medium text-brand-600 transition-colors hover:text-brand-700 focus-ring"
          >
            View all <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <DataTable
          columns={columns}
          rows={recent}
          emptyState={
            <EmptyState
              icon={<FileSearch className="h-6 w-6" />}
              title="No scans yet"
              description="Run your first scan to start catching exposed credentials before they reach production."
              action={
                <Button
                  leftIcon={<Plus className="h-4 w-4" />}
                  onClick={() => navigate('/scan/new')}
                >
                  Start a scan
                </Button>
              }
            />
          }
        />
      </section>
    </div>
  )
}
