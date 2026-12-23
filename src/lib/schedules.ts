/**
 * Scheduled Scans — client library.
 *
 * Contracts (same shape as the other LeakLens persistence modules):
 *   - Never throws; every failure resolves to a typed reason + detail.
 *   - Every write carries the session user_id (RLS is the enforcement
 *     layer; the client never supplies another user's ids).
 *   - computeNextRun() is a PREVIEW mirror of the database function
 *     scan_schedule_next_run() — the stored next_run_at computed by
 *     Postgres is authoritative; this keeps the UI honest before save.
 *   - Execution (Run Now) goes through the `scheduled-scans` edge
 *     function — a secure server-side path that revalidates ownership.
 */
import { ensureUserId, supabase } from './supabase'
import { getVerifiedSite } from './websiteScan'

// ---------------------------------------------------------------- types --

export type ScheduleFrequency = 'daily' | 'weekly' | 'monthly'
export type ScheduleLastStatus = 'success' | 'failed' | 'running' | null
export type RunTrigger = 'scheduled' | 'manual'
export type RunStatus = 'running' | 'success' | 'failed'

export interface ScanSchedule {
  id: string
  userId: string
  domainId: string
  scheduleName: string | null
  frequency: ScheduleFrequency
  /** Wall-clock local time as stored (HH:MM:SS). */
  scheduledTime: string
  timezone: string
  nextRunAt: string | null
  lastRunAt: string | null
  lastStatus: ScheduleLastStatus
  enabled: boolean
  consecutiveFailures: number
  lastError: string | null
  createdAt: string
}

export interface ScheduledRun {
  id: string
  scheduleId: string
  domain: string
  triggerType: RunTrigger
  status: RunStatus
  scanId: string | null
  errorSummary: string | null
  startedAt: string
  finishedAt: string | null
  durationMs: number | null
}

export interface ScheduleFormValues {
  scheduleName: string
  domainId: string
  frequency: ScheduleFrequency
  /** HH:MM (form) — normalised to HH:MM:SS on save. */
  scheduledTime: string
  timezone: string
  enabled: boolean
}

export interface SchedulableDomain {
  id: string
  domain: string
  verifiedAt: string
  /** DNS nonce needed by the server to revalidate ownership on execution. */
  nonce: string | null
  /** True when a nonce is available (stored server-side or in this browser). */
  schedulable: boolean
}

export type ScheduleReason =
  | 'demo'
  | 'auth'
  | 'load'
  | 'save'
  | 'duplicate'
  | 'validation'
  | 'not_found'
  | 'rate_limited'
  | 'forbidden'
  | 'scan_failed'
  | 'functions'
  | 'unavailable'

export type ScheduleActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: ScheduleReason; detail?: string }

export type LoadSchedulesResult =
  | { ok: true; schedules: ScanSchedule[]; runs: ScheduledRun[] }
  | { ok: false; reason: 'demo' | 'auth' | 'load'; detail?: string }

// ------------------------------------------------------- next-run math --

interface WallParts {
  y: number
  m: number // 1-12
  d: number
  h: number
  min: number
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/

/** Wall-clock parts of `date` in `timezone` (hourCycle h23 — no 24:00). */
function partsIn(date: Date, timezone: string): WallParts {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const get = (type: string): number => {
    const found = parts.find((p) => p.type === type)
    return found ? Number(found.value) : 0
  }
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), min: get('minute') }
}

/** UTC offset (ms) of `timezone` at the given instant. */
function offsetMs(at: Date, timezone: string): number {
  const p = partsIn(at, timezone)
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, 0, 0)
  return asUtc - at.getTime()
}

/**
 * Convert a local wall-clock time in `timezone` to a UTC instant.
 * Two-pass offset resolution handles DST; a local time inside a
 * spring-forward gap resolves to a valid instant (mirrors Postgres).
 */
function wallToUtc(p: WallParts, timezone: string): Date {
  const guess = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, 0, 0)
  const off1 = offsetMs(new Date(guess), timezone)
  let ts = guess - off1
  const off2 = offsetMs(new Date(ts), timezone)
  if (off2 !== off1) ts = guess - off2
  return new Date(ts)
}

function weekday(p: WallParts): number {
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() // 0=Sun
}

function addDays(p: WallParts, days: number): { y: number; m: number; d: number } {
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + days))
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

function addMonths(y: number, m: number, months: number): { y: number; m: number } {
  const total = (y * 12 + (m - 1)) + months
  return { y: Math.floor(total / 12), m: (total % 12) + 1 }
}

/**
 * Next execution instant (UTC) for a schedule.
 *  - daily:   next occurrence of scheduledTime strictly after `after`
 *  - weekly:  next occurrence on the ANCHOR's weekday (creation weekday)
 *  - monthly: next occurrence on the ANCHOR's day-of-month, clamped to each
 *             month's length (Jan 31 → Feb 28 → Mar 31 — anchor never drifts)
 * Mirror of public.scan_schedule_next_run() in migration 0006.
 */
export function computeNextRun(input: {
  frequency: ScheduleFrequency
  scheduledTime: string
  timezone: string
  anchor: Date
  after: Date
}): Date {
  const timeMatch = TIME_RE.exec(input.scheduledTime)
  if (!timeMatch) throw new Error('invalid scheduled time')
  const h = Number(timeMatch[1])
  const min = Number(timeMatch[2])

  const local = partsIn(input.after, input.timezone)
  const anchor = partsIn(input.anchor, input.timezone)
  const at = (ymd: { y: number; m: number; d: number }): Date =>
    wallToUtc({ ...ymd, h, min }, input.timezone)

  if (input.frequency === 'daily') {
    let cand = at(local)
    if (cand.getTime() <= input.after.getTime()) cand = at(addDays(local, 1))
    return cand
  }

  if (input.frequency === 'weekly') {
    const delta = (weekday(anchor) - weekday(local) + 7) % 7
    let cand = at(addDays(local, delta))
    if (cand.getTime() <= input.after.getTime()) cand = at(addDays(local, delta + 7))
    return cand
  }

  // monthly
  const dom = anchor.d
  for (let i = 0; i < 14; i += 1) {
    const { y, m } = addMonths(local.y, local.m, i)
    const d = Math.min(dom, daysInMonth(y, m))
    const cand = at({ y, m, d })
    if (cand.getTime() > input.after.getTime()) return cand
  }
  /* c8 ignore next */
  return at(addDays(local, 30)) // unreachable — loop always returns
}

// ----------------------------------------------------------- helpers --

export function normalizeTime(value: string): string | null {
  const m = TIME_RE.exec(value.trim())
  if (!m) return null
  return `${m[1]}:${m[2]}:00`
}

export function isValidTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** Common IANA zones offered in the form (browser still validates). */
export const TIMEZONE_OPTIONS: string[] = [
  'UTC',
  'Asia/Kolkata',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Asia/Dubai',
  'Asia/Karachi',
  'Asia/Shanghai',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Madrid',
  'Europe/Moscow',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Australia/Sydney',
  'Pacific/Auckland',
]

export const FREQUENCY_LABELS: Record<ScheduleFrequency, string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
}

export function frequencyLabel(frequency: ScheduleFrequency): string {
  return FREQUENCY_LABELS[frequency] ?? frequency
}

/** Preview next run for a form (anchor = now, matching server semantics). */
export function previewNextRun(values: Pick<ScheduleFormValues, 'frequency' | 'scheduledTime' | 'timezone'>, now = new Date()): Date | null {
  const time = normalizeTime(values.scheduledTime)
  if (!time || !isValidTimeZone(values.timezone)) return null
  try {
    return computeNextRun({
      frequency: values.frequency,
      scheduledTime: time,
      timezone: values.timezone,
      anchor: now,
      after: now,
    })
  } catch {
    return null
  }
}

// --------------------------------------------------------- validation --

export type ScheduleFormErrors = Partial<Record<'scheduleName' | 'domainId' | 'frequency' | 'scheduledTime' | 'timezone' | 'form', string>>

export function validateScheduleForm(
  values: ScheduleFormValues,
  ctx: { domains: SchedulableDomain[]; existing: ScanSchedule[]; editingId?: string },
): ScheduleFormErrors {
  const errors: ScheduleFormErrors = {}

  const name = values.scheduleName.trim()
  if (name.length > 80) errors.scheduleName = 'Keep the name under 80 characters.'

  if (!values.domainId) {
    errors.domainId = 'Choose a verified website.'
  } else {
    const domain = ctx.domains.find((d) => d.id === values.domainId)
    if (!domain) {
      errors.domainId = 'That website is not in your verified list.'
    } else if (!domain.schedulable || !domain.nonce) {
      errors.domainId = 'Ownership verification for this website is incomplete — re-verify it first.'
    }
  }

  if (!values.frequency || !['daily', 'weekly', 'monthly'].includes(values.frequency)) {
    errors.frequency = 'Choose a frequency.'
  }

  if (!normalizeTime(values.scheduledTime)) {
    errors.scheduledTime = 'Enter a valid time (HH:MM).'
  }

  if (!isValidTimeZone(values.timezone)) {
    errors.timezone = 'Choose a valid time zone.'
  }

  // Duplicate ACTIVE schedule for the same domain + configuration.
  if (values.enabled && !errors.domainId && !errors.frequency && !errors.scheduledTime && !errors.timezone) {
    const time = normalizeTime(values.scheduledTime)
    const dup = ctx.existing.some(
      (s) =>
        s.id !== ctx.editingId &&
        s.enabled &&
        s.domainId === values.domainId &&
        s.frequency === values.frequency &&
        s.scheduledTime === time &&
        s.timezone === values.timezone,
    )
    if (dup) {
      errors.form = 'An active schedule with this website, frequency, time and time zone already exists.'
    }
  }

  return errors
}

// ------------------------------------------------------------ loaders --

function mapSchedule(row: Record<string, unknown>): ScanSchedule {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    domainId: String(row.domain_id),
    scheduleName: (row.schedule_name as string | null) ?? null,
    frequency: row.frequency as ScheduleFrequency,
    scheduledTime: String(row.scheduled_time ?? '09:00:00'),
    timezone: String(row.timezone ?? 'UTC'),
    nextRunAt: (row.next_run_at as string | null) ?? null,
    lastRunAt: (row.last_run_at as string | null) ?? null,
    lastStatus: (row.last_status as ScheduleLastStatus) ?? null,
    enabled: Boolean(row.enabled),
    consecutiveFailures: Number(row.consecutive_failures ?? 0),
    lastError: (row.last_error as string | null) ?? null,
    createdAt: String(row.created_at ?? ''),
  }
}

function mapRun(row: Record<string, unknown>): ScheduledRun {
  return {
    id: String(row.id),
    scheduleId: String(row.schedule_id),
    domain: String(row.domain ?? ''),
    triggerType: row.trigger_type as RunTrigger,
    status: row.status as RunStatus,
    scanId: (row.scan_id as string | null) ?? null,
    errorSummary: (row.error_summary as string | null) ?? null,
    startedAt: String(row.started_at ?? ''),
    finishedAt: (row.finished_at as string | null) ?? null,
    durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
  }
}

function authError(): { ok: false; reason: 'auth'; detail: string } {
  return { ok: false, reason: 'auth', detail: 'could not establish an authenticated session' }
}

/** Schedules + recent activity for the signed-in user. */
export async function loadSchedules(): Promise<LoadSchedulesResult> {
  if (!supabase) return { ok: false, reason: 'demo' }
  try {
    const userId = await ensureUserId()
    if (!userId) return authError()

    const [schedRes, runsRes] = await Promise.all([
      supabase
        .from('scan_schedules')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false }),
      supabase
        .from('scheduled_scan_runs')
        .select('*')
        .eq('user_id', userId)
        .order('started_at', { ascending: false })
        .limit(12),
    ])

    if (schedRes.error) {
      return { ok: false, reason: 'load', detail: schedRes.error.message }
    }
    if (runsRes.error) {
      return { ok: false, reason: 'load', detail: runsRes.error.message }
    }
    return {
      ok: true,
      schedules: ((schedRes.data ?? []) as Record<string, unknown>[]).map(mapSchedule),
      runs: ((runsRes.data ?? []) as Record<string, unknown>[]).map(mapRun),
    }
  } catch (e) {
    return { ok: false, reason: 'load', detail: e instanceof Error ? e.message : String(e) }
  }
}

/** Verified domains, merged with this browser's stored DNS nonces. */
export async function loadSchedulableDomains(): Promise<
  { ok: true; domains: SchedulableDomain[] } | { ok: false; reason: 'demo' | 'auth' | 'load'; detail?: string }
> {
  if (!supabase) return { ok: false, reason: 'demo' }
  try {
    const userId = await ensureUserId()
    if (!userId) return authError()

    const { data, error } = await supabase
      .from('website_domains')
      .select('id, domain, verified_at, verification_nonce')
      .eq('user_id', userId)
      .order('domain', { ascending: true })
    if (error) return { ok: false, reason: 'load', detail: error.message }

    const domains: SchedulableDomain[] = ((data ?? []) as Record<string, unknown>[]).map((row) => {
      const stored = (row.verification_nonce as string | null) ?? null
      const local = getVerifiedSite(String(row.domain))
      const nonce = stored && stored.trim() ? stored : local
      return {
        id: String(row.id),
        domain: String(row.domain),
        verifiedAt: String(row.verified_at ?? ''),
        nonce,
        schedulable: Boolean(nonce),
      }
    })
    return { ok: true, domains }
  } catch (e) {
    return { ok: false, reason: 'load', detail: e instanceof Error ? e.message : String(e) }
  }
}

// --------------------------------------------------------------- CRUD --

/**
 * Create a schedule. First persists the DNS verification nonce onto the
 * user's own website_domains row (server requires it for execution
 * revalidation), then inserts the schedule — RLS + DB trigger re-verify
 * domain ownership server-side regardless of what the browser sent.
 */
export async function createSchedule(
  values: ScheduleFormValues,
  domain: SchedulableDomain,
): Promise<ScheduleActionResult<ScanSchedule>> {
  if (!supabase) return { ok: false, reason: 'demo' }
  try {
    const userId = await ensureUserId()
    if (!userId) return { ok: false, reason: 'auth', detail: 'not signed in' }

    const time = normalizeTime(values.scheduledTime)
    if (!time || !isValidTimeZone(values.timezone)) {
      return { ok: false, reason: 'validation', detail: 'invalid time or time zone' }
    }

    // Persist the nonce (public DNS value) so ANY device can execute this
    // schedule server-side. Failure here would doom every future run.
    if (domain.nonce) {
      const { error: nonceError } = await supabase.from('website_domains').upsert(
        { user_id: userId, domain: domain.domain, verification_nonce: domain.nonce },
        { onConflict: 'user_id,domain' },
      )
      if (nonceError) {
        return { ok: false, reason: 'save', detail: `could not store verification: ${nonceError.message}` }
      }
    }

    const { data, error } = await supabase
      .from('scan_schedules')
      .insert({
        user_id: userId,
        domain_id: values.domainId,
        schedule_name: values.scheduleName.trim() || null,
        frequency: values.frequency,
        scheduled_time: time,
        timezone: values.timezone,
        enabled: values.enabled,
      })
      .select('*')
      .single()

    if (error) {
      if (error.code === '23505') {
        return { ok: false, reason: 'duplicate', detail: 'an active schedule with this configuration exists' }
      }
      if (error.code === '42501') {
        return { ok: false, reason: 'forbidden', detail: 'this website cannot be scheduled (ownership check failed)' }
      }
      return { ok: false, reason: 'save', detail: error.message }
    }
    if (!data) return { ok: false, reason: 'save', detail: 'insert returned no row' }
    return { ok: true, data: mapSchedule(data as Record<string, unknown>) }
  } catch (e) {
    return { ok: false, reason: 'save', detail: e instanceof Error ? e.message : String(e) }
  }
}

/** Edit configuration only — execution fields are server-managed. */
export async function updateSchedule(
  id: string,
  patch: Partial<ScheduleFormValues>,
  domain?: SchedulableDomain,
): Promise<ScheduleActionResult<ScanSchedule>> {
  if (!supabase) return { ok: false, reason: 'demo' }
  try {
    const userId = await ensureUserId()
    if (!userId) return { ok: false, reason: 'auth', detail: 'not signed in' }

    const row: Record<string, unknown> = {}
    if (patch.scheduleName !== undefined) row.schedule_name = patch.scheduleName.trim() || null
    if (patch.domainId !== undefined) row.domain_id = patch.domainId
    if (patch.frequency !== undefined) row.frequency = patch.frequency
    if (patch.scheduledTime !== undefined) {
      const time = normalizeTime(patch.scheduledTime)
      if (!time) return { ok: false, reason: 'validation', detail: 'invalid time' }
      row.scheduled_time = time
    }
    if (patch.timezone !== undefined) {
      if (!isValidTimeZone(patch.timezone)) return { ok: false, reason: 'validation', detail: 'invalid time zone' }
      row.timezone = patch.timezone
    }
    if (patch.enabled !== undefined) row.enabled = patch.enabled
    if (Object.keys(row).length === 0) return { ok: false, reason: 'validation', detail: 'nothing to update' }

    if (domain?.nonce && patch.domainId) {
      await supabase
        .from('website_domains')
        .upsert(
          { user_id: userId, domain: domain.domain, verification_nonce: domain.nonce },
          { onConflict: 'user_id,domain' },
        )
    }

    const { data, error } = await supabase
      .from('scan_schedules')
      .update(row)
      .eq('id', id)
      .eq('user_id', userId)
      .select('*')
    if (error) {
      if (error.code === '23505') {
        return { ok: false, reason: 'duplicate', detail: 'an active schedule with this configuration exists' }
      }
      if (error.code === '42501') {
        return { ok: false, reason: 'forbidden', detail: 'execution fields are managed by the scheduler' }
      }
      return { ok: false, reason: 'save', detail: error.message }
    }
    const rowOut = (data as Record<string, unknown>[] | null)?.[0]
    if (!rowOut) return { ok: false, reason: 'not_found', detail: 'schedule not found' }
    return { ok: true, data: mapSchedule(rowOut) }
  } catch (e) {
    return { ok: false, reason: 'save', detail: e instanceof Error ? e.message : String(e) }
  }
}

export async function deleteSchedule(id: string): Promise<ScheduleActionResult<{ id: string }>> {
  if (!supabase) return { ok: false, reason: 'demo' }
  try {
    const userId = await ensureUserId()
    if (!userId) return { ok: false, reason: 'auth', detail: 'not signed in' }
    const { error } = await supabase.from('scan_schedules').delete().eq('id', id).eq('user_id', userId)
    if (error) return { ok: false, reason: 'save', detail: error.message }
    return { ok: true, data: { id } }
  } catch (e) {
    return { ok: false, reason: 'save', detail: e instanceof Error ? e.message : String(e) }
  }
}

export async function setScheduleEnabled(
  id: string,
  enabled: boolean,
): Promise<ScheduleActionResult<ScanSchedule>> {
  return updateSchedule(id, { enabled })
}

// ------------------------------------------------------------ run now --

/**
 * Run Now — server-side execution through the `scheduled-scans` edge
 * function (verifies the caller owns the schedule, rate-limits, then
 * revalidates domain ownership before scanning). Does NOT change the
 * schedule's regular next_run_at.
 */
export async function runScheduleNow(
  id: string,
): Promise<ScheduleActionResult<{ runId: string; scanId: string | null }>> {
  if (!supabase) return { ok: false, reason: 'demo' }
  try {
    const userId = await ensureUserId()
    if (!userId) return { ok: false, reason: 'auth', detail: 'not signed in' }

    const { data, error } = await supabase.functions.invoke('scheduled-scans', {
      body: { action: 'run', scheduleId: id },
      timeout: 120_000,
    })

    if (error) {
      const body = await extractErrorBody(error)
      if (body?.code === 'rate_limited') {
        return { ok: false, reason: 'rate_limited', detail: body.error }
      }
      if (body?.code === 'not_found') return { ok: false, reason: 'not_found', detail: 'schedule not found' }
      if (body?.code === 'forbidden') {
        return { ok: false, reason: 'forbidden', detail: body.error ?? 'ownership revalidation failed' }
      }
      if (body?.code === 'scan_failed') {
        return { ok: false, reason: 'scan_failed', detail: body.error }
      }
      if (body?.code === 'unavailable' || body?.code === 'config') {
        return { ok: false, reason: 'unavailable', detail: body.error }
      }
      const message = error instanceof Error ? error.message : String(error)
      if (/Failed to fetch|404|functions/i.test(message)) {
        return { ok: false, reason: 'unavailable', detail: 'the scheduled-scan service is not deployed' }
      }
      return { ok: false, reason: 'functions', detail: message }
    }

    const body = data as { ok?: boolean; runId?: string; scanId?: string | null; error?: string }
    if (!body || body.ok !== true || !body.runId) {
      return { ok: false, reason: 'scan_failed', detail: body?.error ?? 'no run recorded' }
    }
    return { ok: true, data: { runId: body.runId, scanId: body.scanId ?? null } }
  } catch (e) {
    return { ok: false, reason: 'functions', detail: e instanceof Error ? e.message : String(e) }
  }
}

async function extractErrorBody(error: unknown): Promise<{ code?: string; error?: string } | null> {
  try {
    const ctx = (error as { context?: { json?: () => Promise<unknown> } }).context
    if (ctx && typeof ctx.json === 'function') {
      return (await ctx.json()) as { code?: string; error?: string }
    }
  } catch {
    /* non-JSON body */
  }
  return null
}

// ------------------------------------------------------ dashboard view --

export interface ScheduleOverview {
  total: number
  active: number
  next: ScanSchedule | null
  lastRun: ScheduledRun | null
}

/** Compact summary for the Dashboard strip (schedules + latest run). */
export async function loadScheduleOverview(): Promise<
  { ok: true; data: ScheduleOverview } | { ok: false; reason: 'demo' | 'auth' | 'load'; detail?: string }
> {
  if (!supabase) return { ok: false, reason: 'demo' }
  try {
    const userId = await ensureUserId()
    if (!userId) return authError()

    const [schedRes, runRes] = await Promise.all([
      supabase.from('scan_schedules').select('*').eq('user_id', userId),
      supabase
        .from('scheduled_scan_runs')
        .select('*')
        .eq('user_id', userId)
        .order('started_at', { ascending: false })
        .limit(1),
    ])
    if (schedRes.error) return { ok: false, reason: 'load', detail: schedRes.error.message }
    if (runRes.error) return { ok: false, reason: 'load', detail: runRes.error.message }

    const schedules = ((schedRes.data ?? []) as Record<string, unknown>[]).map(mapSchedule)
    const next =
      schedules
        .filter((s) => s.enabled && s.nextRunAt)
        .sort((a, b) => String(a.nextRunAt).localeCompare(String(b.nextRunAt)))[0] ?? null
    const lastRun = ((runRes.data ?? []) as Record<string, unknown>[]).map(mapRun)[0] ?? null
    return {
      ok: true,
      data: {
        total: schedules.length,
        active: schedules.filter((s) => s.enabled).length,
        next,
        lastRun,
      },
    }
  } catch (e) {
    return { ok: false, reason: 'load', detail: e instanceof Error ? e.message : String(e) }
  }
}
