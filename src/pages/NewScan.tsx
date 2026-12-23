import { useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  Code2,
  FileText,
  Loader2,
  ScanLine,
  SearchCheck,
  ShieldCheck,
  UploadCloud,
  X,
} from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { ConfidenceTag, SeverityBadge } from '../components/ui/SeverityBadge'
import { useToast } from '../components/ui/Toast'
import { saveScan } from '../lib/persistence'
import { emitNotification } from '../lib/notifications'
import { isSupabaseConfigured } from '../lib/supabase'
import { cn } from '../lib/utils'
import { scanSource, type Finding } from '../services/secretScanner'

type Mode = 'paste' | 'upload'

const LANGUAGES = [
  'JavaScript',
  'TypeScript',
  'Python',
  'Go',
  'Ruby',
  'Java',
  'PHP',
  'JSON',
  'YAML',
  'Plain Text',
]

const MAX_FILE_SIZE = 1024 * 1024 // 1 MB

const SUPPORTED_EXTENSIONS = [
  'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'py', 'json', 'env', 'yaml', 'yml',
  'go', 'java', 'php', 'rb', 'txt', 'c', 'h', 'cpp', 'hpp', 'cs', 'sh',
  'bash', 'sql', 'md', 'toml', 'ini', 'cfg', 'conf', 'gradle', 'kt', 'swift',
  'rs', 'pl', 'r', 'vue', 'svelte', 'ex', 'exs', 'scala', 'dart',
]

export function NewScan() {
  const [mode, setMode] = useState<Mode>('paste')
  const [code, setCode] = useState('')
  const [language, setLanguage] = useState('JavaScript')
  const [file, setFile] = useState<File | null>(null)
  const [dragging, setDragging] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [findings, setFindings] = useState<Finding[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [scanError, setScanError] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const toast = useToast()

  const activeFileName = file ? file.name : 'Pasted snippet'
  const canScan = mode === 'paste' ? code.trim().length > 0 : file !== null

  const selected = useMemo(
    () => findings?.find((f) => f.id === selectedId) ?? null,
    [findings, selectedId],
  )

  /**
   * Persist scan metadata + masked findings after a successful scan.
   * Runs only when Supabase is configured; demo mode stays silent (the
   * banner already explains it). Never transmits code or raw secrets.
   */
  function persist(result: Finding[], scanName: string) {
    if (!isSupabaseConfigured) {
      // Demo mode: stay local, but give honest feedback instead of silence.
      toast('Demo mode — scan not saved to history', 'info')
      return
    }
    void saveScan({ name: scanName, filesScanned: 1, findings: result }).then((res) => {
      if (res.ok) {
        toast('Scan saved to history', 'success')
        // Server-side notification engine: only signals the just-saved scan;
        // all content, dedupe and email decisions happen on the server.
        if (res.scanId && result.length > 0) {
          void emitNotification({ eventType: 'secret_leak', scanId: res.scanId })
        }
      } else if (res.reason === 'auth') {
        toast(
          "Sign in to save this to your history.",
          'info',
        )
      } else if (res.reason === 'save') {
        // Show the actual database error instead of a generic failure.
        const detail = (res.detail ?? 'unknown error').slice(0, 160)
        toast(`Scan completed, but saving it to history failed: ${detail}`, 'info')
      }
    })
  }

  const summary = useMemo(() => {
    if (!findings) return null
    const counts = { critical: 0, high: 0, medium: 0, low: 0 }
    for (const f of findings) counts[f.severity]++
    return counts
  }, [findings])

  // ---------------------------------------------------------------- files --
  function handleFiles(files: FileList | null) {
    const f = files?.[0]
    if (!f) return
    setScanError(null)

    if (f.size > MAX_FILE_SIZE) {
      setScanError(`"${f.name}" is larger than 1 MB. Please choose a smaller text file.`)
      return
    }

    const ext = f.name.includes('.') ? f.name.split('.').pop()!.toLowerCase() : ''
    if (!SUPPORTED_EXTENSIONS.includes(ext)) {
      setScanError(
        `Unsupported file type ".${ext || '?'}". Please upload a text-based code file ` +
          `(e.g. .js, .ts, .py, .json, .env, .yaml, .go, .java, .php, .rb, .txt).`,
      )
      return
    }

    // Reject binary files: a text/code file should not contain NUL bytes.
    if (f.type.startsWith('image/') || f.type.startsWith('video/') || f.type.startsWith('audio/') || f.type.startsWith('application/zip')) {
      setScanError(`"${f.name}" looks like a binary file. Only text-based files can be scanned.`)
      return
    }

    setFile(f)
    setFindings(null)
    setSelectedId(null)
  }

  // --------------------------------------------------------------- scan ----
  function onScan() {
    if (scanning) return
    setScanError(null)
    setFindings(null)
    setSelectedId(null)

    if (mode === 'paste') {
      if (!code.trim()) {
        setScanError('Paste some source code before scanning.')
        return
      }
      if (code.length > MAX_FILE_SIZE) {
        setScanError('Pasted code exceeds the 1 MB limit.')
        return
      }
      setScanning(true)
      // Yield a frame so the loading state paints before the (synchronous) scan.
      window.setTimeout(() => {
        try {
          const result = scanSource(code, 'Pasted snippet')
          setFindings(result)
          persist(result, 'Pasted snippet')
        } catch {
          setScanError('Something went wrong while scanning. Please try again.')
        } finally {
          setScanning(false)
        }
      }, 50)
      return
    }

    if (!file) {
      setScanError('Choose a file to scan.')
      return
    }
    setScanning(true)
    file
      .text()
      .then((content) => {
        // Second binary check: NUL bytes in content indicate a binary file.
        if (content.includes('\u0000')) {
          setScanError(`"${file.name}" appears to be a binary file and cannot be scanned.`)
          return
        }
        const result = scanSource(content, file.name)
        setFindings(result)
        persist(result, file.name)
      })
      .catch(() => {
        setScanError(`Could not read "${file.name}". Please try another file.`)
      })
      .finally(() => setScanning(false))
  }

  function resetInput() {
    setFile(null)
    setCode('')
    setFindings(null)
    setSelectedId(null)
    setScanError(null)
    if (fileInput.current) fileInput.current.value = ''
  }

  // ------------------------------------------------------------- render ----
  return (
    <div className="space-y-6">
      <PageHeader
        title="New Scan"
        description="Check your code for exposed credentials and sensitive information."
      />

      <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
        {/* Mode selector */}
        <div className="flex gap-1 border-b border-line p-2">
          <ModeTab
            active={mode === 'paste'}
            onClick={() => setMode('paste')}
            icon={<Code2 className="h-4 w-4" />}
            label="Paste Code"
          />
          <ModeTab
            active={mode === 'upload'}
            onClick={() => setMode('upload')}
            icon={<UploadCloud className="h-4 w-4" />}
            label="Upload File"
          />
        </div>

        <div className="p-5">
          {mode === 'paste' ? (
            <div>
              <div className="mb-3 flex items-center justify-between gap-3">
                <label className="text-sm font-medium text-ink">Source code</label>
                <div className="flex items-center gap-2">
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm text-ink shadow-sm focus-ring"
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l}>{l}</option>
                    ))}
                  </select>
                  {code && (
                    <button
                      onClick={() => setCode('')}
                      className="rounded text-xs font-medium text-ink-muted transition-colors hover:text-ink focus-ring"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-line bg-surface-2">
                <textarea
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder={'// Paste your source code here, e.g.\nconst token = "…"\n// Scanning runs entirely in your browser.'}
                  spellCheck={false}
                  className="block h-[360px] w-full resize-none bg-transparent px-4 py-3.5 font-mono text-[13px] leading-relaxed text-ink placeholder:text-ink-subtle focus:outline-none"
                />
              </div>

              <p className="mt-2.5 flex items-center gap-1.5 text-xs text-ink-muted">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                Your code is processed locally in your browser and never sent anywhere.
              </p>
            </div>
          ) : (
            <div>
              <div
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragging(true)
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragging(false)
                  handleFiles(e.dataTransfer.files)
                }}
                onClick={() => fileInput.current?.click()}
                className={cn(
                  'flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors',
                  dragging
                    ? 'border-brand-400 bg-brand-50/60 dark:bg-brand-500/10'
                    : 'border-line bg-surface-2 hover:border-brand-300 hover:bg-brand-50/40 dark:hover:bg-brand-500/10',
                )}
              >
                <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-brand-50 dark:bg-brand-500/10 text-brand-600">
                  <UploadCloud className="h-5 w-5" />
                </div>
                <p className="text-sm font-medium text-ink">
                  Drag &amp; drop a file here, or click to browse
                </p>
                <p className="mt-1 text-xs text-ink-muted">
                  Supports .js, .ts, .py, .go, .rb, .java, .php, .json, .yml, .env and other
                  text-based code files (max 1 MB).
                </p>
                <input
                  ref={fileInput}
                  type="file"
                  className="hidden"
                  onChange={(e) => handleFiles(e.target.files)}
                />
              </div>

              {file && (
                <div className="mt-3 flex items-center justify-between rounded-lg border border-line bg-surface px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <FileText className="h-4 w-4 shrink-0 text-ink-muted" />
                    <span className="truncate text-sm text-ink">{file.name}</span>
                    <span className="shrink-0 text-xs text-ink-subtle">
                      {(file.size / 1024).toFixed(1)} KB
                    </span>
                  </div>
                  <button
                    onClick={() => {
                      setFile(null)
                      if (fileInput.current) fileInput.current.value = ''
                    }}
                    className="rounded p-1 text-ink-subtle transition-colors hover:bg-surface-2 hover:text-ink focus-ring"
                    aria-label="Remove file"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              )}

              <p className="mt-2.5 flex items-center gap-1.5 text-xs text-ink-muted">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                File contents stay on this device. We never upload your source.
              </p>
            </div>
          )}

          {scanError && (
            <div className="mt-3 flex items-start gap-2.5 rounded-lg border border-rose-200 dark:border-rose-500/20 bg-rose-50 dark:bg-rose-500/10 px-3.5 py-3 text-sm text-rose-800 dark:text-rose-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{scanError}</p>
            </div>
          )}
        </div>

        {/* Action bar */}
        <div className="flex flex-col gap-3 border-t border-line px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-ink-subtle">
            Scanning runs locally. Findings are never stored as raw values.
          </p>
          <div className="flex items-center gap-2">
            {(file || code) && (
              <Button variant="ghost" onClick={resetInput} disabled={scanning}>
                Reset
              </Button>
            )}
            <Button
              leftIcon={
                scanning ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ScanLine className="h-4 w-4" />
                )
              }
              disabled={!canScan || scanning}
              onClick={onScan}
            >
              {scanning ? 'Scanning…' : 'Scan for Secrets'}
            </Button>
          </div>
        </div>
      </div>

      {/* -------------------------------------------------------- results -- */}
      {findings !== null && (
        <div className="space-y-4">
          {/* Summary */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <SummaryTile label="Total findings" value={findings.length} accent />
            <SummaryTile label="Critical" value={summary!.critical} tone="text-rose-700 dark:text-rose-300" />
            <SummaryTile label="High" value={summary!.high} tone="text-orange-700 dark:text-orange-300" />
            <SummaryTile label="Medium" value={summary!.medium} tone="text-amber-700 dark:text-amber-300" />
            <SummaryTile label="Low" value={summary!.low} tone="text-sky-700 dark:text-sky-300" />
          </div>

          {findings.length === 0 ? (
            <div className="flex flex-col items-center rounded-xl border border-line bg-surface px-6 py-14 text-center shadow-card">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                <SearchCheck className="h-6 w-6" />
              </div>
              <p className="text-sm font-semibold text-ink">No potential secrets detected</p>
              <p className="mt-1 max-w-md text-sm text-ink-muted">
                We didn’t find patterns that look like exposed credentials in{' '}
                <span className="font-mono text-[13px] text-ink">{activeFileName}</span>. No scan is
                foolproof — review manually before shipping.
              </p>
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
              <div className="border-b border-line px-5 py-3.5">
                <p className="text-sm font-semibold text-ink">
                  Potential exposed secrets · {activeFileName}
                </p>
                <p className="mt-0.5 text-xs text-ink-muted">
                  Findings are potential exposures, not guaranteed vulnerabilities. Values are
                  masked — the full secret is never shown or stored.
                </p>
              </div>

              <ul className="divide-y divide-line">
                {findings.map((f) => {
                  const active = f.id === selectedId
                  return (
                    <li key={f.id}>
                      <button
                        onClick={() => setSelectedId(active ? null : f.id)}
                        className={cn(
                          'flex w-full flex-col gap-2 px-5 py-3.5 text-left transition-colors focus-ring sm:flex-row sm:items-center sm:gap-4',
                          active ? 'bg-brand-50/50 dark:bg-brand-500/10' : 'hover:bg-surface-2',
                        )}
                      >
                        <div className="flex w-full items-center gap-3 sm:w-auto sm:min-w-[320px]">
                          <SeverityBadge severity={f.severity} />
                          <span className="truncate text-sm font-medium text-ink">
                            {f.category}
                          </span>
                        </div>
                        <div className="flex flex-1 items-center gap-3 text-xs text-ink-muted">
                          <span className="truncate font-mono">{f.fileName ?? '—'}</span>
                          <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono">
                            L{f.lineNumber}
                          </span>
                          <span className="truncate font-mono text-[12.5px] text-ink">
                            {f.maskedValue}
                          </span>
                        </div>
                        <ConfidenceTag confidence={f.confidence} />
                      </button>

                      {active && selected && (
                        <div className="border-t border-line bg-surface-2 px-5 py-4">
                          <div className="flex flex-col gap-4 sm:flex-row sm:gap-6">
                            <div className="flex-1">
                              <p className="text-xs font-semibold uppercase tracking-wide text-ink-subtle">
                                What we found
                              </p>
                              <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">
                                {selected.explanation}
                              </p>
                            </div>
                            <div className="flex-1">
                              <p className="text-xs font-semibold uppercase tracking-wide text-ink-subtle">
                                Recommended fix
                              </p>
                              <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">
                                {selected.remediation}
                              </p>
                            </div>
                          </div>
                          <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line pt-3 text-xs text-ink-subtle">
                            <span>
                              Severity: <span className="font-medium text-ink">{selected.severity}</span>
                            </span>
                            <span>
                              Confidence: <span className="font-medium text-ink">{selected.confidence}</span>
                            </span>
                            <span>
                              Location:{' '}
                              <span className="font-mono text-ink">
                                {selected.fileName ?? '—'}:{selected.lineNumber}
                              </span>
                            </span>
                            <span>
                              Masked value:{' '}
                              <span className="font-mono text-ink">{selected.maskedValue}</span>
                            </span>
                          </div>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function SummaryTile({
  label,
  value,
  tone,
  accent,
}: {
  label: string
  value: number
  tone?: string
  accent?: boolean
}) {
  return (
    <div className="rounded-xl border border-line bg-surface px-4 py-3.5 shadow-card">
      <p className="text-xs font-medium text-ink-muted">{label}</p>
      <p className={cn('mt-1 text-2xl font-semibold tracking-tight', accent ? 'text-ink' : tone)}>
        {value}
      </p>
    </div>
  )
}

function ModeTab({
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
      onClick={onClick}
      className={cn(
        'inline-flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-ring',
        active ? 'bg-surface text-ink shadow-sm ring-1 ring-line' : 'text-ink-muted hover:text-ink',
      )}
    >
      {icon}
      {label}
    </button>
  )
}
