import { supabase, isSupabaseConfigured } from './supabase'

/**
 * Notification centre + preferences (client side).
 *
 * Contract:
 *  - Emails are NEVER sent from here — the browser only asks the server-side
 *    engine to evaluate a just-saved scan (`emitNotification`); the engine
 *    re-derives every fact from the database, applies the user's preference
 *    rows, and talks to the provider.
 *  - All reads/writes go through RLS-scoped PostgREST (own rows only).
 *  - Every function resolves to a typed result — never throws to callers.
 *    Demo mode (`supabase === null`) resolves to honest typed reasons.
 */

export type NotificationEventType =
  | 'critical_finding'
  | 'high_finding'
  | 'secret_leak'
  | 'website_scan_completed'
  | 'scheduled_scan_failed'
  | 'scheduled_scan_completed'
  | 'posture_change'
  | 'weekly_summary'

export interface NotificationPrefs {
  email_enabled: boolean
  critical_alerts: boolean
  high_alerts: boolean
  secret_alerts: boolean
  website_scan_completion: boolean
  scheduled_scan_failure: boolean
  scheduled_scan_success: boolean
  posture_alerts: boolean
  weekly_summary: boolean
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  email_enabled: true,
  critical_alerts: true,
  high_alerts: false,
  secret_alerts: true,
  website_scan_completion: true,
  scheduled_scan_failure: true,
  scheduled_scan_success: false,
  posture_alerts: true,
  weekly_summary: false,
}

export interface NotificationItem {
  id: string
  eventType: NotificationEventType
  title: string
  summary: string
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info' | null
  relatedKind: 'website' | 'secret' | 'scheduled' | null
  relatedScanId: string | null
  emailStatus: string | null
  read: boolean
  createdAt: string
}

export const EVENT_META: Record<
  NotificationEventType,
  { label: string; path: string }
> = {
  critical_finding: { label: 'Critical finding', path: '/findings' },
  high_finding: { label: 'High severity finding', path: '/findings' },
  secret_leak: { label: 'Secret leak detected', path: '/findings' },
  website_scan_completed: { label: 'Website scan completed', path: '/website' },
  scheduled_scan_failed: { label: 'Scheduled scan failed', path: '/scheduled-scans' },
  scheduled_scan_completed: { label: 'Scheduled scan completed', path: '/scheduled-scans' },
  posture_change: { label: 'Security posture change', path: '/' },
  weekly_summary: { label: 'Weekly security summary', path: '/' },
}

export type PrefsLoad =
  | { ok: true; prefs: NotificationPrefs; isDemo: false }
  | { ok: false; reason: 'demo' | 'load' | 'auth'; detail?: string; isDemo: boolean }

export type PrefsSave =
  | { ok: true }
  | { ok: false; reason: 'demo' | 'auth' | 'save'; detail?: string }

function toPrefs(row: Record<string, unknown>): NotificationPrefs {
  const pick = (key: keyof NotificationPrefs, fallback: boolean): boolean =>
    typeof row[key] === 'boolean' ? (row[key] as boolean) : fallback
  return {
    email_enabled: pick('email_enabled', DEFAULT_NOTIFICATION_PREFS.email_enabled),
    critical_alerts: pick('critical_alerts', DEFAULT_NOTIFICATION_PREFS.critical_alerts),
    high_alerts: pick('high_alerts', DEFAULT_NOTIFICATION_PREFS.high_alerts),
    secret_alerts: pick('secret_alerts', DEFAULT_NOTIFICATION_PREFS.secret_alerts),
    website_scan_completion: pick(
      'website_scan_completion',
      DEFAULT_NOTIFICATION_PREFS.website_scan_completion,
    ),
    scheduled_scan_failure: pick(
      'scheduled_scan_failure',
      DEFAULT_NOTIFICATION_PREFS.scheduled_scan_failure,
    ),
    scheduled_scan_success: pick(
      'scheduled_scan_success',
      DEFAULT_NOTIFICATION_PREFS.scheduled_scan_success,
    ),
    posture_alerts: pick('posture_alerts', DEFAULT_NOTIFICATION_PREFS.posture_alerts),
    weekly_summary: pick('weekly_summary', DEFAULT_NOTIFICATION_PREFS.weekly_summary),
  }
}

export async function loadNotificationPreferences(): Promise<PrefsLoad> {
  if (!supabase) return { ok: false, reason: 'demo', isDemo: true }
  try {
    const { data, error } = await supabase
      .from('notification_preferences')
      .select('*')
      .limit(1)
    if (error) {
      return { ok: false, reason: 'load', detail: error.message, isDemo: false }
    }
    if (!data || data.length === 0) {
      return { ok: true, prefs: { ...DEFAULT_NOTIFICATION_PREFS }, isDemo: false }
    }
    return { ok: true, prefs: toPrefs(data[0] as Record<string, unknown>), isDemo: false }
  } catch (e) {
    return {
      ok: false,
      reason: 'load',
      detail: e instanceof Error ? e.message : String(e),
      isDemo: false,
    }
  }
}

export async function saveNotificationPreferences(prefs: NotificationPrefs): Promise<PrefsSave> {
  if (!supabase) return { ok: false, reason: 'demo' }
  try {
    const { data: userData, error: userError } = await supabase.auth.getUser()
    const userId = userData?.user?.id
    if (userError || !userId) {
      return { ok: false, reason: 'auth', detail: userError?.message ?? 'no session' }
    }
    const { error } = await supabase
      .from('notification_preferences')
      .upsert({ user_id: userId, ...prefs }, { onConflict: 'user_id' })
    if (error) return { ok: false, reason: 'save', detail: error.message }
    return { ok: true }
  } catch (e) {
    return {
      ok: false,
      reason: 'save',
      detail: e instanceof Error ? e.message : String(e),
    }
  }
}

export type NotificationsLoad =
  | { ok: true; items: NotificationItem[]; unread: number; isDemo: false }
  | { ok: false; reason: 'demo' | 'auth' | 'load'; detail?: string; isDemo: boolean }

export async function loadNotifications(limit = 25): Promise<NotificationsLoad> {
  if (!supabase) return { ok: false, reason: 'demo', isDemo: true }
  try {
    const { data, error } = await supabase
      .from('notification_events')
      .select(
        'id, event_type, title, summary, severity, related_kind, related_scan_id, email_status, read_at, created_at',
      )
      .order('created_at', { ascending: false })
      .limit(limit)
    if (error) return { ok: false, reason: 'load', detail: error.message, isDemo: false }
    const items: NotificationItem[] = (data ?? []).map((row) => ({
      id: String(row.id),
      eventType: row.event_type as NotificationEventType,
      title: String(row.title),
      summary: String(row.summary),
      severity: (row.severity as NotificationItem['severity']) ?? null,
      relatedKind: (row.related_kind as NotificationItem['relatedKind']) ?? null,
      relatedScanId: (row.related_scan_id as string | null) ?? null,
      emailStatus: (row.email_status as string | null) ?? null,
      read: row.read_at != null,
      createdAt: String(row.created_at),
    }))
    return { ok: true, items, unread: items.filter((i) => !i.read).length, isDemo: false }
  } catch (e) {
    return {
      ok: false,
      reason: 'load',
      detail: e instanceof Error ? e.message : String(e),
      isDemo: false,
    }
  }
}

export type ReadResult = { ok: true } | { ok: false; reason: 'demo' | 'load'; detail?: string }

export async function markNotificationRead(id: string): Promise<ReadResult> {
  if (!supabase) return { ok: false, reason: 'demo' }
  try {
    const { error } = await supabase
      .from('notification_events')
      .update({ read_at: new Date().toISOString() })
      .eq('id', id)
      .is('read_at', null)
    if (error) return { ok: false, reason: 'load', detail: error.message }
    return { ok: true }
  } catch (e) {
    return { ok: false, reason: 'load', detail: e instanceof Error ? e.message : String(e) }
  }
}

export async function markAllNotificationsRead(): Promise<ReadResult> {
  if (!supabase) return { ok: false, reason: 'demo' }
  try {
    const { error } = await supabase
      .from('notification_events')
      .update({ read_at: new Date().toISOString() })
      .is('read_at', null)
    if (error) return { ok: false, reason: 'load', detail: error.message }
    return { ok: true }
  } catch (e) {
    return { ok: false, reason: 'load', detail: e instanceof Error ? e.message : String(e) }
  }
}

export type EmitResult =
  | { ok: true; status: 'created' | 'duplicate' }
  | { ok: false; reason: 'demo' | 'unavailable' | 'rejected'; detail?: string }

/**
 * Ask the server-side engine to evaluate a just-saved scan. The client only
 * supplies the event type + scan id — all content, severity, dedupe, and
 * email decisions happen on the server. Fire-and-forget friendly: never
 * throws, never blocks the UI.
 */
export async function emitNotification(input: {
  eventType: 'website_scan_completed' | 'secret_leak'
  scanId: string
}): Promise<EmitResult> {
  if (!supabase) return { ok: false, reason: 'demo' }
  try {
    const { data, error } = await supabase.functions.invoke('notifications', {
      body: {
        action: 'ingest',
        event_type: input.eventType,
        related_scan_id: input.scanId,
      },
    })
    if (error) return { ok: false, reason: 'unavailable', detail: error.message }
    const payload = data as { ok?: boolean; status?: string; code?: string } | null
    if (!payload?.ok) {
      return { ok: false, reason: 'rejected', detail: payload?.code ?? 'engine rejected' }
    }
    return { ok: true, status: payload.status === 'duplicate' ? 'duplicate' : 'created' }
  } catch (e) {
    return {
      ok: false,
      reason: 'unavailable',
      detail: e instanceof Error ? e.message : String(e),
    }
  }
}

export interface ProviderStatus {
  ok: boolean
  providerConfigured: boolean
}

/** Ask the engine whether the email provider is configured (never exposes
 *  secrets — boolean only). Unavailable states resolve to false. */
export async function loadProviderStatus(): Promise<ProviderStatus> {
  if (!supabase) return { ok: false, providerConfigured: false }
  try {
    const { data, error } = await supabase.functions.invoke('notifications', {
      body: { action: 'status' },
    })
    if (error) return { ok: false, providerConfigured: false }
    const payload = data as { provider_configured?: boolean } | null
    return { ok: true, providerConfigured: Boolean(payload?.provider_configured) }
  } catch {
    return { ok: false, providerConfigured: false }
  }
}

export interface AccountEmail {
  email: string | null
  verified: boolean
  isDemo: boolean
}

/** Current account email from the auth session (never from localStorage —
 *  the Settings profile field is device-local and not a delivery address). */
export async function loadAccountEmail(): Promise<AccountEmail> {
  if (!supabase) return { email: null, verified: false, isDemo: true }
  try {
    const { data } = await supabase.auth.getUser()
    const user = data?.user
    if (!user) return { email: null, verified: false, isDemo: false }
    const metaVerified = (user.user_metadata as Record<string, unknown> | undefined)
      ?.email_verified
    return {
      email: user.email ?? null,
      verified: Boolean(user.email_confirmed_at) || metaVerified === true,
      isDemo: false,
    }
  } catch {
    return { email: null, verified: false, isDemo: false }
  }
}

/** Relative time for the notification list ("3m ago", "2d ago"). */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso)
  if (!Number.isFinite(then)) return ''
  const diff = Math.max(0, now - then)
  const min = Math.floor(diff / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min}m ago`
  const hrs = Math.floor(min / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 7) return `${days}d ago`
  return new Date(then).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export { isSupabaseConfigured }
