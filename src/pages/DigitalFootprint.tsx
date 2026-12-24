import { useEffect, useState, type FormEvent } from 'react'
import { CheckCircle2, Eye, Trash2 } from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { TextField } from '../components/ui/TextField'
import { useToast } from '../components/ui/Toast'
import { analyzePublicUrl, footprintExposureLevel, FOOTPRINT_CHECKLIST } from '../lib/footprint'
import {
  deleteFootprintCheck,
  loadFootprintHistory,
  saveFootprintCheck,
  type FootprintHistoryItem,
} from '../lib/footprintPersistence'
import { cn } from '../lib/utils'

export function DigitalFootprint() {
  const toast = useToast()
  const [url, setUrl] = useState('')
  const [consent, setConsent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [analysis, setAnalysis] = useState<ReturnType<typeof analyzePublicUrl>>(null)
  const [history, setHistory] = useState<FootprintHistoryItem[]>([])
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void loadFootprintHistory().then((result) => {
      if (result.ok && result.data) setHistory(result.data)
    })
  }, [])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!consent) {
      setError('Please confirm consent before analysing a link.')
      return
    }
    const result = analyzePublicUrl(url)
    if (!result) {
      setError('Enter a valid http:// or https:// URL.')
      return
    }
    setAnalysis(result)
    setBusy(true)
    const saved = await saveFootprintCheck(result, footprintExposureLevel(result.signals))
    setBusy(false)
    if (saved.ok) {
      toast('Check saved to your history', 'success')
      void loadFootprintHistory().then((r) => { if (r.ok && r.data) setHistory(r.data) })
    } else if (saved.reason === 'demo') {
      toast('Demo mode — check shown locally, not saved', 'info')
    } else {
      toast(`Check shown, but saving failed: ${saved.detail ?? 'unknown error'}`, 'info')
    }
  }

  async function onDelete(id: string) {
    const result = await deleteFootprintCheck(id)
    if (result.ok) {
      setHistory((items) => items.filter((item) => item.id !== id))
      toast('Check removed from history', 'success')
    }
  }

  const level = analysis ? footprintExposureLevel(analysis.signals) : null

  return (
    <div className="space-y-6">
      <PageHeader
        title="Digital Footprint Checker"
        description="See what a public link itself reveals about you. Consent is required — and nothing is scraped or fetched."
      />

      <Card className="p-5 sm:p-6">
        <form onSubmit={onSubmit} className="space-y-4">
          <TextField
            label="Public URL to review"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/profile/you"
            hint="Only links you control or have rights to review. No private accounts."
          />
          <label className="flex items-start gap-3 text-sm text-ink-muted">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-line-strong accent-brand-600" />
            <span>I confirm this is a public link I am allowed to review, and I understand this checks only the link itself — not the page behind it, breach databases, or other people’s information.</span>
          </label>
          {error && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{error}</p>}
          <Button type="submit" disabled={busy} leftIcon={<Eye className="h-4 w-4" />}>
            {busy ? 'Analysing…' : 'Analyse public link'}
          </Button>
        </form>
      </Card>

      {analysis && (
        <Card className="p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-3">
            <span className={cn(
              'inline-flex rounded-full px-3 py-1 text-sm font-semibold ring-1 ring-inset',
              level === 'high' ? 'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/20'
                : level === 'medium' ? 'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20'
                  : 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20',
            )}>
              {level === 'high' ? 'Higher exposure in this link' : level === 'medium' ? 'Some exposure in this link' : 'No exposure indicators in this link'}
            </span>
            <span className="truncate text-sm text-ink-subtle">{analysis.url}</span>
          </div>

          {analysis.signals.length === 0 ? (
            <p className="mt-4 text-sm text-ink-muted">No exposure indicators were found in the link itself. Still review the linked page’s privacy settings.</p>
          ) : (
            <ul className="mt-4 space-y-3">
              {analysis.signals.map((signal) => (
                <li key={signal.id} className="rounded-lg border border-line bg-surface-2 p-4">
                  <p className="text-sm font-medium text-ink">{signal.label}</p>
                  <p className="mt-1 text-sm text-ink-muted">{signal.detail}</p>
                </li>
              ))}
            </ul>
          )}

          <h3 className="mt-6 text-sm font-semibold text-ink">What was checked</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-muted">
            {analysis.checked.map((item) => <li key={item}>{item}</li>)}
          </ul>
          <h3 className="mt-4 text-sm font-semibold text-ink">What was <em>not</em> checked</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-muted">
            {analysis.notChecked.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </Card>
      )}

      <Card className="p-5 sm:p-6">
        <h2 className="text-sm font-semibold text-ink">Privacy improvement checklist</h2>
        <ul className="mt-4 space-y-2">
          {FOOTPRINT_CHECKLIST.map((item) => (
            <li key={item} className="flex items-start gap-2.5 text-sm text-ink-muted">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              {item}
            </li>
          ))}
        </ul>
      </Card>

      <Card className="p-5 sm:p-6">
        <h2 className="text-sm font-semibold text-ink">Your check history</h2>
        {history.length === 0 ? (
          <p className="mt-3 text-sm text-ink-muted">No saved checks yet. Your history is private to your account and you can delete entries any time.</p>
        ) : (
          <ul className="mt-4 space-y-2">
            {history.map((item) => (
              <li key={item.id} className="flex items-center gap-3 rounded-lg border border-line bg-surface-2 px-4 py-3 text-sm">
                <span className="min-w-0 flex-1 truncate text-ink">{item.url}</span>
                <span className="shrink-0 text-xs capitalize text-ink-subtle">{item.exposureLevel} · {item.signalCount} signals</span>
                <span className="hidden shrink-0 text-xs text-ink-subtle sm:inline">{new Date(item.createdAt).toLocaleDateString()}</span>
                <button type="button" aria-label="Delete check" onClick={() => onDelete(item.id)} className="rounded p-1 text-ink-subtle hover:text-rose-600 focus-ring">
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}
