import { useState, type FormEvent } from 'react'
import { AlertTriangle, Link2, Loader2, Mail, MessageSquare, ShieldCheck } from 'lucide-react'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { TextField } from '../components/ui/TextField'
import { useAuth } from '../lib/AuthContext'
import { supabase } from '../lib/supabase'
import { analyzeEmail, analyzeLinkExplanation, analyzeMessage, analyzeUrl, RISK_LABEL, type ScamAnalysis } from '../lib/scamChecker'
import { cn } from '../lib/utils'

type Mode = 'url' | 'message' | 'email' | 'link'

const MODES: Array<{ id: Mode; label: string; icon: typeof Link2; hint: string; placeholder: string }> = [
  { id: 'url', label: 'Website URL', icon: Link2, hint: 'Paste a URL you were sent and want to check.', placeholder: 'https://example.com/login' },
  { id: 'message', label: 'Suspicious message', icon: MessageSquare, hint: 'Paste a text, SMS, WhatsApp or social message.', placeholder: 'Dear customer, your account will be closed…' },
  { id: 'email', label: 'Email text', icon: Mail, hint: 'Paste the email text, including From / Reply-To lines if you have them.', placeholder: 'From: …\nReply-To: …\n\n…' },
  { id: 'link', label: 'Explain a link', icon: ShieldCheck, hint: 'See exactly how the address is structured and who really owns it.', placeholder: 'https://…' },
]

const RISK_STYLES: Record<ScamAnalysis['riskLevel'], string> = {
  low: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20',
  medium: 'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20',
  high: 'bg-orange-50 text-orange-700 ring-orange-600/20 dark:bg-orange-500/10 dark:text-orange-300 dark:ring-orange-400/20',
  critical: 'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/20',
}

export function ScamChecker() {
  const { user } = useAuth()
  const [mode, setMode] = useState<Mode>('url')
  const [input, setInput] = useState('')
  const [result, setResult] = useState<ScamAnalysis | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [redirectInfo, setRedirectInfo] = useState<string | null>(null)
  const [redirectBusy, setRedirectBusy] = useState(false)

  const active = MODES.find((m) => m.id === mode)!

  function onCheck(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setRedirectInfo(null)
    if (!input.trim()) {
      setError('Paste something to check first.')
      return
    }
    setResult(
      mode === 'url' ? analyzeUrl(input) : mode === 'message' ? analyzeMessage(input) : mode === 'email' ? analyzeEmail(input) : analyzeLinkExplanation(input),
    )
  }

  async function checkRedirects() {
    if (!supabase) {
      setRedirectInfo('Sign in to use the server-side redirect check. The rule-based analysis above works without an account.')
      return
    }
    setRedirectBusy(true)
    setRedirectInfo(null)
    try {
      const { data, error: invokeError } = await supabase.functions.invoke('scam-url-check', { body: { url: input.trim() } })
      if (invokeError || !data) {
        setRedirectInfo('The server-side redirect check is not available yet (the edge function is not deployed). The rule-based analysis above still applies.')
        return
      }
      const payload = data as { ok?: boolean; error?: string; hops?: Array<{ from: string; to: string }> }
      if (!payload.ok) {
        setRedirectInfo(payload.error ?? 'The redirect check could not complete.')
        return
      }
      setRedirectInfo(
        payload.hops && payload.hops.length > 0
          ? `Server check: followed ${payload.hops.length} redirect(s): ${payload.hops.map((h) => `${h.from} → ${h.to}`).join(' · ')}`
          : 'Server check: no redirects were followed.',
      )
    } finally {
      setRedirectBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Scam & Phishing Checker"
        description="Rule-based analysis for ordinary users — not AI, and never a guarantee that something is safe."
      />

      <Card className="p-5 sm:p-6">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Checker mode">
          {MODES.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={mode === id}
              onClick={() => { setMode(id); setResult(null); setError(null); setRedirectInfo(null) }}
              className={cn(
                'inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-ring',
                mode === id ? 'bg-brand-600 text-white' : 'border border-line bg-surface text-ink-muted hover:bg-surface-2 hover:text-ink',
              )}
            >
              <Icon className="h-4 w-4" /> {label}
            </button>
          ))}
        </div>

        <form onSubmit={onCheck} className="mt-5 space-y-4">
          {mode === 'url' || mode === 'link' ? (
            <TextField label="URL to check" type="url" value={input} onChange={(e) => setInput(e.target.value)} placeholder={active.placeholder} hint={active.hint} />
          ) : (
            <div>
              <label htmlFor="scam-text" className="block text-sm font-medium text-ink">{mode === 'email' ? 'Email text' : 'Message text'}</label>
              <textarea
                id="scam-text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={active.placeholder}
                rows={7}
                className="mt-1.5 block w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm placeholder:text-ink-subtle focus-ring"
              />
              <p className="mt-1.5 text-xs text-ink-muted">{active.hint} Do not paste passwords or one-time codes — they are never needed for a check.</p>
            </div>
          )}
          {error && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="lg">
              <ShieldCheck className="h-4 w-4" /> Check now
            </Button>
            {(mode === 'url' || mode === 'link') && result && (
              <Button type="button" variant="secondary" onClick={checkRedirects} disabled={redirectBusy}>
                {redirectBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                Check redirects (server)
              </Button>
            )}
          </div>
          {redirectInfo && <p role="status" className="text-sm text-ink-muted">{redirectInfo}</p>}
        </form>
      </Card>

      {result && (
        <Card className="p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-3">
            <span className={cn('inline-flex items-center rounded-full px-3 py-1 text-sm font-semibold ring-1 ring-inset', RISK_STYLES[result.riskLevel])}>
              <AlertTriangle className="mr-1.5 h-4 w-4" /> {RISK_LABEL[result.riskLevel]}
            </span>
            <span className="text-sm text-ink-muted">Score {result.score}/100 · rule-based, not AI</span>
            {result.normalizedUrl && <span className="truncate text-sm text-ink-subtle">{result.normalizedUrl}</span>}
          </div>

          {result.signals.length === 0 ? (
            <p className="mt-4 text-sm text-ink-muted">No warning signs were detected by the rules above. That does <strong>not</strong> prove this is safe.</p>
          ) : (
            <ul className="mt-4 space-y-3">
              {result.signals.map((signal) => (
                <li key={signal.id} className="rounded-lg border border-line bg-surface-2 p-4">
                  <p className="text-sm font-medium text-ink">{signal.label}</p>
                  <p className="mt-1 text-sm text-ink-muted">{signal.detail}</p>
                </li>
              ))}
            </ul>
          )}

          <h3 className="mt-6 text-sm font-semibold text-ink">Recommended next steps</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-muted">
            {result.nextSteps.map((step) => <li key={step}>{step}</li>)}
          </ul>

          <h3 className="mt-6 text-sm font-semibold text-ink">Limitations</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-muted">
            {result.limitations.map((limit) => <li key={limit}>{limit}</li>)}
          </ul>
          {!user && (
            <p className="mt-4 text-sm text-ink-muted">Tip: sign in for the server-side redirect check and to keep your checks in one place.</p>
          )}
        </Card>
      )}
    </div>
  )
}
