import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bell, CheckCheck, Inbox } from 'lucide-react'
import { cn } from '../../lib/utils'
import {
  EVENT_META,
  loadNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  relativeTime,
  type NotificationItem,
} from '../../lib/notifications'

type PanelState =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'ready'; items: NotificationItem[]; unread: number }
  | { phase: 'error'; message: string }
  | { phase: 'demo' }

const SEVERITY_DOT: Record<string, string> = {
  critical: 'bg-red-500',
  high: 'bg-orange-500',
  medium: 'bg-amber-500',
  low: 'bg-brand-500',
  info: 'bg-emerald-500',
}

/**
 * Notification bell + centre. One shared `notification_events` row drives
 * both the in-app list and the email channel — this panel is the in-app
 * channel. Loads lazily on open (never blocks first paint), marks read on
 * click, and navigates to the related page.
 */
export function NotificationBell({ className }: { className?: string }) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<PanelState>({ phase: 'idle' })
  const wrapRef = useRef<HTMLDivElement>(null)

  const refresh = useCallback(async () => {
    setState({ phase: 'loading' })
    const result = await loadNotifications()
    if (!result.ok) {
      if (result.reason === 'demo') setState({ phase: 'demo' })
      else setState({ phase: 'error', message: "Couldn't load notifications." })
      return
    }
    setState({
      phase: 'ready',
      items: result.items,
      unread: result.unread,
    })
  }, [])

  useEffect(() => {
    if (!open) return
    void refresh()
  }, [open, refresh])

  useEffect(() => {
    if (!open) return
    function onDocClick(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const unread = state.phase === 'ready' ? state.unread : 0

  async function openItem(item: NotificationItem) {
    if (!item.read) {
      await markNotificationRead(item.id)
    }
    const meta = EVENT_META[item.eventType] ?? { path: '/', label: 'Notification' }
    setOpen(false)
    navigate(meta.path)
    if (state.phase === 'ready') {
      setState({
        ...state,
        items: state.items.map((i) => (i.id === item.id ? { ...i, read: true } : i)),
        unread: state.items.filter((i) => !i.read && i.id !== item.id).length,
      })
    }
  }

  async function markAll() {
    await markAllNotificationsRead()
    if (state.phase === 'ready') {
      setState({
        ...state,
        items: state.items.map((i) => ({ ...i, read: true })),
        unread: 0,
      })
    }
  }

  return (
    <div ref={wrapRef} className={cn('relative', className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={unread > 0 ? `Notifications (${unread} unread)` : 'Notifications'}
        aria-expanded={open}
        className="relative rounded-lg p-2 text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink focus-ring"
      >
        <Bell className="h-5 w-5" aria-hidden="true" />
        {unread > 0 && (
          <span
            className="absolute right-1 top-1 h-2 w-2 rounded-full bg-red-500 ring-2 ring-white"
            aria-hidden="true"
          />
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notification centre"
          className="absolute right-0 top-full z-50 mt-2 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-line bg-surface shadow-card-hover"
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <p className="text-sm font-semibold text-ink">Notifications</p>
            {state.phase === 'ready' && state.unread > 0 && (
              <button
                type="button"
                onClick={() => void markAll()}
                className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-brand-700 dark:text-brand-300 transition-colors hover:bg-brand-50 dark:hover:bg-brand-500/10 focus-ring"
              >
                <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Mark all read
              </button>
            )}
          </div>

          <div className="max-h-[22rem] overflow-y-auto">
            {state.phase === 'loading' && (
              <p className="px-4 py-6 text-center text-sm text-ink-muted">Loading…</p>
            )}

            {state.phase === 'demo' && (
              <p className="px-4 py-6 text-center text-sm text-ink-muted">
                Demo mode — connect Supabase to see notifications.
              </p>
            )}

            {state.phase === 'error' && (
              <p className="px-4 py-6 text-center text-sm text-ink-muted" role="alert">
                {state.message}
              </p>
            )}

            {state.phase === 'ready' && state.items.length === 0 && (
              <div className="flex flex-col items-center px-4 py-8 text-center">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-canvas text-ink-subtle">
                  <Inbox className="h-5 w-5" aria-hidden="true" />
                </span>
                <p className="mt-3 text-sm font-medium text-ink">You're all caught up</p>
                <p className="mt-1 text-xs text-ink-muted">
                  Security alerts and scan updates will appear here.
                </p>
              </div>
            )}

            {state.phase === 'ready' &&
              state.items.map((item) => {
                const meta = EVENT_META[item.eventType] ?? { label: item.eventType }
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void openItem(item)}
                    className={cn(
                      'flex w-full items-start gap-3 border-b border-line px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-surface-2 focus-ring',
                      !item.read && 'bg-brand-50 dark:bg-brand-500/10',
                    )}
                  >
                    <span
                      className={cn(
                        'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                        SEVERITY_DOT[item.severity ?? 'info'] ?? SEVERITY_DOT.info,
                        item.read && 'opacity-30',
                      )}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span
                          className={cn(
                            'truncate text-sm',
                            item.read ? 'text-ink-muted' : 'font-medium text-ink',
                          )}
                        >
                          {item.title}
                        </span>
                        <span className="shrink-0 text-[11px] text-ink-subtle">
                          {relativeTime(item.createdAt)}
                        </span>
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-ink-muted">
                        {meta.label} · {item.summary}
                      </span>
                      {!item.read && (
                        <span className="sr-only">Unread</span>
                      )}
                    </span>
                  </button>
                )
              })}
          </div>

          {state.phase === 'ready' && state.items.length > 0 && (
            <div className="border-t border-line bg-canvas px-4 py-2.5 text-center">
              <p className="text-[11px] text-ink-subtle">
                Emails follow your notification preferences in Settings.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
