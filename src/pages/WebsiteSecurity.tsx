import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import {
  ArrowLeft,
  Globe,
  History as HistoryIcon,
  LayoutDashboard,
  Loader2,
  ScanLine,
  ShieldCheck,
} from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { EmptyState } from '../components/ui/EmptyState'
import { TextField } from '../components/ui/TextField'
import { DataTable, type Column } from '../components/ui/DataTable'
import { useToast } from '../components/ui/Toast'
import { OwnershipVerification } from '../components/website/OwnershipVerification'
import { WebsiteReport } from '../components/website/WebsiteReport'
import { browserResultToView, runServerScan, serverReportToView, type ReportView } from '../lib/websiteReport'
import { isSupabaseConfigured } from '../lib/supabase'
import { cn, formatDate } from '../lib/utils'
import {
  createVerificationNonce,
  getPendingVerification,
  getVerifiedSite,
  parseWebsiteUrl,
  runWebsiteScan,
  setPendingVerification,
} from '../lib/websiteScan'
import {
  fetchWebsiteReportView,
  fetchWebsiteScans,
  saveServerWebsiteScan,
  saveWebsiteScan,
  type DashboardScanRow,
  type WebsiteSaveResult,
  type WebsiteScanSummary,
} from '../lib/websitePersistence'
import { emitNotification } from '../lib/notifications'
import { WebsiteDashboard } from './WebsiteDashboard'

type Tab = 'dashboard' | 'scan' | 'history'
type Phase = 'form' | 'verify' | 'scanning' | 'report'

interface Target {
  url: string
  domain: string
  nonce: string
}

/**
 * Website Security — an independent product module. Own URL input,
 * ownership-verification gate, scan workflow, report, and a history that
 * lives in separate Supabase tables from the Secret Scanner.
 */
export function WebsiteSecurity() {
  const toast = useToast()
  const location = useLocation()
  const requestedScanId = useRef<string | null>(null)

  const [tab, setTab] = useState<Tab>('dashboard')

  // Scan workflow state
  const [urlInput, setUrlInput] = useState('')
  const [urlError, setUrlError] = useState<string | null>(null)
  const [phase, setPhase] = useState<Phase>('form')
  const [target, setTarget] = useState<Target | null>(null)
  const [reportView, setReportView] = useState<ReportView | null>(null)
  const [fallbackNote, setFallbackNote] = useState<string | null>(null)
  const [dkimInput, setDkimInput] = useState('')
  const [scanError, setScanError] = useState<string | null>(null)

  // History state
  const [history, setHistory] = useState<WebsiteScanSummary[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<{ text: string } | null>(null)
  const [isDemoHistory, setIsDemoHistory] = useState(false)
  const [historyLoaded, setHistoryLoaded] = useState(false)
  const [viewing, setViewing] = useState<{ scan: WebsiteScanSummary; view: ReportView } | null>(
    null,
  )

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true)
    setHistoryError(null)
    const res = await fetchWebsiteScans()
    setHistory(res.items)
    setIsDemoHistory(res.isDemo)
    setHistoryError(
      res.error === 'auth'
        ? { text: 'Sign in to load your website scans.' }
        : res.error === 'load'
          ? { text: `Couldn’t load website scans: ${res.detail ?? 'unknown error'}` }
          : null,
    )
    setHistoryLoading(false)
    setHistoryLoaded(true)
  }, [])

  useEffect(() => {
    if (tab === 'history' && !historyLoaded) void loadHistory()
  }, [tab, historyLoaded, loadHistory])

  // Deep link: arriving with { state: { openScanId} } (e.g. from the
  // Security Overview's recent activity) loads history and opens that
  // scan's report directly.
  useEffect(() => {
    const st = location.state as { openScanId?: string } | null
    if (!st?.openScanId || requestedScanId.current) return
    requestedScanId.current = st.openScanId
    void (async () => {
      const res = await fetchWebsiteScans()
      const row = res.items.find((s) => s.id === st.openScanId)
      if (!row) return
      setHistory(res.items)
      setIsDemoHistory(res.isDemo)
      setHistoryError(
        res.error === 'auth'
          ? { text: 'Sign in to load your website scans.' }
          : res.error === 'load'
            ? { text: `Couldn’t load website scans: ${res.detail ?? 'unknown error'}` }
            : null,
      )
      setHistoryLoaded(true)
      setTab('history')
      await openReport(row)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state])

  // ------------------------------------------------------- scan workflow --

  function resetToForm() {
    setPhase('form')
    setReportView(null)
    setFallbackNote(null)
    setTarget(null)
    setScanError(null)
  }

  function parseDkimSelectors(): string[] {
    return dkimInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 5)
  }

  /** Persist a finished scan with the shared honest save contract. */
  function persistScan(save: () => Promise<WebsiteSaveResult>) {
    if (!isSupabaseConfigured) {
      toast('Demo mode — website scan not saved to history', 'info')
      return
    }
    void save().then((r) => {
      if (r.ok) {
        toast('Website scan saved to history', 'success')
        // Server-side notification engine (completion + derived critical/high
        // + posture events are all computed server-side from this scan id).
        if (r.scanId) {
          void emitNotification({ eventType: 'website_scan_completed', scanId: r.scanId })
        }
      } else if (r.reason === 'auth') {
        toast("Sign in to save this to your history.", 'info')
      } else if (r.reason === 'save') {
        const detail = (r.detail ?? 'unknown error').slice(0, 160)
        toast(`Website scan completed, but saving it to history failed: ${detail}`, 'info')
      }
    })
  }

  /**
   * Server-side scan first (full check set, ownership revalidated by the
   * server). Authorization/rate-limit rejections are shown as hard errors —
   * never masked by a weaker scan. Only infrastructure failures fall back
   * to the browser-limited scan, with an explicit banner.
   */
  async function runScan(t: Target) {
    setPhase('scanning')
    setScanError(null)
    setFallbackNote(null)
    try {
      const server = await runServerScan({
        url: t.url,
        domain: t.domain,
        nonce: t.nonce,
        dkimSelectors: parseDkimSelectors(),
      })

      if (server.ok) {
        const view = serverReportToView(server.report)
        setReportView(view)
        setPhase('report')
        persistScan(() => saveServerWebsiteScan(view))
        return
      }

      if (!server.fallback) {
        // Hard rejection from the server (invalid/forbidden/blocked/rate_limited).
        setScanError(server.error)
        setPhase('form')
        return
      }

      // Infrastructure fallback → browser-limited scan, clearly labelled.
      const res = await runWebsiteScan(t.url)
      const view = browserResultToView(res)
      setFallbackNote(server.note)
      setReportView(view)
      setPhase('report')
      persistScan(() => saveWebsiteScan(res))
    } catch (e) {
      setScanError(e instanceof Error ? e.message : String(e))
      setPhase('form')
    }
  }

  function onStart(e: FormEvent) {
    e.preventDefault()
    const parsed = parseWebsiteUrl(urlInput)
    if (!parsed.ok) {
      setUrlError(parsed.error)
      return
    }
    setUrlError(null)
    setScanError(null)

    // Already verified for this domain → scan immediately.
    const verifiedNonce = getVerifiedSite(parsed.domain)
    if (verifiedNonce) {
      const t = { url: parsed.url, domain: parsed.domain, nonce: verifiedNonce }
      setTarget(t)
      void runScan(t)
      return
    }

    // Resume an in-progress verification, or start a new one.
    const nonce = getPendingVerification(parsed.domain) ?? createVerificationNonce()
    setPendingVerification(parsed.domain, nonce)
    setTarget({ url: parsed.url, domain: parsed.domain, nonce })
    setPhase('verify')
  }

  // ------------------------------------------------------------- history --

  function openFromDashboard(row: DashboardScanRow) {
    setTab('history')
    void openReport({
      id: row.id,
      url: row.url,
      domain: row.domain,
      createdAt: row.createdAt,
      passed: row.passed,
      warnings: row.warnings,
      failed: row.failed,
      total: row.total,
      mode: row.mode,
      score: row.score,
      durationMs: row.durationMs,
    })
  }

  async function openReport(scan: WebsiteScanSummary) {
    const res = await fetchWebsiteReportView(scan)
    if (res.error || !res.view) {
      toast(
        `Couldn’t load the report: ${(res.detail ?? 'unknown error').slice(0, 160)}`,
        'info',
      )
      return
    }
    setViewing({ scan, view: res.view })
  }

  const historyColumns: Column<WebsiteScanSummary>[] = [
    {
      key: 'domain',
      header: 'Website',
      render: (s) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-ink">{s.domain}</p>
          <p className="truncate font-mono text-xs text-ink-subtle">{s.url}</p>
        </div>
      ),
    },
    {
      key: 'date',
      header: 'Date',
      cellClassName: 'text-ink-muted',
      render: (s) => formatDate(s.createdAt),
    },
    {
      key: 'score',
      header: 'Score',
      align: 'right',
      render: (s) =>
        s.score === null ? (
          <span className="text-ink-subtle">—</span>
        ) : (
          <span className="font-medium tabular-nums">{s.score}</span>
        ),
    },
    {
      key: 'passed',
      header: 'Passed',
      align: 'right',
      cellClassName: 'tabular-nums text-emerald-600 dark:text-emerald-400',
      render: (s) => s.passed,
    },
    {
      key: 'warnings',
      header: 'Warnings',
      align: 'right',
      cellClassName: 'tabular-nums text-amber-600 dark:text-amber-400',
      render: (s) => s.warnings,
    },
    {
      key: 'failed',
      header: 'Failed',
      align: 'right',
      cellClassName: 'tabular-nums text-rose-600 dark:text-rose-400',
      render: (s) => s.failed,
    },
    {
      key: 'open',
      header: '',
      align: 'right',
      render: (s) => (
        <Button variant="secondary" size="sm" onClick={() => void openReport(s)}>
          View
        </Button>
      ),
    },
  ]

  // -------------------------------------------------------------- render --

  return (
    <div className="space-y-6">
      <PageHeader
        title="Website Security"
        description="Verify a site you own and check its public security posture — transport, DNS, and email authentication."
      />

      {/* Module tabs (segmented control) */}
      <div className="flex w-full gap-1 rounded-xl border border-line bg-surface p-1.5 shadow-card sm:w-auto">
        <TabButton
          active={tab === 'dashboard'}
          onClick={() => setTab('dashboard')}
          icon={<LayoutDashboard className="h-4 w-4" />}
          label="Dashboard"
        />
        <TabButton
          active={tab === 'scan'}
          onClick={() => setTab('scan')}
          icon={<ScanLine className="h-4 w-4" />}
          label="New Scan"
        />
        <TabButton
          active={tab === 'history'}
          onClick={() => {
            setTab('history')
            setViewing(null)
          }}
          icon={<HistoryIcon className="h-4 w-4" />}
          label="Scan History"
        />
      </div>

      {tab === 'dashboard' && (
        <WebsiteDashboard onOpenScan={openFromDashboard} />
      )}

      {tab !== 'dashboard' && (tab === 'scan' ? (
        <div className="space-y-4">
          {phase === 'form' && (
            <Card className="p-5 sm:p-6">
              <h2 className="text-sm font-semibold text-ink">Scan a website</h2>
              <p className="mt-1 text-sm text-ink-muted">
                Enter the URL of a site you own. You’ll verify ownership before scanning.
              </p>
              <form onSubmit={onStart} className="mt-4 flex flex-col gap-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                  <div className="flex-1">
                    <TextField
                      label="Website URL"
                      placeholder="https://example.com"
                      value={urlInput}
                      onChange={(e) => {
                        setUrlInput(e.target.value)
                        if (urlError) setUrlError(null)
                      }}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>
                  <Button
                    type="submit"
                    className="w-full sm:w-auto"
                    leftIcon={<Globe className="h-4 w-4" />}
                  >
                    Start scan
                  </Button>
                </div>
                <TextField
                  label="DKIM selectors (optional)"
                  placeholder="google, selector1"
                  value={dkimInput}
                  onChange={(e) => setDkimInput(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </form>
              <p className="mt-3 text-xs text-ink-muted">
                Server checks: SSL/TLS · security headers · DNS &amp; email · cookies · exposure ·
                web-app probes — with ownership revalidated before every scan.
              </p>
              {(urlError || scanError) && (
                <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-rose-200 dark:border-rose-500/20 bg-rose-50 dark:bg-rose-500/10 px-3.5 py-3 text-sm text-rose-800 dark:text-rose-300">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                  <p>{urlError ?? scanError}</p>
                </div>
              )}
            </Card>
          )}

          {phase === 'verify' && target && (
            <OwnershipVerification
              domain={target.domain}
              nonce={target.nonce}
              onVerified={() => void runScan(target)}
              onCancel={resetToForm}
            />
          )}

          {phase === 'scanning' && target && (
            <Card className="flex flex-col items-center px-6 py-12 text-center">
              <Loader2 className="h-8 w-8 animate-spin text-brand-600" />
              <p className="mt-4 text-sm font-semibold text-ink">
                Scanning {target.domain}…
              </p>
              <p className="mt-1 text-sm text-ink-muted">
                Running server-side checks — TLS, headers, DNS, cookies, exposure, and web-app
                probes.
              </p>
            </Card>
          )}

          {phase === 'report' && reportView && (
            <div className="space-y-4">
              <div className="flex justify-end">
                <Button
                  variant="secondary"
                  leftIcon={<ArrowLeft className="h-4 w-4" />}
                  onClick={resetToForm}
                >
                  Scan another site
                </Button>
              </div>
              {fallbackNote && (
                <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 dark:border-amber-500/20 bg-amber-50 dark:bg-amber-500/10 px-3.5 py-3 text-sm text-amber-800 dark:text-amber-300">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                  <p>
                    Server-side scan unavailable ({fallbackNote}) — showing browser-limited
                    results (transport and DNS only).
                  </p>
                </div>
              )}
              <WebsiteReport view={reportView} />
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {historyLoading && (
            <Card className="flex flex-col items-center px-6 py-12 text-center">
              <Loader2 className="h-7 w-7 animate-spin text-brand-600" />
              <p className="mt-3 text-sm text-ink-muted">Loading website scans…</p>
            </Card>
          )}

          {!historyLoading && historyError && (
            <Card className="p-5 sm:p-6">
              <div className="flex items-start gap-2.5 rounded-lg border border-rose-200 dark:border-rose-500/20 bg-rose-50 dark:bg-rose-500/10 px-3.5 py-3 text-sm text-rose-800 dark:text-rose-300">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                <p>{historyError.text}</p>
              </div>
              <div className="mt-4">
                <Button variant="secondary" onClick={() => void loadHistory()}>
                  Try again
                </Button>
              </div>
            </Card>
          )}

          {!historyLoading && !historyError && viewing && (
            <div className="space-y-4">
              <div className="flex justify-between gap-3">
                <Button
                  variant="secondary"
                  leftIcon={<ArrowLeft className="h-4 w-4" />}
                  onClick={() => setViewing(null)}
                >
                  Back to history
                </Button>
                <Button variant="ghost" onClick={resetToForm}>
                  New scan
                </Button>
              </div>
              <WebsiteReport view={viewing.view} />
            </div>
          )}

          {!historyLoading && !historyError && !viewing && (
            <DataTable
              columns={historyColumns}
              rows={history}
              emptyState={
                <EmptyState
                  icon={<Globe className="h-5 w-5" />}
                  title="No website scans yet"
                  description={
                    isDemoHistory
                      ? 'Demo mode — connect Supabase to save website scans to history.'
                      : 'Run your first website scan to see it here.'
                  }
                  action={
                    <Button onClick={() => setTab('scan')} leftIcon={<ScanLine className="h-4 w-4" />}>
                      Start a website scan
                    </Button>
                  }
                />
              }
            />
          )}
        </div>
      ))}
    </div>
  )
}

function TabButton({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean
  onClick: () => void
  icon: ReactNode
  label: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors focus-ring sm:flex-none',
        active ? 'bg-surface text-ink shadow-sm ring-1 ring-line' : 'text-ink-muted hover:text-ink',
      )}
    >
      {icon}
      {label}
    </button>
  )
}
