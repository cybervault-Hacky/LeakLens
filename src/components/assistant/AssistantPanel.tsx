import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Loader2, SendHorizontal, Sparkles, Trash2, X } from 'lucide-react'
import { answerQuestion, SUGGESTED_QUESTIONS } from '../../lib/ai/assistantEngine'
import { getAiProviderStatus, sendAiRequest } from '../../lib/ai/gateway'
import { cn } from '../../lib/utils'

const HISTORY_KEY = 'leaklens.assistant.v1'

type MessageSource = 'gemini' | 'groq' | 'knowledge-base'

interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
  at: string
  /** Which source produced an assistant reply. Absent for legacy history. */
  source?: MessageSource
}

type AiState = 'unknown' | 'configured' | 'unconfigured'

const SOURCE_LABEL: Record<MessageSource, string> = {
  gemini: 'Gemini',
  groq: 'Groq',
  'knowledge-base': 'Built-in knowledge base',
}

function gatewayFailureNotice(code: string): string {
  switch (code) {
    case 'rate_limited':
      return 'Rate limit reached — showing a built-in knowledge-base answer instead.'
    case 'auth':
      return 'Your session could not be verified — showing a built-in knowledge-base answer instead.'
    default:
      return 'The AI provider is currently unavailable — showing a built-in knowledge-base answer instead.'
  }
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
 * LeakLens Assistant — live gateway answers when a provider is configured,
 * built-in knowledge-base answers otherwise. Every assistant reply is
 * labelled by its actual source; a gateway failure never silently
 * masquerades as a live answer, and a failed status probe is retried on
 * send instead of locking the panel into fallback mode.
 */
export function AssistantPanel({ onClose }: { onClose?: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadHistory())
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  // 'unknown' until the gateway probe definitively answers: a failed probe
  // must not permanently lock the panel into knowledge-base mode, so sends
  // retry the gateway while the state is unknown.
  const [aiState, setAiState] = useState<AiState>('unknown')
  const [notice, setNotice] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void getAiProviderStatus().then((status) => {
      setAiState((prev) => {
        if (prev !== 'unknown') return prev
        if (status.configured) return 'configured'
        return status.reachable ? 'unconfigured' : 'unknown'
      })
    })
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
    // The gateway is authoritative: try it unless a previous probe (or a
    // gateway `not_configured` reply) proved no provider is configured.
    let reply: string
    let source: MessageSource = 'knowledge-base'
    if (aiState !== 'unconfigured') {
      const result = await sendAiRequest({ feature: 'assistant', prompt: question })
      if (result.ok) {
        reply = result.text
        source = result.provider === 'groq' ? 'groq' : 'gemini'
        setAiState('configured')
        setNotice(null)
      } else if (result.code === 'not_configured') {
        // Definitive: no provider key. Fast path from here on.
        setAiState('unconfigured')
        reply = answerQuestion(question).reply
      } else {
        // Gateway/provider failure — fall back, but say so out loud.
        reply = answerQuestion(question).reply
        setNotice(gatewayFailureNotice(result.code))
      }
    } else {
      reply = answerQuestion(question).reply
    }
    const updated: ChatMessage[] = [
      ...next,
      { role: 'assistant' as const, text: reply, at: new Date().toISOString(), source },
    ]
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
            {aiState === 'configured'
              ? 'AI provider connected'
              : aiState === 'unconfigured'
                ? 'Deterministic assistant — no AI provider configured yet'
                : 'Checking AI provider status…'}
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

      {notice && (
        <p
          role="status"
          className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300"
        >
          {notice}
        </p>
      )}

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
          <div key={`${message.at}-${i}`} className={cn('flex flex-col', message.role === 'user' ? 'items-end' : 'items-start')}>
            <p
              className={cn(
                'max-w-[85%] whitespace-pre-wrap rounded-xl px-3.5 py-2.5 text-sm leading-relaxed',
                message.role === 'user' ? 'bg-brand-600 text-white' : 'border border-line bg-surface-2 text-ink',
              )}
            >
              {message.text}
            </p>
            {message.role === 'assistant' && message.source && (
              <span className="mt-1 px-1 text-[11px] font-medium uppercase tracking-wide text-ink-subtle">
                {SOURCE_LABEL[message.source]}
              </span>
            )}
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
