// =============================================================================
// notifications — LeakLens centralized notification engine (single-file edge fn)
//
// Actions (verify_jwt = true on the platform):
//   ingest          — authenticated browser signal AFTER a successful save.
//                     The client only names the event type + scan id; every
//                     piece of content, severity, and "is this new?" check is
//                     derived server-side from the database. Only
//                     website_scan_completed / secret_leak are accepted from
//                     the browser — critical/high/posture/scheduled/weekly
//                     events are engine-derived and cannot be forged.
//   emit_scheduled  — server-to-server from the scheduled-scans engine
//                     (x-leaklens-scheduler secret) for run outcomes.
//   retry           — pg_cron (same secret): retries transient email failures.
//   weekly          — pg_cron weekly (same secret): opt-in weekly summaries.
//
// Guarantees
//   * Idempotency: events are unique per (user_id, dedupe_key) — retries,
//     repeated unchanged findings, and double-fired signals create ONE event.
//   * Preferences respected per channel: the event always exists for the
//     in-app centre; email is separately gated (master toggle + per-type).
//   * Recipients come ONLY from auth.users (verified email required) — the
//     client can never choose a recipient (no header injection surface).
//   * RESEND_API_KEY stays in edge secrets; when absent every email is
//     recorded as provider_not_configured — delivery is NEVER claimed.
//   * Logs carry ids, counts and sanitized codes only — no secrets, no
//     findings bodies, no stacks.
// =============================================================================

// deno-lint-ignore-file no-explicit-any
import { createClient } from 'npm:@supabase/supabase-js@2'

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-leaklens-scheduler',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY = Deno.env.get('LEAKLENS_SERVICE_KEY') ?? ''
const SCHEDULER_SECRET = Deno.env.get('LEAKLENS_SCHEDULER_SECRET') ?? ''
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') ?? ''
const FROM_EMAIL = Deno.env.get('LEAKLENS_FROM_EMAIL') ?? ''
const APP_URL = (Deno.env.get('LEAKLENS_APP_URL') ?? '').replace(/\/+$/, '')

const EVENTS_PER_HOUR_LIMIT = 30
const EMAILS_PER_HOUR_LIMIT = 5
const MAX_EMAIL_ATTEMPTS = 3
const RETRY_WINDOW_HOURS = 24
const SEND_TIMEOUT_MS = 15_000

type EventType =
  | 'critical_finding'
  | 'high_finding'
  | 'secret_leak'
  | 'website_scan_completed'
  | 'scheduled_scan_failed'
  | 'scheduled_scan_completed'
  | 'posture_change'
  | 'weekly_summary'

const CLIENT_EVENT_TYPES: EventType[] = ['website_scan_completed', 'secret_leak']

interface PrefsRow {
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

interface EventRow {
  id: string
  user_id: string
  event_type: EventType
  title: string
  summary: string
  payload: Record<string, unknown>
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  })
}

function log(label: string, fields: Record<string, unknown>): void {
  console.log(`[notifications] ${label} ${JSON.stringify(fields)}`)
}

function serviceClient(): ReturnType<typeof createClient> {
  return createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

function jwtPayload(req: Request): { sub?: string; role?: string } | null {
  const header = req.headers.get('Authorization') ?? ''
  const token = header.replace(/^Bearer\s+/i, '')
  if (!token) return null
  try {
    const part = token.split('.')[1]
    if (!part) return null
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    return JSON.parse(new TextDecoder().decode(bytes)) as { sub?: string; role?: string }
  } catch {
    return null
  }
}

/** Single-line safe text: strips CR/LF and control chars (header-injection
 *  proof), collapses whitespace, caps length. Used for EVERY dynamic value
 *  that reaches a subject, header, or body. */
function sanitizeLine(value: unknown, max = 200): string {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

function escapeHtml(value: unknown): string {
  return sanitizeLine(value, 400)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Deterministic non-cryptographic signature (FNV-1a) for dedupe of
 *  unchanged findings across scans. Inputs are metadata only. */
function signature(...parts: Array<unknown>): string {
  const input = parts.map((p) => sanitizeLine(p, 300)).join('|')
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16)
}

// ---------------------------------------------------------------------------
// Preferences + recipient resolution
// ---------------------------------------------------------------------------

const DEFAULT_PREFS: PrefsRow = {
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

async function ensurePrefs(
  db: ReturnType<typeof createClient>,
  userId: string,
): Promise<PrefsRow> {
  const { data } = await db
    .from('notification_preferences')
    .select('*')
    .eq('user_id', userId)
    .limit(1)
  const row = Array.isArray(data) ? data[0] : null
  if (row) return row as PrefsRow
  const { data: created } = await db
    .from('notification_preferences')
    .insert({ user_id: userId })
    .select('*')
    .single()
  if (created) return created as PrefsRow
  // Insert conflict (row appeared concurrently) → re-read.
  const { data: again } = await db
    .from('notification_preferences')
    .select('*')
    .eq('user_id', userId)
    .limit(1)
  return (Array.isArray(again) && again[0] ? again[0] : DEFAULT_PREFS) as PrefsRow
}

function emailPrefEnabled(type: EventType, prefs: PrefsRow): boolean {
  if (!prefs.email_enabled) return false
  switch (type) {
    case 'critical_finding':
      return prefs.critical_alerts
    case 'high_finding':
      return prefs.high_alerts
    case 'secret_leak':
      return prefs.secret_alerts
    case 'website_scan_completed':
      return prefs.website_scan_completion
    case 'scheduled_scan_failed':
      return prefs.scheduled_scan_failure
    case 'scheduled_scan_completed':
      return prefs.scheduled_scan_success
    case 'posture_change':
      return prefs.posture_alerts
    case 'weekly_summary':
      return prefs.weekly_summary
    default:
      return false
  }
}

interface Recipient {
  email: string | null
  verified: boolean
}

/** Recipient comes exclusively from auth.users — never from the request. */
/** SECURITY DEFINER rpc over auth.users — granted to service_role only.
 *  Recipients are NEVER taken from the request (no injection surface). */
async function resolveRecipient(
  db: ReturnType<typeof createClient>,
  userId: string,
): Promise<Recipient> {
  const { data, error } = await db.rpc('notification_recipient_for_user', {
    p_user_id: userId,
  })
  if (error || !Array.isArray(data) || data.length === 0) {
    if (error) log('recipient-lookup-failed', { code: error.code })
    return { email: null, verified: false }
  }
  const row = data[0] as { email: string | null; verified: boolean }
  return { email: row.email, verified: row.verified }
}

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

async function eventRateExceeded(
  db: ReturnType<typeof createClient>,
  userId: string,
): Promise<boolean> {
  const since = new Date(Date.now() - 60 * 60_000).toISOString()
  const { count } = await db
    .from('notification_events')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .gte('created_at', since)
  return (count ?? 0) >= EVENTS_PER_HOUR_LIMIT
}

async function emailRateExceeded(
  db: ReturnType<typeof createClient>,
  userId: string,
): Promise<boolean> {
  const since = new Date(Date.now() - 60 * 60_000).toISOString()
  const { count } = await db
    .from('notification_delivery_logs')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('channel', 'email')
    .in('delivery_status', ['queued', 'accepted', 'failed'])
    .gte('created_at', since)
  return (count ?? 0) >= EMAILS_PER_HOUR_LIMIT
}

async function emailAttempts(
  db: ReturnType<typeof createClient>,
  eventId: string,
): Promise<number> {
  const { count } = await db
    .from('notification_delivery_logs')
    .select('id', { count: 'exact', head: true })
    .eq('event_id', eventId)
    .eq('channel', 'email')
  return count ?? 0
}

// ---------------------------------------------------------------------------
// Email provider (Resend) — server-side only
// ---------------------------------------------------------------------------

type SendOutcome =
  | { ok: true; messageId: string | null }
  | { ok: false; code: 'provider_not_configured' | 'transient' | 'permanent'; error: string }

async function sendEmail(to: string, subject: string, html: string): Promise<SendOutcome> {
  if (!RESEND_API_KEY || !FROM_EMAIL) {
    return { ok: false, code: 'provider_not_configured', error: 'RESEND_API_KEY or LEAKLENS_FROM_EMAIL not configured' }
  }
  // Recipient is auth.users-sourced; subject is sanitizeLine'd (no CR/LF →
  // no header injection). Defense in depth: refuse anything malformed.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || /[\r\n]/.test(to)) {
    return { ok: false, code: 'permanent', error: 'perm: invalid recipient address' }
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${RESEND_API_KEY}`,
      },
      body: JSON.stringify({
        from: FROM_EMAIL,
        to: [to],
        subject, // sanitized single line
        html,
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
    if (res.ok) {
      const body = (await res.json().catch(() => null)) as { id?: string } | null
      return { ok: true, messageId: body?.id ?? null }
    }
    const text = await res.text().catch(() => '')
    const safe = sanitizeLine(text, 160)
    if (res.status === 429 || res.status >= 500) {
      return { ok: false, code: 'transient', error: `provider HTTP ${res.status}: ${safe}` }
    }
    return { ok: false, code: 'permanent', error: `perm: provider HTTP ${res.status}: ${safe}` }
  } catch (e) {
    const name = e instanceof Error ? e.name : 'fetch'
    return { ok: false, code: 'transient', error: `network error (${name})` }
  }
}

// ---------------------------------------------------------------------------
// Templates — responsive, branded, sanitized; never any secret material
// ---------------------------------------------------------------------------

const SEVERITY_COLORS: Record<string, { bg: string; fg: string; label: string }> = {
  critical: { bg: '#fee2e2', fg: '#b91c1c', label: 'CRITICAL' },
  high: { bg: '#ffedd5', fg: '#c2410c', label: 'HIGH' },
  medium: { bg: '#fef9c3', fg: '#a16207', label: 'MEDIUM' },
  low: { bg: '#dbeafe', fg: '#1d4ed8', label: 'LOW' },
  info: { bg: '#eff6ff', fg: '#2563eb', label: 'INFO' },
}

function chip(severity: string | null | undefined): string {
  const s = SEVERITY_COLORS[severity ?? 'info'] ?? SEVERITY_COLORS.info
  return `<span style="display:inline-block;background:${s.bg};color:${s.fg};font-size:12px;font-weight:700;letter-spacing:0.04em;padding:3px 10px;border-radius:999px;">${escapeHtml(s.label)}</span>`
}

function layout(title: string, bodyInner: string, preheader: string): string {
  const manage = APP_URL ? `${escapeHtml(APP_URL)}/settings` : ''
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="color-scheme" content="light"/><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f7f8fa;font-family:Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0f1115;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f8fa;padding:24px 12px;"><tr><td align="center">
<table role="presentation" width="100%" style="max-width:600px;background:#ffffff;border:1px solid #eceef1;border-radius:12px;overflow:hidden;">
<tr><td style="background:#0f1115;padding:18px 28px;">
  <span style="color:#ffffff;font-size:17px;font-weight:700;letter-spacing:-0.01em;">&#9670; LeakLens</span>
  <span style="color:#8a93a3;font-size:12px;margin-left:8px;">Security Notifications</span>
</td></tr>
<tr><td style="padding:28px;">
${bodyInner}
</td></tr>
<tr><td style="background:#f7f8fa;border-top:1px solid #eceef1;padding:16px 28px;font-size:12px;color:#8a93a3;line-height:1.6;">
  You receive this alert because it is enabled in your LeakLens notification preferences.
  ${manage ? `<br/><a href="${manage}" style="color:#2563eb;text-decoration:none;">Manage notification preferences</a>` : ''}
  <br/>LeakLens never emails full secret values or credentials.
</td></tr>
</table></td></tr></table></body></html>`
}

function buttonRow(label: string, href: string | null): string {
  if (!href) return ''
  return `<p style="margin:24px 0 0;"><a href="${escapeHtml(href)}" style="display:inline-block;background:#2563eb;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;padding:11px 20px;border-radius:8px;">${escapeHtml(label)}</a></p>`
}

function infoRow(label: string, value: string): string {
  return `<tr><td style="padding:7px 0;font-size:13px;color:#8a93a3;width:40%;">${escapeHtml(label)}</td>
<td style="padding:7px 0;font-size:13px;color:#0f1115;font-weight:500;">${escapeHtml(value)}</td></tr>`
}

function appLink(path: string): string | null {
  return APP_URL ? `${APP_URL}${path}` : null
}

interface TemplateData {
  title: string
  summary: string
  severity?: string | null
  rows?: Array<[string, string]>
  items?: string[]
  cta?: { label: string; path: string }
}

function renderTemplate(type: EventType, data: TemplateData): { subject: string; html: string } {
  const subject = sanitizeLine(`[LeakLens] ${data.title}`, 140)
  const rowsHtml = (data.rows ?? []).map(([k, v]) => infoRow(k, v)).join('')
  const itemsHtml = data.items && data.items.length > 0
    ? `<ul style="margin:14px 0 0;padding-left:20px;font-size:14px;color:#374151;line-height:1.7;">${data.items.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>`
    : ''

  let bodyInner = ''
  if (type === 'critical_finding' || type === 'high_finding') {
    bodyInner = `
${chip(data.severity ?? (type === 'critical_finding' ? 'critical' : 'high'))}
<h1 style="margin:14px 0 6px;font-size:20px;font-weight:700;letter-spacing:-0.01em;">${escapeHtml(data.title)}</h1>
<p style="margin:0;font-size:14px;color:#5b6472;line-height:1.6;">${escapeHtml(data.summary)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:18px;width:100%;border-top:1px solid #eceef1;">${rowsHtml}</table>
${itemsHtml}
${buttonRow(data.cta?.label ?? 'View in Findings Center', data.cta ? appLink(data.cta.path) : null)}`
  } else if (type === 'secret_leak') {
    bodyInner = `
${chip(data.severity ?? 'critical')}
<h1 style="margin:14px 0 6px;font-size:20px;font-weight:700;">${escapeHtml(data.title)}</h1>
<p style="margin:0;font-size:14px;color:#5b6472;line-height:1.6;">${escapeHtml(data.summary)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:18px;width:100%;border-top:1px solid #eceef1;">${rowsHtml}</table>
${itemsHtml}
<p style="margin:16px 0 0;font-size:12px;color:#8a93a3;">Values shown are masked — LeakLens never includes full credentials in email.</p>
${buttonRow(data.cta?.label ?? 'Review findings', data.cta ? appLink(data.cta.path) : null)}`
  } else if (type === 'website_scan_completed') {
    bodyInner = `
${chip('info')}
<h1 style="margin:14px 0 6px;font-size:20px;font-weight:700;">${escapeHtml(data.title)}</h1>
<p style="margin:0;font-size:14px;color:#5b6472;line-height:1.6;">${escapeHtml(data.summary)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:18px;width:100%;border-top:1px solid #eceef1;">${rowsHtml}</table>
${buttonRow(data.cta?.label ?? 'Open report', data.cta ? appLink(data.cta.path) : null)}`
  } else if (type === 'scheduled_scan_failed') {
    bodyInner = `
${chip('high')}
<h1 style="margin:14px 0 6px;font-size:20px;font-weight:700;">${escapeHtml(data.title)}</h1>
<p style="margin:0;font-size:14px;color:#5b6472;line-height:1.6;">${escapeHtml(data.summary)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:18px;width:100%;border-top:1px solid #eceef1;">${rowsHtml}</table>
${buttonRow('Open Scheduled Scans', data.cta ? appLink(data.cta.path) : null)}`
  } else if (type === 'scheduled_scan_completed') {
    bodyInner = `
${chip('info')}
<h1 style="margin:14px 0 6px;font-size:20px;font-weight:700;">${escapeHtml(data.title)}</h1>
<p style="margin:0;font-size:14px;color:#5b6472;line-height:1.6;">${escapeHtml(data.summary)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:18px;width:100%;border-top:1px solid #eceef1;">${rowsHtml}</table>
${buttonRow('Open Scheduled Scans', data.cta ? appLink(data.cta.path) : null)}`
  } else if (type === 'weekly_summary') {
    bodyInner = `
${chip('info')}
<h1 style="margin:14px 0 6px;font-size:20px;font-weight:700;">${escapeHtml(data.title)}</h1>
<p style="margin:0;font-size:14px;color:#5b6472;line-height:1.6;">${escapeHtml(data.summary)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:18px;width:100%;border-top:1px solid #eceef1;">${rowsHtml}</table>
${itemsHtml}
${buttonRow('Open Security Overview', data.cta ? appLink(data.cta.path) : null)}`
  } else {
    // posture_change
    bodyInner = `
${chip(data.severity ?? 'info')}
<h1 style="margin:14px 0 6px;font-size:20px;font-weight:700;">${escapeHtml(data.title)}</h1>
<p style="margin:0;font-size:14px;color:#5b6472;line-height:1.6;">${escapeHtml(data.summary)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:18px;width:100%;border-top:1px solid #eceef1;">${rowsHtml}</table>
${buttonRow('View Security Overview', data.cta ? appLink(data.cta.path) : null)}`
  }

  return { subject, html: layout(data.title, bodyInner, data.summary) }
}

// ---------------------------------------------------------------------------
// Event creation (idempotent) + email delivery
// ---------------------------------------------------------------------------

async function createEvent(
  db: ReturnType<typeof createClient>,
  input: {
    userId: string
    eventType: EventType
    title: string
    summary: string
    severity?: string | null
    relatedKind?: 'website' | 'secret' | 'scheduled' | null
    relatedScanId?: string | null
    dedupeKey: string
    payload: Record<string, unknown>
  },
): Promise<{ created: boolean; event: EventRow | null }> {
  const { data, error } = await db
    .from('notification_events')
    .insert({
      user_id: input.userId,
      event_type: input.eventType,
      title: sanitizeLine(input.title, 160),
      summary: sanitizeLine(input.summary, 300),
      severity: input.severity ?? null,
      related_kind: input.relatedKind ?? null,
      related_scan_id: input.relatedScanId ?? null,
      dedupe_key: sanitizeLine(input.dedupeKey, 200),
      payload: input.payload,
      delivery_status: 'accepted',
      delivered_at: new Date().toISOString(),
    })
    .select('id, user_id, event_type, title, summary, payload')
    .maybeSingle()
  if (error) {
    // Unique violation → duplicate event (idempotency working as designed)
    if (error.code === '23505') return { created: false, event: null }
    log('event-insert-failed', { userId: input.userId, type: input.eventType, code: error.code })
    return { created: false, event: null }
  }
  if (!data) return { created: false, event: null }

  // In-app channel: the row existing IS delivery — recorded explicitly so
  // both channels appear in the delivery log of the shared event.
  await db.from('notification_delivery_logs').insert({
    event_id: (data as { id: string }).id,
    user_id: input.userId,
    channel: 'inapp',
    provider: 'inapp',
    delivery_status: 'accepted',
    attempt_count: 1,
  })
  return { created: true, event: data as EventRow }
}

async function logEmailAttempt(
  db: ReturnType<typeof createClient>,
  eventId: string,
  userId: string,
  status: 'queued' | 'accepted' | 'failed' | 'bounced' | 'skipped',
  attempt: number,
  opts: { messageId?: string | null; error?: string | null } = {},
): Promise<void> {
  const { error } = await db.from('notification_delivery_logs').insert({
    event_id: eventId,
    user_id: userId,
    channel: 'email',
    provider: 'resend',
    provider_message_id: opts.messageId ?? null,
    delivery_status: status,
    attempt_count: attempt,
    last_error: opts.error ? sanitizeLine(opts.error, 300) : null,
  })
  if (error) log('email-log-failed', { eventId, code: error.code })
}

/** Full email gate chain for one event. Always records the outcome. */
async function deliverEmail(
  db: ReturnType<typeof createClient>,
  event: EventRow,
  prefs: PrefsRow,
): Promise<string> {
  const finish = async (status: string, logStatus: 'accepted' | 'failed' | 'skipped', opts: { messageId?: string | null; error?: string | null } = {}): Promise<string> => {
    await db
      .from('notification_events')
      .update({ email_status: status })
      .eq('id', event.id)
    const attempts = await emailAttempts(db, event.id)
    await logEmailAttempt(db, event.id, event.user_id, logStatus, attempts + 1, opts)
    return status
  }

  if (!emailPrefEnabled(event.event_type, prefs)) {
    return finish('skipped', 'skipped', { error: 'preference disabled' })
  }

  const recipient = await resolveRecipient(db, event.user_id)
  if (!recipient.email) {
    return finish('skipped', 'skipped', { error: 'no email on account' })
  }
  if (!recipient.verified) {
    return finish('skipped', 'skipped', { error: 'email not verified' })
  }

  if (!RESEND_API_KEY || !FROM_EMAIL) {
    return finish('provider_not_configured', 'skipped', { error: 'RESEND_API_KEY not configured' })
  }

  if (await emailRateExceeded(db, event.user_id)) {
    return finish('rate_limited', 'skipped', { error: 'hourly email rate limit' })
  }

  const template = renderTemplate(event.event_type, {
    title: event.title,
    summary: event.summary,
    severity: (event.payload?.severity as string | undefined) ?? null,
    rows: (event.payload?.rows as Array<[string, string]> | undefined) ?? [],
    items: (event.payload?.items as string[] | undefined) ?? [],
    cta: (event.payload?.cta as { label: string; path: string } | undefined) ?? undefined,
  })

  const outcome = await sendEmail(recipient.email, template.subject, template.html)
  if (outcome.ok) {
    await db
      .from('notification_events')
      .update({ email_status: 'accepted', delivered_at: new Date().toISOString() })
      .eq('id', event.id)
    const attempts = await emailAttempts(db, event.id)
    await logEmailAttempt(db, event.id, event.user_id, 'accepted', attempts + 1, {
      messageId: outcome.messageId,
    })
    return 'accepted'
  }
  if (outcome.code === 'provider_not_configured') {
    return finish('provider_not_configured', 'skipped', { error: outcome.error })
  }
  // transient vs permanent — permanent errors are tagged for the retry job.
  const tagged = outcome.code === 'permanent' ? outcome.error : `transient: ${outcome.error}`
  return finish('failed', 'failed', { error: tagged })
}

// ---------------------------------------------------------------------------
// Derived-content helpers (server-side truth — the browser never supplies it)
// ---------------------------------------------------------------------------

async function priorSignatures(
  db: ReturnType<typeof createClient>,
  userId: string,
  types: EventType[],
): Promise<Set<string>> {
  const { data } = await db
    .from('notification_events')
    .select('event_type, payload')
    .eq('user_id', userId)
    .in('event_type', types)
    .order('created_at', { ascending: false })
    .limit(200)
  const set = new Set<string>()
  for (const row of (data ?? []) as Array<{ payload: Record<string, unknown> }>) {
    const sigs = row.payload?.signatures
    if (Array.isArray(sigs)) for (const s of sigs) set.add(String(s))
  }
  return set
}

interface WebsiteFindingRow {
  id: string
  title: string
  category: string | null
  status: string
  severity: string | null
  affected: string | null
}

async function processWebsiteScan(
  db: ReturnType<typeof createClient>,
  userId: string,
  scanId: string,
): Promise<{ processed: number; duplicates: number }> {
  const { data: scan, error } = await db
    .from('website_scans')
    .select('id, user_id, domain, url, score, passed, warnings, failed, status, created_at')
    .eq('id', scanId)
    .limit(1)
  if (error || !Array.isArray(scan) || scan.length === 0) return { processed: 0, duplicates: 0 }
  const row = scan[0] as {
    id: string
    user_id: string
    domain: string
    score: number | null
    passed: number
    warnings: number
    failed: number
    status: string
  }
  if (row.user_id !== userId || row.status !== 'completed') return { processed: 0, duplicates: 0 }

  const prefs = await ensurePrefs(db, userId)
  let processed = 0
  let duplicates = 0
  const track = (result: { created: boolean; duplicate?: boolean }): void => {
    if (result.created) processed++
    else if (result.duplicate) duplicates++
  }

  // 1) scan completion event (idempotent per scan id)
  await track(
    await createAndDeliver(db, userId, prefs, {
      userId,
      eventType: 'website_scan_completed',
      title: `Website scan completed — ${row.domain}`,
      summary: `Score ${row.score ?? '—'} · ${row.passed} passed · ${row.warnings} warnings · ${row.failed} failed checks.`,
      severity: 'info',
      relatedKind: 'website',
      relatedScanId: row.id,
      dedupeKey: `wscan:${row.id}`,
      payload: {
        domain: row.domain,
        score: row.score,
        passed: row.passed,
        warnings: row.warnings,
        failed: row.failed,
        rows: [
          ['Domain', row.domain],
          ['Security score', row.score === null ? '—' : String(row.score)],
          ['Passed / warnings / failed', `${row.passed} / ${row.warnings} / ${row.failed}`],
        ],
        cta: { label: 'Open scan report', path: '/website' },
      },
    }),
  )

  // 2) NEW critical / high findings (signature-deduped across past events)
  const { data: findings } = await db
    .from('website_findings')
    .select('id, title, category, status, severity, affected')
    .eq('website_scan_id', row.id)
    .in('status', ['fail'])

  const priorCrit = await priorSignatures(db, userId, ['critical_finding'])
  const priorHigh = await priorSignatures(db, userId, ['high_finding'])

  const critRows = ((findings ?? []) as WebsiteFindingRow[]).filter((f) => f.severity === 'critical')
  const highRows = ((findings ?? []) as WebsiteFindingRow[]).filter((f) => f.severity === 'high')

  const newCrit = critRows.filter((f) => !priorCrit.has(signature('c', f.title, f.category, f.affected)))
  const newHigh = highRows.filter((f) => !priorHigh.has(signature('h', f.title, f.category, f.affected)))

  if (newCrit.length > 0) {
    await track(
      await createAndDeliver(db, userId, prefs, {
        userId,
        eventType: 'critical_finding',
        title: `${newCrit.length} new critical finding${newCrit.length > 1 ? 's' : ''} on ${row.domain}`,
        summary: newCrit[0]?.title ?? 'A critical security finding was detected.',
        severity: 'critical',
        relatedKind: 'website',
        relatedScanId: row.id,
        dedupeKey: `critical:${row.id}`,
        payload: {
          severity: 'critical',
          signatures: newCrit.map((f) => signature('c', f.title, f.category, f.affected)),
          domain: row.domain,
          rows: [
            ['Domain', row.domain],
            ['New critical findings', String(newCrit.length)],
          ],
          items: newCrit.slice(0, 5).map((f) => f.title),
          cta: { label: 'Review critical findings', path: '/findings' },
        },
      }),
    )
  }

  if (newHigh.length > 0) {
    await track(
      await createAndDeliver(db, userId, prefs, {
        userId,
        eventType: 'high_finding',
        title: `${newHigh.length} new high finding${newHigh.length > 1 ? 's' : ''} on ${row.domain}`,
        summary: newHigh[0]?.title ?? 'A high severity security finding was detected.',
        severity: 'high',
        relatedKind: 'website',
        relatedScanId: row.id,
        dedupeKey: `high:${row.id}`,
        payload: {
          severity: 'high',
          signatures: newHigh.map((f) => signature('h', f.title, f.category, f.affected)),
          domain: row.domain,
          rows: [
            ['Domain', row.domain],
            ['New high findings', String(newHigh.length)],
          ],
          items: newHigh.slice(0, 5).map((f) => f.title),
          cta: { label: 'Review high findings', path: '/findings' },
        },
      }),
    )
  }

  // 3) meaningful posture change (±10 points, one alert per score bucket)
  if (row.score !== null && typeof row.score === 'number') {
    const { data: prevRows } = await db
      .from('website_scans')
      .select('score')
      .eq('user_id', userId)
      .eq('status', 'completed')
      .neq('id', row.id)
      .not('score', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
    const prev = Array.isArray(prevRows) && prevRows.length > 0
      ? (prevRows[0] as { score: number }).score
      : null
    if (prev !== null) {
      const delta = row.score - prev
      if (Math.abs(delta) >= 10) {
        const bucket = Math.round(row.score / 10) * 10
        await track(
          await createAndDeliver(db, userId, prefs, {
            userId,
            eventType: 'posture_change',
            title: `Security posture ${delta > 0 ? 'improved' : 'declined'} — score ${row.score}`,
            summary: `Your security score moved from ${prev} to ${row.score} (${delta > 0 ? '+' : ''}${delta}) after the latest scan of ${row.domain}.`,
            severity: delta > 0 ? 'info' : 'high',
            relatedKind: 'website',
            relatedScanId: row.id,
            dedupeKey: `posture:${bucket}`,
            payload: {
              severity: delta > 0 ? 'info' : 'high',
              score: row.score,
              previous: prev,
              delta,
              rows: [
                ['Domain', row.domain],
                ['Previous score', String(prev)],
                ['New score', String(row.score)],
                ['Change', `${delta > 0 ? '+' : ''}${delta}`],
              ],
              cta: { label: 'View security overview', path: '/' },
            },
          }),
        )
      }
    }
  }

  return { processed, duplicates }
}

async function createAndDeliver(
  db: ReturnType<typeof createClient>,
  userId: string,
  prefs: PrefsRow,
  input: Parameters<typeof createEvent>[1],
): Promise<{ created: boolean; duplicate: boolean }> {
  const { created, event } = await createEvent(db, input)
  if (created && event) {
    await deliverEmail(db, event, prefs)
    return { created: true, duplicate: false }
  }
  return { created: false, duplicate: !created && input.dedupeKey.length > 0 }
}

async function processSecretScan(
  db: ReturnType<typeof createClient>,
  userId: string,
  scanId: string,
): Promise<{ processed: number; duplicates: number }> {
  const { data: scan, error } = await db
    .from('scans')
    .select('id, user_id, name, findings_count, severity, created_at')
    .eq('id', scanId)
    .limit(1)
  if (error || !Array.isArray(scan) || scan.length === 0) return { processed: 0, duplicates: 0 }
  const row = scan[0] as {
    id: string
    user_id: string
    name: string
    findings_count: number
    severity: string | null
  }
  if (row.user_id !== userId) return { processed: 0, duplicates: 0 }

  const prefs = await ensurePrefs(db, userId)
  let processed = 0
  let duplicates = 0
  const track = (r: { created: boolean; duplicate: boolean }): void => {
    if (r.created) processed++
    else if (r.duplicate) duplicates++
  }

  const { data: findings } = await db
    .from('scan_findings')
    .select('id, type, masked_value, file_name, line_number, severity')
    .eq('scan_id', row.id)
    .order('created_at', { ascending: true })

  const rows = (findings ?? []) as Array<{
    id: string
    type: string
    masked_value: string
    file_name: string | null
    line_number: number | null
    severity: string
  }>

  // Newness = signature never seen in a prior secret_leak / critical event
  const priorSecret = await priorSignatures(db, userId, ['secret_leak'])
  const fresh = rows.filter(
    (f) => !priorSecret.has(signature('s', f.type, f.masked_value, f.file_name)),
  )

  if (fresh.length > 0) {
    const worst = fresh.some((f) => f.severity === 'critical')
      ? 'critical'
      : fresh.some((f) => f.severity === 'high')
        ? 'high'
        : 'medium'

    track(
      await createAndDeliver(db, userId, prefs, {
        userId,
        eventType: 'secret_leak',
        title: `${fresh.length} new secret leak${fresh.length > 1 ? 's' : ''} detected`,
        summary: `Your scan "${sanitizeLine(row.name, 80)}" found ${fresh.length} previously unseen exposed secret${fresh.length > 1 ? 's' : ''}.`,
        severity: worst,
        relatedKind: 'secret',
        relatedScanId: row.id,
        dedupeKey: `secret:${row.id}`,
        payload: {
          severity: worst,
          signatures: fresh.map((f) => signature('s', f.type, f.masked_value, f.file_name)),
          scanName: sanitizeLine(row.name, 80),
          rows: [
            ['Scan', sanitizeLine(row.name, 80)],
            ['New exposed secrets', String(fresh.length)],
          ],
          // MASKED values only — scan_findings never stores raw secrets and
          // the email layer additionally never renders anything unmasked.
          items: fresh.slice(0, 5).map((f) => {
            const where = f.file_name
              ? ` (${f.file_name}${f.line_number !== null ? `:${f.line_number}` : ''})`
              : ''
            return `${f.type}: ${f.masked_value}${where}`
          }),
          cta: { label: 'Review secret findings', path: '/findings' },
        },
      }),
    )

    // Critical secrets ALSO raise the critical-finding alert class (A),
    // independently gated by critical_alerts.
    if (worst === 'critical') {
      track(
        await createAndDeliver(db, userId, prefs, {
          userId,
          eventType: 'critical_finding',
          title: `Critical secret exposure in "${sanitizeLine(row.name, 80)}"`,
          summary: 'The Secret Scanner detected a critical-severity exposed credential.',
          severity: 'critical',
          relatedKind: 'secret',
          relatedScanId: row.id,
          dedupeKey: `critical:secret:${row.id}`,
          payload: {
            severity: 'critical',
            signatures: fresh
              .filter((f) => f.severity === 'critical')
              .map((f) => signature('c', f.type, f.masked_value, f.file_name)),
            rows: [
              ['Scan', sanitizeLine(row.name, 80)],
              ['Critical secrets', String(fresh.filter((f) => f.severity === 'critical').length)],
            ],
            items: fresh
              .filter((f) => f.severity === 'critical')
              .slice(0, 5)
              .map((f) => `${f.type}: ${f.masked_value}`),
            cta: { label: 'Review critical findings', path: '/findings' },
          },
        }),
      )
    }
  }

  return { processed, duplicates }
}

// ---------------------------------------------------------------------------
// Scheduled-scan events (server-to-server)
// ---------------------------------------------------------------------------

async function processScheduledRun(
  db: ReturnType<typeof createClient>,
  runId: string,
): Promise<{ status: string; created?: boolean }> {
  const { data: runs, error } = await db
    .from('scheduled_scan_runs')
    .select('id, user_id, schedule_id, domain, trigger_type, status, error_summary, duration_ms, scan_id')
    .eq('id', runId)
    .limit(1)
  if (error || !Array.isArray(runs) || runs.length === 0) return { status: 'not_found' }
  const run = runs[0] as {
    id: string
    user_id: string
    schedule_id: string
    domain: string
    trigger_type: string
    status: string
    error_summary: string | null
    duration_ms: number | null
    scan_id: string | null
  }
  // Only automatic executions notify — Run Now is visible in the UI already.
  if (run.trigger_type !== 'scheduled') return { status: 'skipped_manual' }
  if (run.status !== 'success' && run.status !== 'failed') return { status: 'skipped_status' }

  const { data: schedRows } = await db
    .from('scan_schedules')
    .select('id, schedule_name, frequency, timezone')
    .eq('id', run.schedule_id)
    .limit(1)
  const schedule = Array.isArray(schedRows) && schedRows.length > 0
    ? (schedRows[0] as { id: string; schedule_name: string | null; frequency: string; timezone: string })
    : { id: run.schedule_id, schedule_name: null, frequency: 'daily', timezone: 'UTC' }

  const prefs = await ensurePrefs(db, run.user_id)
  const name = schedule.schedule_name ?? `${schedule.frequency} scan`
  const failed = run.status === 'failed'

  const result = await createAndDeliver(db, run.user_id, prefs, {
    userId: run.user_id,
    eventType: failed ? 'scheduled_scan_failed' : 'scheduled_scan_completed',
    title: failed
      ? `Scheduled scan failed — ${run.domain}`
      : `Scheduled scan completed — ${run.domain}`,
    summary: failed
      ? sanitizeLine(run.error_summary ?? 'The scheduled scan did not complete.', 240)
      : `The scheduled scan for ${run.domain} completed successfully.`,
    severity: failed ? 'high' : 'info',
    relatedKind: 'scheduled',
    relatedScanId: run.scan_id,
    dedupeKey: `${failed ? 'schedfail' : 'schedok'}:${run.id}`,
    payload: {
      severity: failed ? 'high' : 'info',
      scheduleName: sanitizeLine(name, 80),
      domain: sanitizeLine(run.domain, 120),
      rows: [
        ['Schedule', sanitizeLine(name, 80)],
        ['Domain', sanitizeLine(run.domain, 120)],
        ['Cadence', `${schedule.frequency} (${schedule.timezone})`],
        failed
          ? ['Error', sanitizeLine(run.error_summary ?? 'unknown', 160)]
          : ['Duration', run.duration_ms !== null ? `${Math.round(run.duration_ms / 1000)}s` : '—'],
      ],
      cta: { label: 'Open Scheduled Scans', path: '/scheduled-scans' },
    },
  })
  return { status: failed ? 'failed_event' : 'success_event', created: result.created }
}

// ---------------------------------------------------------------------------
// Weekly summary (opt-in only)
// ---------------------------------------------------------------------------

interface WeekStats {
  websiteScans: number
  secretScans: number
  newFindings: number
  newCritical: number
  newHigh: number
  resolved: number
  posture: number | null
  topAction: string
}

async function computeWeekStats(
  db: ReturnType<typeof createClient>,
  userId: string,
): Promise<WeekStats> {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60_000).toISOString()

  // Scan counts (both tables are user-scoped)
  const { count: webScanCount } = await db
    .from('website_scans')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('status', 'completed')
    .gte('created_at', since)
  const { count: secScanCount } = await db
    .from('scans')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .gte('created_at', since)

  // Finding tables have no user_id — scope them through the owner's scans.
  const { data: webScanIds } = await db
    .from('website_scans')
    .select('id')
    .eq('user_id', userId)
    .gte('created_at', since)
    .limit(500)
  const { data: secScanIds } = await db
    .from('scans')
    .select('id')
    .eq('user_id', userId)
    .gte('created_at', since)
    .limit(500)
  const webIds = ((webScanIds ?? []) as Array<{ id: string }>).map((r) => r.id)
  const secIds = ((secScanIds ?? []) as Array<{ id: string }>).map((r) => r.id)

  let webNew = 0
  let secNew = 0
  let newCritical = 0
  let newHigh = 0

  if (webIds.length > 0) {
    const base = db.from('website_findings').select('id, severity, status')
    const { data: wf } = await base.in('website_scan_id', webIds).limit(2000)
    const rows = (wf ?? []) as Array<{ severity: string | null; status: string }>
    webNew = rows.length
    newCritical += rows.filter((r) => r.severity === 'critical' && r.status === 'fail').length
    newHigh += rows.filter((r) => r.severity === 'high' && r.status === 'fail').length
  }
  if (secIds.length > 0) {
    const { data: sf } = await db
      .from('scan_findings')
      .select('id, severity')
      .in('scan_id', secIds)
      .limit(2000)
    const rows = (sf ?? []) as Array<{ severity: string }>
    secNew = rows.length
    newCritical += rows.filter((r) => r.severity === 'critical').length
    newHigh += rows.filter((r) => r.severity === 'high').length
  }

  const { count: resolvedCount } = await db
    .from('finding_states')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('status', 'resolved')
    .gte('updated_at', since)

  const { data: latest } = await db
    .from('website_scans')
    .select('score')
    .eq('user_id', userId)
    .eq('status', 'completed')
    .not('score', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)

  // Most important recommended action: newest critical, else high finding's
  // remediation text (real rows only — nothing is invented).
  let topAction = 'Run a scan and review open findings in the Findings Center.'
  if (webIds.length > 0) {
    const { data: topCritical } = await db
      .from('website_findings')
      .select('title, remediation, created_at')
      .in('website_scan_id', webIds)
      .eq('severity', 'critical')
      .eq('status', 'fail')
      .order('created_at', { ascending: false })
      .limit(1)
    if (Array.isArray(topCritical) && topCritical.length > 0) {
      const f = topCritical[0] as { title: string; remediation: string | null }
      topAction = sanitizeLine(f.remediation || f.title, 200)
    }
  }
  if (topAction.startsWith('Run a scan') && secIds.length > 0) {
    const { data: topHigh } = await db
      .from('scan_findings')
      .select('title, remediation, created_at')
      .in('scan_id', secIds)
      .eq('severity', 'high')
      .order('created_at', { ascending: false })
      .limit(1)
    if (Array.isArray(topHigh) && topHigh.length > 0) {
      const f = topHigh[0] as { title: string; remediation: string | null }
      topAction = sanitizeLine(f.remediation || f.title, 200)
    }
  }

  return {
    websiteScans: webScanCount ?? 0,
    secretScans: secScanCount ?? 0,
    newFindings: webNew + secNew,
    newCritical,
    newHigh,
    resolved: resolvedCount ?? 0,
    posture: Array.isArray(latest) && latest.length > 0 ? (latest[0] as { score: number }).score : null,
    topAction,
  }
}

async function runWeekly(db: ReturnType<typeof createClient>): Promise<Response> {
  const weekStart = new Date()
  weekStart.setUTCHours(0, 0, 0, 0)
  const weekKey = weekStart.toISOString().slice(0, 10)
  const since = new Date(Date.now() - 7 * 24 * 60 * 60_000).toISOString()

  // Opted-in users with at least one scan in the past week and a verified
  // email — summaries are never sent to anyone else.
  const { data: prefsRows } = await db
    .from('notification_preferences')
    .select('user_id')
    .eq('weekly_summary', true)
    .eq('email_enabled', true)
    .limit(500)

  let considered = 0
  let created = 0
  let skipped = 0

  for (const pref of (prefsRows ?? []) as Array<{ user_id: string }>) {
    considered++
    const { count: c1 } = await db
      .from('website_scans')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', pref.user_id)
      .gte('created_at', since)
    const { count: c2 } = await db
      .from('scans')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', pref.user_id)
      .gte('created_at', since)
    const activity = (c1 ?? 0) + (c2 ?? 0)
    if (activity === 0) {
      skipped++
      continue
    }

    const stats = await computeWeekStats(db, pref.user_id)
    const prefs = await ensurePrefs(db, pref.user_id)
    const result = await createAndDeliver(db, pref.user_id, prefs, {
      userId: pref.user_id,
      eventType: 'weekly_summary',
      title: `Weekly security summary — ${weekKey}`,
      summary: `${stats.websiteScans + stats.secretScans} scans · ${stats.newFindings} new findings · posture ${stats.posture ?? '—'}.`,
      severity: 'info',
      relatedKind: null,
      relatedScanId: null,
      dedupeKey: `weekly:${pref.user_id}:${weekKey}`,
      payload: {
        severity: 'info',
        weekKey,
        rows: [
          ['Scans performed', String(stats.websiteScans + stats.secretScans)],
          ['New findings', String(stats.newFindings)],
          ['Critical / High (new)', `${stats.newCritical} / ${stats.newHigh}`],
          ['Resolved this week', String(stats.resolved)],
          ['Current posture', stats.posture === null ? 'No score yet' : `${stats.posture} / 100`],
        ],
        items: [`Recommended next action: ${stats.topAction}`],
        cta: { label: 'Open Security Overview', path: '/' },
        stats,
      },
    })
    if (result.created) created++
    else skipped++
  }

  log('weekly-pass', { considered, created, skipped })
  return json({ ok: true, considered, created, skipped })
}

// ---------------------------------------------------------------------------
// Retry pass (transient email failures only)
// ---------------------------------------------------------------------------

async function runRetry(db: ReturnType<typeof createClient>): Promise<Response> {
  const cutoff = new Date(Date.now() - RETRY_WINDOW_HOURS * 60 * 60_000).toISOString()
  const { data: failed } = await db
    .from('notification_events')
    .select('id, user_id, event_type, title, summary, payload')
    .eq('email_status', 'failed')
    .gte('created_at', cutoff)
    .order('created_at', { ascending: true })
    .limit(10)

  let retried = 0
  let skipped = 0
  for (const row of (failed ?? []) as EventRow[]) {
    const attempts = await emailAttempts(db, row.id)
    if (attempts >= MAX_EMAIL_ATTEMPTS) {
      skipped++
      continue
    }
    // Only retry transient failures (permanent errors are tagged "perm:").
    const { data: lastLog } = await db
      .from('notification_delivery_logs')
      .select('last_error')
      .eq('event_id', row.id)
      .eq('channel', 'email')
      .order('created_at', { ascending: false })
      .limit(1)
    const lastError = Array.isArray(lastLog) && lastLog.length > 0
      ? String((lastLog[0] as { last_error: string | null }).last_error ?? '')
      : ''
    if (lastError.startsWith('perm:')) {
      skipped++
      continue
    }

    const prefs = await ensurePrefs(db, row.user_id)
    const status = await deliverEmail(db, row, prefs)
    if (status === 'accepted' || status === 'failed') retried++
    else skipped++
  }
  log('retry-pass', { retried, skipped })
  return json({ ok: true, retried, skipped })
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function handleIngest(
  db: ReturnType<typeof createClient>,
  userId: string,
  body: { event_type?: string; related_scan_id?: string },
): Promise<Response> {
  const eventType = body.event_type as EventType
  if (!eventType || !CLIENT_EVENT_TYPES.includes(eventType)) {
    return json({ ok: false, code: 'invalid_event', error: 'Unsupported event type.' }, 400)
  }
  const scanId = body.related_scan_id
  if (!scanId || !/^[0-9a-f-]{36}$/i.test(scanId)) {
    return json({ ok: false, code: 'invalid_scan', error: 'related_scan_id is required.' }, 400)
  }

  if (await eventRateExceeded(db, userId)) {
    return json({ ok: false, code: 'rate_limited', error: 'Notification rate limit reached.' }, 429)
  }

  const result = eventType === 'website_scan_completed'
    ? await processWebsiteScan(db, userId, scanId)
    : await processSecretScan(db, userId, scanId)

  if (result.processed === 0 && result.duplicates === 0) {
    // Either the scan doesn't belong to the user (404 semantics — never
    // confirm existence) or nothing new to report.
    const { count } = await db
      .from(eventType === 'website_scan_completed' ? 'website_scans' : 'scans')
      .select('id', { count: 'exact', head: true })
      .eq('id', scanId)
      .eq('user_id', userId)
    if ((count ?? 0) === 0) {
      return json({ ok: false, code: 'not_found', error: 'Scan not found.' }, 404)
    }
    return json({ ok: true, status: 'duplicate', created: 0, duplicates: result.duplicates })
  }
  return json({
    ok: true,
    status: 'created',
    created: result.processed,
    duplicates: result.duplicates,
  })
}

async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS })
  if (req.method !== 'POST') return json({ ok: false, code: 'invalid', error: 'Method not allowed.' }, 405)

  let body: {
    action?: string
    event_type?: string
    related_scan_id?: string
    runId?: string
  }
  try {
    body = await req.json()
  } catch {
    return json({ ok: false, code: 'invalid', error: 'Invalid JSON body.' }, 400)
  }

  if (!SUPABASE_URL || !SERVICE_KEY) {
    console.error('[notifications] LEAKLENS_SERVICE_KEY or SUPABASE_URL missing')
    return json({ ok: false, code: 'config', error: 'Notification service is not configured.' }, 500)
  }

  const db = serviceClient()
  const action = body.action ?? 'ingest'

  // Provider status: authenticated users may ask whether email is configured
  // (boolean only — no secret material ever leaves the function).
  if (action === 'status') {
    const payload = jwtPayload(req)
    if (!payload?.sub) {
      return json({ ok: false, code: 'unauthorized', error: 'Sign in first.' }, 401)
    }
    return json({
      ok: true,
      provider_configured: Boolean(RESEND_API_KEY && FROM_EMAIL),
    })
  }

  // --- internal actions: scheduler secret (never in the browser) ---
  if (action === 'emit_scheduled' || action === 'retry' || action === 'weekly') {
    const presented = req.headers.get('x-leaklens-scheduler') ?? ''
    if (!SCHEDULER_SECRET || presented !== SCHEDULER_SECRET) {
      return json({ ok: false, code: 'forbidden', error: 'Scheduler access required.' }, 403)
    }
    if (action === 'retry') return runRetry(db)
    if (action === 'weekly') return runWeekly(db)
    const runId = body.runId
    if (!runId || !/^[0-9a-f-]{36}$/i.test(runId)) {
      return json({ ok: false, code: 'invalid_run', error: 'runId is required.' }, 400)
    }
    const result = await processScheduledRun(db, runId)
    return json({ ok: true, ...result })
  }

  // --- ingest: authenticated user, engine-derived content ---
  const payload = jwtPayload(req)
  if (!payload?.sub || (payload.role !== 'authenticated' && payload.role !== 'user')) {
    return json({ ok: false, code: 'unauthorized', error: 'Sign in to send notifications.' }, 401)
  }
  if (action !== 'ingest') {
    return json({ ok: false, code: 'invalid', error: 'Unknown action.' }, 400)
  }
  return handleIngest(db, payload.sub, body)
}

Deno.serve((req) =>
  handler(req).catch((err) => {
    log('unhandled-error', {
      reason: err instanceof Error ? err.name : 'unknown',
      status: err instanceof Error && 'status' in err ? (err as { status: number }).status : undefined,
    })
    return json({ ok: false, code: 'unhandled', error: 'Something went wrong. Please try again.' }, 500)
  }),
)
