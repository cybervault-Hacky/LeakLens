import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Loader2, SendHorizontal, Sparkles, Trash2, X } from 'lucide-react'
import { answerQuestion, SUGGESTED_QUESTIONS } from '../../lib/ai/assistantEngine'
import { getAiProviderStatus, sendAiRequest } from '../../lib/ai/gateway'
import { cn } from '../../lib/utils'

const HISTORY_KEY = 'leaklens.assistant.v1'

interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
  at: string
}

function loadHistory(): ChatMessage[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(HISTORY_KEY) ?? '[]') as unknown
    return Array.isArray(parsed) ? (parsed as ChatMessage[]).slice(-30) : []
  } catch {
    return []
  }
}

function saveHistory(messages: ChatMessage[]) {
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(messages.slice(-30)))
  } catch {
    // history is best-effort
  }
}

/**
 * LeakLens Assistant — deterministic knowledge-base answers today.
 * The banner always states the real status; when a provider is configured
 * the gateway path is tried first and falls back to the knowledge base
 * instead of pretending an AI reply was generated.
 */
export function AssistantPanel({ onClose }: { onClose?: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadHistory())
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [aiConfigured, setAiConfigured] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void getAiProviderStatus().then((status) => setAiConfigured(status.configured))
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    // Guarded: scrollTo is not implemented in every DOM (jsdom, some
    // embedded WebViews) — fall back to direct scrollTop assignment.
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    } else {
      el.scrollTop = el.scrollHeight
    }
  }, [messages, busy])

  async function ask(raw: string) {
    const question = raw.trim()
    if (!question || busy) return
    const next: ChatMessage[] = [...messages, { role: 'user', text: question, at: new Date().toISOString() }]
    setMessages(next)
    saveHistory(next)
    setDraft('')
    setBusy(true)
    let reply = answerQuestion(question).reply
    if (aiConfigured) {
      const result = await sendAiRequest({ feature: 'assistant', prompt: question })
      if (result.ok) reply = result.text
    }
    const updated: ChatMessage[] = [...next, { role: 'assistant' as const, text: reply, at: new Date().toISOString() }]
    setMessages(updated)
    saveHistory(updated)
    setBusy(false)
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    void ask(draft)
  }

  return (
    <div className="flex h-full flex-col bg-surface" role="dialog" aria-label="LeakLens assistant">
      <header className="flex items-center gap-2.5 border-b border-line px-4 py-3">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-300">
          <Sparkles className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">LeakLens Assistant</p>
          <p className="truncate text-xs text-ink-subtle">
            {aiConfigured ? 'AI provider connected' : 'Deterministic assistant — no AI provider configured yet'}
          </p>
        </div>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={() => {
              if (!window.confirm('Clear your assistant chat history? This only removes locally stored messages — it does not affect your scans, reports, or settings.')) return
              setMessages([])
              try {
                window.localStorage.removeItem(HISTORY_KEY)
              } catch {
                // clearing is best-effort
              }
            }}
            aria-label="Clear chat history"
            title="Clear chat history"
            className="rounded-lg p-2 text-ink-subtle hover:bg-surface-2 hover:text-ink focus-ring"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close assistant" className="rounded-lg p-2 text-ink-subtle hover:bg-surface-2 hover:text-ink focus-ring">
            <X className="h-4 w-4" />
          </button>
        )}
      </header>

      <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
        {messages.length === 0 && (
          <div>
            <p className="text-sm text-ink-muted">
              I answer from verified LeakLens documentation — features, findings, safety tips and
              navigation. Ask away:
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {SUGGESTED_QUESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => void ask(q)}
                  className="rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-2 hover:text-ink focus-ring"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((message, i) => (
          <div key={`${message.at}-${i}`} className={cn('flex', message.role === 'user' ? 'justify-end' : 'justify-start')}>
            <p
              className={cn(
                'max-w-[85%] whitespace-pre-wrap rounded-xl px-3.5 py-2.5 text-sm leading-relaxed',
                message.role === 'user' ? 'bg-brand-600 text-white' : 'border border-line bg-surface-2 text-ink',
              )}
            >
              {message.text}
            </p>
          </div>
        ))}
        {busy && (
          <p className="flex items-center gap-2 text-sm text-ink-muted" role="status">
            <Loader2 className="h-4 w-4 animate-spin" /> Thinking…
          </p>
        )}
      </div>

      <form onSubmit={onSubmit} className="flex items-center gap-2 border-t border-line px-3 py-3">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Ask about LeakLens…"
          aria-label="Ask the assistant"
          className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-subtle focus-ring"
        />
        <button type="submit" disabled={busy || !draft.trim()} aria-label="Send message" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white hover:bg-brand-700 focus-ring disabled:opacity-50">
          <SendHorizontal className="h-4 w-4" />
        </button>
      </form>
    </div>
  )
}
