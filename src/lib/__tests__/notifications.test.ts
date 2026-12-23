/**
 * Notification client library units: preference defaults/mapping, demo-mode
 * contracts, event list mapping, read-marking, emit payload shape (client
 * only ever sends event type + scan id), provider status, relative time.
 *
 * Boundary replaced: src/lib/supabase only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
  supabase: null as unknown,
  invokeResult: { data: null as unknown, error: null as unknown },
  invokeCalls: [] as Array<{ name: string; body: Record<string, unknown> }>,
  authUser: { data: { user: { id: 'user-a', email: 'a@example.com', email_confirmed_at: '2026-01-01T00:00:00Z', user_metadata: { email_verified: true } } }, error: null },
}))

vi.mock('../supabase', () => ({
  get supabase() {
    return mock.supabase
  },
  isSupabaseConfigured: () => mock.supabase !== null,
  ensureUserId: async () => 'user-a',
}))

import {
  DEFAULT_NOTIFICATION_PREFS,
  EVENT_META,
  emitNotification,
  loadAccountEmail,
  loadNotificationPreferences,
  loadNotifications,
  loadProviderStatus,
  markAllNotificationsRead,
  markNotificationRead,
  relativeTime,
  saveNotificationPreferences,
} from '../notifications'

interface BuilderCall {
  table: string
  op: string
  payload?: Record<string, unknown>
  filters: Array<[string, unknown]>
  isFilters: Array<[string, unknown]>
  orderCol?: string
  limitN?: number
}

/** Minimal chainable double recording the shapes the library issues. */
function makeFake(opts: {
  rows?: Record<string, unknown>[]
  selectError?: { message: string } | null
  authUser?: unknown
}) {
  const calls: BuilderCall[] = []
  function builder(table: string) {
    const call: BuilderCall = { table, op: 'select', filters: [], isFilters: [] }
    calls.push(call)
    const api: Record<string, unknown> = {
      select: () => api,
      insert: (row: Record<string, unknown>) => {
        call.op = 'insert'
        call.payload = row
        return api
      },
      upsert: (row: Record<string, unknown>) => {
        call.op = 'upsert'
        call.payload = row
        return api
      },
      update: (row: Record<string, unknown>) => {
        call.op = 'update'
        call.payload = row
        return api
      },
      eq: (col: string, val: unknown) => {
        call.filters.push([col, val])
        return api
      },
      is: (col: string, val: unknown) => {
        call.isFilters.push([col, val])
        return api
      },
      order: (col: string) => {
        call.orderCol = col
        return api
      },
      limit: (n: number) => {
        call.limitN = n
        return api
      },
      then: (
        onOk?: (v: unknown) => unknown,
        onErr?: (e: unknown) => unknown,
      ) =>
        Promise.resolve(
          opts.selectError
            ? { data: null, error: opts.selectError }
            : { data: opts.rows ?? [], error: null, count: (opts.rows ?? []).length },
        ).then(onOk, onErr),
    }
    return api
  }
  return {
    calls,
    client: {
      from: builder,
      auth: {
        getUser: async () => opts.authUser ?? { data: { user: null }, error: null },
      },
      functions: {
        invoke: async (name: string, opts2: { body: Record<string, unknown> }) => {
          mock.invokeCalls.push({ name, body: opts2.body })
          return mock.invokeResult
        },
      },
    },
  }
}

beforeEach(() => {
  mock.supabase = null
  mock.invokeResult = { data: null, error: null }
  mock.invokeCalls.length = 0
  mock.authUser = {
    data: {
      user: {
        id: 'user-a',
        email: 'a@example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
        user_metadata: { email_verified: true },
      },
    },
    error: null,
  }
})

describe('preference defaults', () => {
  it('matches the documented product defaults', () => {
    expect(DEFAULT_NOTIFICATION_PREFS).toEqual({
      email_enabled: true,
      critical_alerts: true,
      high_alerts: false,
      secret_alerts: true,
      website_scan_completion: true,
      scheduled_scan_failure: true,
      scheduled_scan_success: false,
      posture_alerts: true,
      weekly_summary: false,
    })
  })

  it('maps every stored row through defaults for missing keys', async () => {
    const fake = makeFake({
      rows: [{ user_id: 'user-a', high_alerts: true }],
    })
    mock.supabase = fake.client
    const result = await loadNotificationPreferences()
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.prefs.high_alerts).toBe(true)
      expect(result.prefs.critical_alerts).toBe(true)
      expect(result.prefs.weekly_summary).toBe(false)
    }
  })

  it('returns defaults when no preference row exists yet', async () => {
    const fake = makeFake({ rows: [] })
    mock.supabase = fake.client
    const result = await loadNotificationPreferences()
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.prefs).toEqual(DEFAULT_NOTIFICATION_PREFS)
  })

  it('reports demo mode without a client', async () => {
    const result = await loadNotificationPreferences()
    expect(result).toEqual({ ok: false, reason: 'demo', isDemo: true })
  })

  it('surfaces load errors without throwing', async () => {
    const fake = makeFake({ selectError: { message: 'boom' } })
    mock.supabase = fake.client
    const result = await loadNotificationPreferences()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('load')
  })
})

describe('saveNotificationPreferences', () => {
  it('upserts the full preference row for the session user', async () => {
    const fake = makeFake({ rows: [], authUser: mock.authUser })
    mock.supabase = fake.client
    const result = await saveNotificationPreferences({
      ...DEFAULT_NOTIFICATION_PREFS,
      weekly_summary: true,
    })
    expect(result.ok).toBe(true)
    const upsert = fake.calls.find((c) => c.op === 'upsert')
    expect(upsert?.table).toBe('notification_preferences')
    expect(upsert?.payload?.user_id).toBe('user-a')
    expect(upsert?.payload?.weekly_summary).toBe(true)
    // Never any credential material in the payload.
    expect(Object.keys(upsert?.payload ?? {})).not.toContain('api_key')
  })

  it('fails honestly without a session', async () => {
    const fake = makeFake({ rows: [], authUser: { data: { user: null }, error: null } })
    mock.supabase = fake.client
    const result = await saveNotificationPreferences(DEFAULT_NOTIFICATION_PREFS)
    expect(result).toEqual({ ok: false, reason: 'auth', detail: 'no session' })
  })

  it('reports demo mode without a client', async () => {
    const result = await saveNotificationPreferences(DEFAULT_NOTIFICATION_PREFS)
    expect(result).toEqual({ ok: false, reason: 'demo' })
  })
})

describe('loadNotifications', () => {
  it('maps rows and counts unread', async () => {
    const fake = makeFake({
      rows: [
        {
          id: 'e1',
          event_type: 'critical_finding',
          title: '1 new critical finding',
          summary: 'HSTS missing',
          severity: 'critical',
          related_kind: 'website',
          related_scan_id: 'scan-1',
          email_status: 'provider_not_configured',
          read_at: null,
          created_at: '2026-12-23T10:00:00Z',
        },
        {
          id: 'e2',
          event_type: 'weekly_summary',
          title: 'Weekly summary',
          summary: '3 scans',
          severity: 'info',
          related_kind: null,
          related_scan_id: null,
          email_status: 'accepted',
          read_at: '2026-12-23T11:00:00Z',
          created_at: '2026-12-22T10:00:00Z',
        },
      ],
    })
    mock.supabase = fake.client
    const result = await loadNotifications()
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.items).toHaveLength(2)
      expect(result.unread).toBe(1)
      expect(result.items[0].read).toBe(false)
      expect(result.items[1].read).toBe(true)
      expect(result.items[0].eventType).toBe('critical_finding')
    }
    const list = fake.calls[0]
    expect(list.table).toBe('notification_events')
    expect(list.orderCol).toBe('created_at')
    expect(list.limitN).toBe(25)
  })

  it('reports demo mode without a client', async () => {
    const result = await loadNotifications()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('demo')
  })
})

describe('mark read', () => {
  it('marks a single event read via read_at only', async () => {
    const fake = makeFake({ rows: [] })
    mock.supabase = fake.client
    const result = await markNotificationRead('e1')
    expect(result.ok).toBe(true)
    const update = fake.calls.find((c) => c.op === 'update')
    expect(update?.table).toBe('notification_events')
    expect(Object.keys(update?.payload ?? {})).toEqual(['read_at'])
    expect(update?.filters).toEqual([['id', 'e1']])
    expect(update?.isFilters).toEqual([['read_at', null]])
  })

  it('marks every unread event read', async () => {
    const fake = makeFake({ rows: [] })
    mock.supabase = fake.client
    const result = await markAllNotificationsRead()
    expect(result.ok).toBe(true)
    const update = fake.calls.find((c) => c.op === 'update')
    expect(update?.filters).toEqual([])
    expect(update?.isFilters).toEqual([['read_at', null]])
  })

  it('never throws when the client is absent', async () => {
    expect((await markNotificationRead('x')).ok).toBe(false)
    expect((await markAllNotificationsRead()).ok).toBe(false)
  })
})

describe('emitNotification (browser → engine contract)', () => {
  it('sends ONLY action/event_type/related_scan_id — no content, no recipient', async () => {
    mock.supabase = makeFake({ rows: [] }).client
    mock.invokeResult = { data: { ok: true, status: 'created' }, error: null }
    const result = await emitNotification({
      eventType: 'website_scan_completed',
      scanId: 'df653a3d-abff-429b-8128-4ae9033667f4',
    })
    expect(result).toEqual({ ok: true, status: 'created' })
    expect(mock.invokeCalls).toHaveLength(1)
    expect(mock.invokeCalls[0].name).toBe('notifications')
    expect(mock.invokeCalls[0].body).toEqual({
      action: 'ingest',
      event_type: 'website_scan_completed',
      related_scan_id: 'df653a3d-abff-429b-8128-4ae9033667f4',
    })
    const keys = Object.keys(mock.invokeCalls[0].body)
    expect(keys).not.toContain('email')
    expect(keys).not.toContain('title')
    expect(keys).not.toContain('severity')
  })

  it('passes through duplicate status from the engine', async () => {
    mock.supabase = makeFake({ rows: [] }).client
    mock.invokeResult = { data: { ok: true, status: 'duplicate' }, error: null }
    const result = await emitNotification({ eventType: 'secret_leak', scanId: 'a'.repeat(36) })
    expect(result).toEqual({ ok: true, status: 'duplicate' })
  })

  it('never throws on engine failure', async () => {
    mock.supabase = makeFake({ rows: [] }).client
    mock.invokeResult = { data: null, error: { message: 'offline' } }
    const result = await emitNotification({ eventType: 'secret_leak', scanId: 'b'.repeat(36) })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('unavailable')
  })

  it('resolves to demo without a client', async () => {
    const result = await emitNotification({ eventType: 'secret_leak', scanId: 'c'.repeat(36) })
    expect(result).toEqual({ ok: false, reason: 'demo' })
  })
})

describe('provider status + account email', () => {
  it('returns the boolean flag only', async () => {
    mock.supabase = makeFake({ rows: [] }).client
    mock.invokeResult = { data: { ok: true, provider_configured: false }, error: null }
    expect(await loadProviderStatus()).toEqual({ ok: true, providerConfigured: false })
    mock.invokeResult = { data: { ok: true, provider_configured: true }, error: null }
    expect(await loadProviderStatus()).toEqual({ ok: true, providerConfigured: true })
  })

  it('never exposes secret material through status', async () => {
    mock.supabase = makeFake({ rows: [] }).client
    mock.invokeResult = { data: { ok: true, provider_configured: true }, error: null }
    const status = await loadProviderStatus()
    expect(JSON.stringify(status)).not.toMatch(/api|key|secret|token/i)
  })

  it('degrades to not-configured when the call fails', async () => {
    mock.supabase = makeFake({ rows: [] }).client
    mock.invokeResult = { data: null, error: { message: 'x' } }
    expect(await loadProviderStatus()).toEqual({ ok: false, providerConfigured: false })
  })

  it('reads the account email from auth, with verification', async () => {
    const fake = makeFake({ rows: [], authUser: mock.authUser })
    mock.supabase = fake.client
    expect(await loadAccountEmail()).toEqual({
      email: 'a@example.com',
      verified: true,
      isDemo: false,
    })
  })

  it('reports demo without a client', async () => {
    expect(await loadAccountEmail()).toEqual({ email: null, verified: false, isDemo: true })
  })
})

describe('helpers', () => {
  it('maps every event type to a route', () => {
    const types = [
      'critical_finding',
      'high_finding',
      'secret_leak',
      'website_scan_completed',
      'scheduled_scan_failed',
      'scheduled_scan_completed',
      'posture_change',
      'weekly_summary',
    ]
    for (const t of types) {
      expect(EVENT_META[t as keyof typeof EVENT_META]?.path).toMatch(/^\//)
    }
  })

  it('formats relative time buckets', () => {
    const now = Date.parse('2026-12-23T12:00:00Z')
    expect(relativeTime('2026-12-23T11:59:30Z', now)).toBe('just now')
    expect(relativeTime('2026-12-23T11:57:00Z', now)).toBe('3m ago')
    expect(relativeTime('2026-12-23T09:00:00Z', now)).toBe('3h ago')
    expect(relativeTime('2026-12-21T12:00:00Z', now)).toBe('2d ago')
    expect(relativeTime('not-a-date', now)).toBe('')
  })
})
