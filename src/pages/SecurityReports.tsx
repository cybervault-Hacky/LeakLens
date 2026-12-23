import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  AlertTriangle,
  Download,
  FileText,
  Globe,
  Loader2,
  ScrollText,
  ShieldCheck,
} from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { DataTable, type Column } from '../components/ui/DataTable'
import { EmptyState } from '../components/ui/EmptyState'
import { useToast } from '../components/ui/Toast'
import { formatDate } from '../lib/utils'
import { useScans } from '../lib/useScans'
import { fetchScanFindings } from '../lib/persistence'
import { fetchWebsiteScans, fetchWebsiteReportView, type WebsiteScanSummary } from '../lib/websitePersistence'
import { fetchSecurityOverview } from '../lib/securityOverview'
import {
  fetchReportHistory,
  saveReportHistory,
  type ReportHistoryItem,
  type ReportType,
} from '../lib/reportHistory'
import {
  buildOverviewPdf,
  buildSecretScanPdf,
  buildWebsiteScanPdf,
  createReportMeta,
  downloadPdf,
  REPORT_TYPE_LABEL,
  type PdfBuildResult,
} from '../lib/pdfReport'

type Phase = 'loading' | 'demo' | 'error' | 'ready'

const TYPE_OPTIONS: Array<{ type: ReportType; label: string; description: string; icon: typeof FileText }> = [
  {
    type: 'secret',
    label: 'Secret Scan Report',
    description: 'Findings, masked values, and remediation for one saved secret scan.',
    icon: ShieldCheck,
  },
  {
    type: 'website',
    label: 'Website Security Report',
    description: 'Full posture report with score, methodology, checks, and evidence.',
    icon: Globe,
  },
  {
    type: 'overview',
    label: 'Combined Security Overview',
    description: 'Cross-module summary: score, statistics, open findings, and trends.',
    icon: ScrollText,
  },
]

/**
 * Security Reports — generates real PDF documents from persisted scan
 * rows (jsPDF, client-side) and keeps a user-owned history of generated
 * reports in `report_history`. Success is only ever reported after the
 * download actually completes.
 */
export function SecurityReports() {
  const toast = useToast()
  const navigate = useNavigate()
  const { scans: secretScans, isSample: secretIsSample, loading: secretLoading } = useScans()

  const [phase, setPhase] = useState<Phase>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [websiteScans, setWebsiteScans] = useState<WebsiteScanSummary[]>([])
  const [history, setHistory] = useState<ReportHistoryItem[]>([])

  const [reportType, setReportType] = useState<ReportType>('overview')
  const [secretScanId, setSecretScanId] = useState('')
  const [websiteScanId, setWebsiteScanId] = useState('')
  const [generating, setGenerating] = useState(false)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setPhase('loading')
    const [wRes, hRes] = await Promise.all([fetchWebsiteScans(), fetchReportHistory()])
    if (wRes.isDemo || hRes.isDemo || secretIsSample) {
      setPhase('demo')
      return
    }
    if (wRes.error || hRes.error) {
      const detail = wRes.error ? wRes.detail : hRes.detail
      setLoadError(
        (wRes.error ?? hRes.error) === 'auth'
          ? 'Sign in to load your reports.'
          : `Couldn’t load report data: ${detail ?? 'unknown error'}`,
      )
      setPhase('error')
      return
    }
    setWebsiteScans(wRes.items)
    setHistory(hRes.items)
    setLoadError(null)
    setPhase('ready')
  }, [secretIsSample])

  // Default the scan pickers to the newest scan once the lists arrive.
  useEffect(() => {
    if (secretScans.length > 0) setSecretScanId((prev) => prev || secretScans[0].id)
  }, [secretScans])
  useEffect(() => {
    if (websiteScans.length > 0) setWebsiteScanId((prev) => prev || websiteScans[0].id)
  }, [websiteScans])

  useEffect(() => {
    void load()
    // secretScans intentionally not a dependency: the picker resets on demand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load])

  async function buildReport(
    type: ReportType,
    scanKind: 'secret' | 'website' | null,
    scanId: string | null,
    meta: ReturnType<typeof createReportMeta>,
  ): Promise<{ built: PdfBuildResult; title: string }> {
    if (type === 'overview') {
      const res = await fetchSecurityOverview()
      if (res.error || !res.data) {
        throw new Error(res.detail ?? 'could not load overview data')
      }
      const built = await buildOverviewPdf(meta, res.data)
      return { built, title: `Security Overview — ${formatDate(meta.generatedAt)}` }
    }

    if (type === 'secret') {
      const scan = secretScans.find((s) => s.id === scanId)
      if (!scan) throw new Error('The original scan for this report is no longer available.')
      const findingsRes = await fetchScanFindings(scan.id)
      if (findingsRes.error) throw new Error(findingsRes.detail ?? 'could not load scan findings')
      const built = await buildSecretScanPdf(
        meta,
        {
          name: scan.name,
          createdAt: scan.createdAt,
          filesScanned: scan.filesScanned,
          findingsCount: scan.findingsCount,
          severity: scan.severity,
        },
        findingsRes.items.map((f) => ({
          type: f.type,
          maskedValue: f.maskedValue,
          fileName: f.fileName,
          lineNumber: f.lineNumber,
          severity: f.severity,
        })),
      )
      return { built, title: `Secret Scan — ${scan.name}` }
    }

    // website
    const scan = websiteScans.find((s) => s.id === scanId)
    if (!scan) throw new Error('The original website scan for this report is no longer available.')
    const viewRes = await fetchWebsiteReportView(scan)
    if (viewRes.error || !viewRes.view) {
      throw new Error(viewRes.detail ?? 'could not load the saved report')
    }
    const built = await buildWebsiteScanPdf(
      meta,
      {
        domain: scan.domain,
        url: scan.url,
        createdAt: scan.createdAt,
        score: scan.score,
        mode: scan.mode,
        passed: scan.passed,
        warnings: scan.warnings,
        failed: scan.failed,
      },
      viewRes.view,
    )
    return { built, title: `Website Security — ${scan.domain}` }
  }

  async function generate() {
    if (generating) return
    setGenerating(true)
    try {
      const meta = createReportMeta()
      const scanKind: 'secret' | 'website' | null =
        reportType === 'secret' ? 'secret' : reportType === 'website' ? 'website' : null
      const scanId = reportType === 'secret' ? secretScanId : reportType === 'website' ? websiteScanId : null
      if (scanKind && !scanId) {
        toast('Choose a scan to include in the report first.', 'info')
        return
      }

      const { built, title } = await buildReport(reportType, scanKind, scanId, meta)
      downloadPdf(built.bytes, built.filename)

      // Record history only after a real download happened; failures are
      // surfaced honestly without undoing the user's successful download.
      const saved = await saveReportHistory({
        reportId: meta.reportId,
        title,
        reportType,
        scanKind,
        scanId,
        generatedAt: meta.generatedAt,
      })
      if (saved.ok) {
        setHistory((prev) => [
          {
            id: `local-${meta.reportId}`,
            reportId: meta.reportId,
            title,
            reportType,
            scanKind,
            scanId,
            generatedAt: meta.generatedAt,
          },
          ...prev,
        ])
        toast('Report downloaded and saved to history', 'success')
      } else if (saved.reason === 'demo') {
        toast('Report downloaded (demo mode — not saved to history)', 'success')
      } else {
        toast(
          `Report downloaded, but saving to history failed: ${(saved.detail ?? 'unknown error').slice(0, 160)}`,
          'info',
        )
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      toast(`Report generation failed: ${msg.slice(0, 160)}`, 'info')
    } finally {
      setGenerating(false)
    }
  }

  async function redownload(item: ReportHistoryItem) {
    if (downloadingId) return
    setDownloadingId(item.id)
    try {
      const meta = { reportId: item.reportId, generatedAt: item.generatedAt }
      const { built } = await buildReport(item.reportType, item.scanKind, item.scanId, meta)
      downloadPdf(built.bytes, built.filename)
      toast('Report downloaded', 'success')
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      toast(`Download failed: ${msg.slice(0, 160)}`, 'info')
    } finally {
      setDownloadingId(null)
    }
  }

  const historyColumns: Column<ReportHistoryItem>[] = [
    {
      key: 'title',
      header: 'Report',
      render: (r) => <span className="font-medium text-ink">{r.title}</span>,
    },
    {
      key: 'type',
      header: 'Type',
      render: (r) => <Badge>{REPORT_TYPE_LABEL[r.reportType]}</Badge>,
    },
    {
      key: 'generated',
      header: 'Generated',
      cellClassName: 'text-ink-muted',
      render: (r) => formatDate(r.generatedAt),
    },
    {
      key: 'scan',
      header: 'Associated scan',
      cellClassName: 'text-ink-muted',
      render: (r) =>
        r.scanKind ? (
          <span className="text-xs uppercase tracking-wide">{r.scanKind}</span>
        ) : (
          <span className="text-ink-subtle">—</span>
        ),
    },
    {
      key: 'id',
      header: 'Report ID',
      cellClassName: 'text-ink-subtle',
      render: (r) => <span className="font-mono text-xs">{r.reportId}</span>,
    },
    {
      key: 'action',
      header: '',
      align: 'right',
      render: (r) => (
        <Button
          variant="secondary"
          size="sm"
          leftIcon={
            downloadingId === r.id ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )
          }
          onClick={() => void redownload(r)}
          disabled={downloadingId !== null}
        >
          Download
        </Button>
      ),
    },
  ]

  const selectedType = TYPE_OPTIONS.find((t) => t.type === reportType)!
  const needsScan = reportType !== 'overview'
  const scanListReady = reportType === 'secret' ? secretScans.length > 0 : websiteScans.length > 0
  const canGenerate = !generating && (!needsScan || (scanListReady && (reportType === 'secret' ? secretScanId : websiteScanId) !== ''))

  if (phase === 'loading') {
    return (
      <div className="space-y-6">
        <PageHeader title="Security Reports" description="Generate professional PDF reports from your saved scans." />
        <Card className="flex flex-col items-center px-6 py-12 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-brand-600" />
          <p className="mt-3 text-sm text-ink-muted">Loading report data…</p>
        </Card>
      </div>
    )
  }

  if (phase === 'demo') {
    return (
      <div className="space-y-6">
        <PageHeader title="Security Reports" description="Generate professional PDF reports from your saved scans." />
        <EmptyState
          icon={<FileText className="h-5 w-5" />}
          title="Reports unavailable in demo mode"
          description="Connect Supabase to generate PDF reports from your real saved scans and keep a report history."
          action={
            <Button variant="secondary" onClick={() => navigate('/scan/new')}>
              Start a scan
            </Button>
          }
        />
      </div>
    )
  }

  if (phase === 'error') {
    return (
      <div className="space-y-6">
        <PageHeader title="Security Reports" description="Generate professional PDF reports from your saved scans." />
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
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Security Reports"
        description="Generate professional PDF reports from actual saved scan data. Secrets are always masked."
      />

      {/* Generator */}
      <Card className="p-5 sm:p-6">
        <h2 className="text-sm font-semibold text-ink">Generate a report</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {TYPE_OPTIONS.map((opt) => (
            <button
              key={opt.type}
              onClick={() => setReportType(opt.type)}
              aria-pressed={reportType === opt.type}
              className={
                reportType === opt.type
                  ? 'rounded-xl border-2 border-brand-600 bg-brand-50/40 dark:bg-brand-500/10 p-4 text-left focus-ring'
                  : 'rounded-xl border border-line bg-surface p-4 text-left transition-colors hover:border-brand-200 dark:hover:border-brand-500/20 focus-ring'
              }
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 dark:bg-brand-500/10 text-brand-600">
                <opt.icon className="h-4 w-4" />
              </span>
              <span className="mt-2.5 block text-sm font-semibold text-ink">{opt.label}</span>
              <span className="mt-1 block text-xs leading-relaxed text-ink-muted">
                {opt.description}
              </span>
            </button>
          ))}
        </div>

        {needsScan && (
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
            {reportType === 'secret' ? (
              <label className="min-w-0 flex-1 text-sm">
                <span className="mb-1.5 block text-xs font-medium text-ink-muted">
                  Scan to include
                </span>
                <select
                  value={secretScanId}
                  onChange={(e) => setSecretScanId(e.target.value)}
                  className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm focus-ring"
                  disabled={secretScans.length === 0 || secretLoading}
                >
                  {secretScans.length === 0 && <option value="">No saved scans yet</option>}
                  {secretScans.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} — {formatDate(s.createdAt)} ({s.findingsCount} findings)
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="min-w-0 flex-1 text-sm">
                <span className="mb-1.5 block text-xs font-medium text-ink-muted">
                  Scan to include
                </span>
                <select
                  value={websiteScanId}
                  onChange={(e) => setWebsiteScanId(e.target.value)}
                  className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm focus-ring"
                  disabled={websiteScans.length === 0}
                >
                  {websiteScans.length === 0 && <option value="">No saved scans yet</option>}
                  {websiteScans.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.domain} — {formatDate(s.createdAt)}
                      {s.score !== null ? ` (score ${s.score})` : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}

        {needsScan && !scanListReady && (
          <p className="mt-3 text-sm text-ink-muted">
            No saved scans yet — run a {reportType === 'secret' ? 'secret' : 'website'} scan first,
            then come back to generate this report.
          </p>
        )}

        <div className="mt-5 flex flex-wrap items-center gap-4">
          <Button
            leftIcon={
              generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />
            }
            onClick={() => void generate()}
            disabled={!canGenerate}
          >
            {generating ? 'Generating…' : `Generate & download ${selectedType.label}`}
          </Button>
          <p className="text-xs text-ink-subtle">
            Built from your saved rows · secret values stay masked · PDF is generated on this device.
          </p>
        </div>
      </Card>

      {/* History */}
      <div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-ink">Report history</h2>
          <span className="text-xs text-ink-subtle">{history.length} report{history.length === 1 ? '' : 's'}</span>
        </div>
        <DataTable
          columns={historyColumns}
          rows={history}
          emptyState={
            <EmptyState
              icon={<FileText className="h-5 w-5" />}
              title="No reports generated yet"
              description="Generated reports are listed here so you can download them again at any time."
            />
          }
        />
      </div>
    </div>
  )
}
