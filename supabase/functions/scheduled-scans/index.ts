// =============================================================================
// scheduled-scans — Scheduled Automatic Scans execution engine (LeakLens)
//
// Deploy: supabase/functions/scheduled-scans (verify_jwt = true).
//
// Responsibilities
//   * action "execute" — called by the pg_cron scheduler every minute with a
//     service-role bearer token. Atomically claims due schedules
//     (claim_due_scan_schedules, FOR UPDATE SKIP LOCKED), revalidates domain
//     ownership, invokes the EXISTING website-scanner edge function over
//     HTTP (no second scanning engine), persists results with the existing
//     website_scans / website_findings tables, advances next_run_at.
//   * action "run" — Run Now, called from the browser with the user's own
//     JWT. Authorizes against the schedule owner, rate-limits, then follows
//     the exact same execution path. Never changes next_run_at.
//
// Security model
//   * Single-file by design (no cross-function imports): the scanner is
//     reused through its deployed HTTP endpoint with a service credential.
//   * Ownership is revalidated before EVERY execution: the stored DNS TXT
//     nonce must still publish at the domain (enforced inside
//     website-scanner), verification must be < 30 days old, and the domain
//     row must still belong to the schedule's user.
//   * SSRF / redirect / private-IP protections live in website-scanner and
//     are never bypassed. Only https://<verified-domain> is ever requested.
//   * Repeated PERMANENT failures (ownership revoked, blocked destination,
//     invalid input) auto-disable a schedule after 3 attempts; transient
//     failures (rate limit, unreachable) simply wait for the next window.
//   * Logging carries ids, domains and error codes only — never tokens,
//     findings content or raw infrastructure errors.
// =============================================================================

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'

const FUNCTIONS_URL = Deno.env.get('SUPABASE_URL') ?? ''
/** Bearer for calls into website-scanner. The publishable key (public by
 *  design, shipped in the client bundle) is sufficient — the scanner does
 *  no user-scoped work and enforces its own DNS/SSRF/rate limits. */
const SERVICE_KEY = Deno.env.get('LEAKLENS_SERVICE_KEY') ?? ''
/** Cron credential shared with the database (scheduler_secrets) — gates the
 *  "execute" action independently of any JWT. Never exposed to the browser. */
const SCHEDULER_SECRET = Deno.env.get('LEAKLENS_SCHEDULER_SECRET') ?? ''

/** Per-invocation scan budget (scanner enforces its own inner timeouts). */
const SCAN_TIMEOUT_MS = 50_000
/** A 'running' claim older than this is considered crashed and reclaimable. */
const STALE_CLAIM_MS = 10 * 60 * 1000
/** Minimum gap between two executions of the same schedule (any trigger). */
const RUN_COOLDOWN_MS = 60 * 1000
/** Ownership verification older than this must be renewed (product policy). */
const VERIFICATION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
/** Consecutive permanent failures before a schedule is paused automatically. */
const MAX_PERMANENT_FAILURES = 3

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

type ScanErrorCode = 'invalid' | 'forbidden' | 'blocked' | 'rate_limited' | 'unreachable'

interface ServerFinding {
  id: string
  category: string
  title: string
  status: string
  severity: string | null
  kind: string
  evidence: string
  why: string
  remediation: string | null
  docUrl: string | null
  affected: string
}

interface ScanReport {
  url: string
  domain: string
  scannedAt: string
  durationMs: number
  findings: ServerFinding[]
}

interface ScheduleRow {
  id: string
  user_id: string
  domain_id: string
  schedule_name: string | null
  frequency: 'daily' | 'weekly' | 'monthly'
  scheduled_time: string
  timezone: string
  next_run_at: string | null
  last_run_at: string | null
  last_status: string | null
  enabled: boolean
  consecutive_failures: number
  last_error: string | null
  created_at: string
}

interface DomainRow {
  id: string
  user_id: string
  domain: string
  verified_at: string
  verification_nonce: string | null
}

interface JwtPayload {
  sub?: string
  role?: string
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  })
}

/** Decode (do NOT verify — the platform already verified the JWT). */
function jwtPayload(req: Request): JwtPayload | null {
  const header = req.headers.get('Authorization') ?? ''
  const token = header.replace(/^Bearer\s+/i, '')
  if (!token) return null
  try {
    const part = token.split('.')[1]
    if (!part) return null
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    return JSON.parse(new TextDecoder().decode(bytes)) as JwtPayload
  } catch {
    return null
  }
}

function serviceClient(): SupabaseClient {
  return createClient(FUNCTIONS_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

/** Sanitized structured log line — ids, domains and codes only. */
function log(label: string, fields: Record<string, unknown>): void {
  console.log(`[scheduled-scans] ${label} ${JSON.stringify(fields)}`)
}

/** Short, user-safe error summary — no stacks, no tokens, no internals. */
function sanitizeError(code: string, message?: string): string {
  const clean = (message ?? '').replace(/\s+/g, ' ').slice(0, 160)
  return `${code}: ${clean}`.slice(0, 300)
}

type FailureClass = 'permanent' | 'transient'

/**
 * Mirror of computePostureScore (src/lib/websiteReport.ts) — kept inline
 * because platform edge functions deploy as single files. Affects only the
 * stored posture/trend values, never scanning or check results.
 */
const CATEGORY_WEIGHTS: Record<string, number> = {
  ssl: 25,
  headers: 25,
  dns: 15,
  exposure: 15,
  cookies: 10,
  webapp: 10,
}

function computePosture(findings: ServerFinding[]): { total: number; categories: Record<string, number> } {
  const categories: Record<string, number> = {}
  const usable: Array<{ category: string; score: number }> = []
  for (const category of Object.keys(CATEGORY_WEIGHTS)) {
    const own = findings.filter((f) => f.category === category)
    const passed = own.filter((f) => f.status === 'pass').length
    const warned = own.filter((f) => f.status === 'warn').length
    const failed = own.filter((f) => f.status === 'fail').length
    const applicable = passed + warned + failed
    if (applicable === 0) continue
    const score = Math.round((100 * (passed + 0.5 * warned)) / applicable)
    categories[category] = score
    usable.push({ category, score })
  }
  const weightSum = usable.reduce((sum, u) => sum + CATEGORY_WEIGHTS[u.category], 0)
  const total =
    weightSum === 0
      ? 0
      : Math.round(usable.reduce((sum, u) => sum + u.score * CATEGORY_WEIGHTS[u.category], 0) / weightSum)
  return { total, categories }
}

/**
 * Invoke the EXISTING website-scanner edge function (shared engine — SSRF
 * guards, DNS ownership revalidation, rate limits all apply).
 */
async function invokeScanner(
  domain: string,
  nonce: string,
): Promise<{ ok: true; report: ScanReport } | { ok: false; code: ScanErrorCode | 'infra'; error: string }> {
  try {
    const res = await fetch(`${FUNCTIONS_URL}/functions/v1/website-scanner`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${SERVICE_KEY}`,
        apikey: SERVICE_KEY,
      },
      body: JSON.stringify({ url: `https://${domain}`, domain, nonce, dkimSelectors: [] }),
      signal: AbortSignal.timeout(SCAN_TIMEOUT_MS),
    })
    const body = (await res.json().catch(() => null)) as
      | { ok: true; report: ScanReport }
      | { ok: false; code?: string; error?: string }
      | null
    if (body && body.ok === true && body.report) return { ok: true, report: body.report }
    if (body && body.ok === false) {
      const code = (body.code ?? 'unreachable') as ScanErrorCode
      if (code === 'invalid' || code === 'forbidden' || code === 'blocked' || code === 'rate_limited' || code === 'unreachable') {
        return { ok: false, code, error: body.error ?? 'scan rejected' }
      }
      return { ok: false, code: 'unreachable', error: body.error ?? 'scan rejected' }
    }
    return { ok: false, code: 'infra', error: `scanner responded with HTTP ${res.status}` }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (message.includes('Timeout') || message.includes('timeout')) {
      return { ok: false, code: 'unreachable', error: 'scanner timed out' }
    }
    return { ok: false, code: 'infra', error: 'scanner unreachable' }
  }
}

/** Persist a successful scan with the EXISTING tables + row shapes. */
async function persistScan(
  db: SupabaseClient,
  userId: string,
  report: ScanReport,
): Promise<{ scanId: string } | { error: string }> {
  const posture = computePosture(report.findings)
  const counts = {
    passed: report.findings.filter((f) => f.status === 'pass').length,
    warnings: report.findings.filter((f) => f.status === 'warn').length,
    failed: report.findings.filter((f) => f.status === 'fail').length,
  }
  const { data: scan, error } = await db
    .from('website_scans')
    .insert({
      user_id: userId,
      url: report.url,
      domain: report.domain,
      status: 'completed',
      mode: 'server',
      score: posture.total,
      category_scores: posture.categories,
      duration_ms: report.durationMs,
      checks_total: report.findings.length,
      passed: counts.passed,
      warnings: counts.warnings,
      failed: counts.failed,
    })
    .select('id')
    .single()
  if (error || !scan) return { error: `scan insert failed (${error?.code ?? 'no row'})` }

  if (report.findings.length > 0) {
    const rows = report.findings.map((f) => ({
      website_scan_id: scan.id,
      check_id: f.id,
      title: f.title,
      status: f.status,
      severity: f.severity,
      detail: f.evidence,
      remediation: f.remediation,
      category: f.category,
      kind: f.kind,
      evidence: f.evidence,
      why_it_matters: f.why,
      doc_url: f.docUrl,
      affected: f.affected,
    }))
    const { error: findingsError } = await db.from('website_findings').insert(rows)
    if (findingsError) {
      // Same contract as the client saver: never show a scan without a report.
      await db.from('website_scans').delete().eq('id', scan.id)
      return { error: `findings insert failed (${findingsError.code ?? 'unknown'})` }
    }
  }
  return { scanId: scan.id }
}

interface ExecOutcome {
  status: 'success' | 'failed'
  scanId: string | null
  errorSummary: string | null
  failureClass: FailureClass | null
}

/** Load + ownership-check the schedule's domain row (null = not ours). */
async function loadDomain(
  db: SupabaseClient,
  domainId: string,
  userId: string,
): Promise<{ row: DomainRow | null; dbError: boolean }> {
  const { data, error } = await db
    .from('website_domains')
    .select('id, user_id, domain, verified_at, verification_nonce')
    .eq('id', domainId)
    .limit(1)
  if (error) return { row: null, dbError: true }
  const row = (data?.[0] ?? null) as DomainRow | null
  if (!row || row.user_id !== userId) return { row: null, dbError: false }
  return { row, dbError: false }
}

/** Ownership revalidation + scan + persistence for ONE schedule. */
async function executeSchedule(
  db: SupabaseClient,
  schedule: ScheduleRow,
  runId: string,
  domain: DomainRow | null,
  domainDbError: boolean,
): Promise<ExecOutcome> {
  const startedAt = Date.now()
  const finish = async (outcome: ExecOutcome): Promise<ExecOutcome> => {
    const { error } = await db
      .from('scheduled_scan_runs')
      .update({
        status: outcome.status,
        scan_id: outcome.scanId,
        error_summary: outcome.errorSummary,
        finished_at: new Date().toISOString(),
        duration_ms: Date.now() - startedAt,
      })
      .eq('id', runId)
    if (error) {
      console.error(`[scheduled-scans] run ${runId} finalization failed code=${error.code ?? '?'}`)
    }
    return outcome
  }

  // --- revalidate: domain still exists, still ours, still verified --------
  if (domainDbError) {
    return finish({
      status: 'failed',
      scanId: null,
      errorSummary: sanitizeError('db', 'could not revalidate domain ownership'),
      failureClass: 'transient',
    })
  }
  if (!domain) {
    // FK cascade normally removes the schedule first — belt and braces.
    return finish({
      status: 'failed',
      scanId: null,
      errorSummary: sanitizeError('ownership', 'verified domain no longer exists for this schedule'),
      failureClass: 'permanent',
    })
  }
  if (!domain.verification_nonce || !domain.verification_nonce.trim()) {
    return finish({
      status: 'failed',
      scanId: null,
      errorSummary: sanitizeError('ownership', 'domain has no stored verification nonce — re-verify it'),
      failureClass: 'permanent',
    })
  }
  const ageMs = Date.now() - new Date(domain.verified_at).getTime()
  if (Number.isFinite(ageMs) && ageMs > VERIFICATION_MAX_AGE_MS) {
    return finish({
      status: 'failed',
      scanId: null,
      errorSummary: sanitizeError('ownership', 'verification expired — re-verify this domain in Website Security'),
      failureClass: 'permanent',
    })
  }

  // --- invoke the EXISTING scanner (DNS nonce revalidated server-side) ----
  const scanResult = await invokeScanner(domain.domain, domain.verification_nonce)
  if (!scanResult.ok) {
    const failureClass: FailureClass =
      scanResult.code === 'forbidden' || scanResult.code === 'blocked' || scanResult.code === 'invalid'
        ? 'permanent'
        : 'transient'
    return finish({
      status: 'failed',
      scanId: null,
      errorSummary: sanitizeError(scanResult.code, scanResult.error),
      failureClass,
    })
  }

  // --- persist with the existing persistence system -----------------------
  const persisted = await persistScan(db, schedule.user_id, scanResult.report)
  if ('error' in persisted) {
    return finish({
      status: 'failed',
      scanId: null,
      errorSummary: sanitizeError('persist', persisted.error),
      failureClass: 'transient',
    })
  }
  return finish({ status: 'success', scanId: persisted.scanId, errorSummary: null, failureClass: null })
}

/** Update the schedule row after an execution. Scheduled runs advance
 *  next_run_at; manual runs leave the regular cadence untouched. */
async function finalizeSchedule(
  db: SupabaseClient,
  schedule: ScheduleRow,
  outcome: ExecOutcome,
  trigger: 'scheduled' | 'manual',
): Promise<void> {
  const patch: Record<string, unknown> = {
    last_status: outcome.status,
    consecutive_failures:
      outcome.status === 'success'
        ? 0
        : outcome.failureClass === 'permanent'
          ? schedule.consecutive_failures + 1
          : schedule.consecutive_failures,
    last_error: outcome.errorSummary,
  }

  if (trigger === 'scheduled') {
    if (outcome.status === 'success') {
      const { data: nextRun, error: rpcError } = await db.rpc('scan_schedule_next_run', {
        p_frequency: schedule.frequency,
        p_time: schedule.scheduled_time,
        p_tz: schedule.timezone,
        p_anchor: schedule.created_at,
        p_after: new Date().toISOString(),
      })
      if (rpcError) {
        // Fall back to a conservative retry window rather than going dark.
        const fallback = new Date(Date.now() + 60 * 60 * 1000)
        patch.next_run_at = fallback.toISOString()
        console.error(`[scheduled-scans] next-run recompute failed code=${rpcError.code ?? '?'}`)
      } else {
        patch.next_run_at = nextRun
      }
    } else if (outcome.failureClass === 'transient') {
      // Advance the window (no tight retry loop) — one attempt per cadence.
      const { data: nextRun } = await db.rpc('scan_schedule_next_run', {
        p_frequency: schedule.frequency,
        p_time: schedule.scheduled_time,
        p_tz: schedule.timezone,
        p_anchor: schedule.created_at,
        p_after: new Date().toISOString(),
      })
      patch.next_run_at = nextRun ?? new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }
    // Permanent failures keep next_run_at unchanged only until the pause
    // threshold below; until then they also advance (checked next cadence).
    if (outcome.failureClass === 'permanent') {
      const { data: nextRun } = await db.rpc('scan_schedule_next_run', {
        p_frequency: schedule.frequency,
        p_time: schedule.scheduled_time,
        p_tz: schedule.timezone,
        p_anchor: schedule.created_at,
        p_after: new Date().toISOString(),
      })
      patch.next_run_at = nextRun ?? schedule.next_run_at
    }
  }

  // Retry limit: permanently invalid/unauthorized schedules are paused.
  if (
    outcome.status === 'failed' &&
    outcome.failureClass === 'permanent' &&
    patch.consecutive_failures >= MAX_PERMANENT_FAILURES
  ) {
    patch.enabled = false
    patch.next_run_at = null
    patch.last_error = sanitizeError(
      'paused',
      `paused after ${MAX_PERMANENT_FAILURES} ownership failures — ${outcome.errorSummary ?? ''}`.trim(),
    )
    console.log(`[scheduled-scans] schedule=${schedule.id} auto-paused reason=ownership`)
  }

  const { error } = await db.from('scan_schedules').update(patch).eq('id', schedule.id)
  if (error) {
    console.error(`[scheduled-scans] schedule=${schedule.id} finalize failed code=${error.code ?? '?'}`)
  }
}

/** Tell the centralized notification engine about a finished SCHEDULED run
 *  (server-to-server, scheduler secret). Never blocks or fails the scan. */
async function notifyEngine(runId: string): Promise<void> {
  try {
    const res = await fetch(`${FUNCTIONS_URL}/functions/v1/notifications`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${SERVICE_KEY}`,
        apikey: SERVICE_KEY,
        'x-leaklens-scheduler': SCHEDULER_SECRET,
      },
      body: JSON.stringify({ action: 'emit_scheduled', runId }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) log('notify-failed', { runId, status: res.status })
  } catch {
    log('notify-unreachable', { runId })
  }
}

/** Cron path: housekeeping → atomic claim → execute each → finalize. */
async function handleExecute(db: SupabaseClient): Promise<Response> {
  // Recover runs interrupted by a platform timeout/restart.
  await db
    .from('scheduled_scan_runs')
    .update({
      status: 'failed',
      error_summary: sanitizeError('interrupted', 'execution did not complete'),
      finished_at: new Date().toISOString(),
    })
    .eq('status', 'running')
    .lt('started_at', new Date(Date.now() - 15 * 60 * 1000).toISOString())

  const { data: claimed, error } = await db.rpc('claim_due_scan_schedules', { p_limit: 5 })
  if (error) {
    console.error(`[scheduled-scans] claim failed code=${error.code ?? '?'}`)
    return json({ ok: false, code: 'claim_failed', error: 'Could not claim due schedules.' }, 500)
  }
  const schedules = (claimed ?? []) as ScheduleRow[]
  if (schedules.length === 0) return json({ ok: true, claimed: 0 })

  let succeeded = 0
  let failed = 0
  for (const schedule of schedules) {
    try {
      const { row: domain, dbError } = await loadDomain(db, schedule.domain_id, schedule.user_id)
      const domainLabel = domain?.domain ?? 'unknown'

      const { data: runRow, error: runError } = await db
        .from('scheduled_scan_runs')
        .insert({
          schedule_id: schedule.id,
          user_id: schedule.user_id,
          domain: domainLabel,
          trigger_type: 'scheduled',
          status: 'running',
        })
        .select('id')
        .single()
      if (runError || !runRow) {
        // No run row: still finalize the schedule so it cannot stick.
        await finalizeSchedule(
          db,
          schedule,
          { status: 'failed', scanId: null, errorSummary: sanitizeError('db', 'could not record run'), failureClass: 'transient' },
          'scheduled',
        )
        failed += 1
        continue
      }

      const outcome = await executeSchedule(db, schedule, runRow.id, domain, dbError)
      await finalizeSchedule(db, schedule, outcome, 'scheduled')
      await notifyEngine(runRow.id)
      if (outcome.status === 'success') succeeded += 1
      else failed += 1
      console.log(
        `[scheduled-scans] schedule=${schedule.id} domain=${domainLabel} trigger=scheduled status=${outcome.status}` +
          (outcome.errorSummary ? ` error=${outcome.errorSummary.slice(0, 80)}` : ''),
      )
    } catch (e) {
      // One bad schedule must never stop the rest of the batch.
      failed += 1
      const message = e instanceof Error ? e.message : String(e)
      console.error(`[scheduled-scans] schedule=${schedule.id} unexpected failure: ${message.slice(0, 120)}`)
      await finalizeSchedule(
        db,
        schedule,
        { status: 'failed', scanId: null, errorSummary: sanitizeError('internal', 'execution error'), failureClass: 'transient' },
        'scheduled',
      )
    }
  }
  return json({ ok: true, claimed: schedules.length, succeeded, failed })
}

/** Run Now path: user JWT → owner check → cooldown/overlap guard → execute. */
async function handleRun(db: SupabaseClient, payload: JwtPayload, scheduleId: string): Promise<Response> {
  const uid = payload.sub
  if (!uid || (payload.role !== 'authenticated' && payload.role !== 'user')) {
    return json({ ok: false, code: 'unauthorized', error: 'Sign in to run a schedule.' }, 401)
  }
  if (!/^[0-9a-f-]{36}$/i.test(scheduleId)) {
    return json({ ok: false, code: 'invalid', error: 'Invalid schedule.' }, 400)
  }

  // Ownership read — a foreign schedule is indistinguishable from a missing
  // one (IDOR probe resistance).
  const { data: rows, error: readError } = await db
    .from('scan_schedules')
    .select('*')
    .eq('id', scheduleId)
    .eq('user_id', uid)
    .limit(1)
  if (readError) {
    return json({ ok: false, code: 'db', error: 'Could not load the schedule.' }, 500)
  }
  const schedule = (rows?.[0] ?? null) as ScheduleRow | null
  if (!schedule) return json({ ok: false, code: 'not_found', error: 'Schedule not found.' }, 404)

  // Rate limit: minimum gap between ANY two executions of this schedule.
  if (schedule.last_run_at && Date.now() - new Date(schedule.last_run_at).getTime() < RUN_COOLDOWN_MS) {
    return json(
      { ok: false, code: 'rate_limited', error: 'This schedule ran moments ago — try again in a minute.' },
      429,
    )
  }

  // Atomic claim: overlap guard + cooldown in one UPDATE (no double runs
  // against the cron path or a second Run Now click).
  const staleCutoff = new Date(Date.now() - STALE_CLAIM_MS).toISOString()
  const { data: claimedRows, error: claimError } = await db
    .from('scan_schedules')
    .update({ last_status: 'running', last_run_at: new Date().toISOString() })
    .eq('id', scheduleId)
    .eq('user_id', uid)
    .or(`last_status.is.null,last_status.neq.running,last_run_at.lt.${staleCutoff}`)
    .select('*')
  if (claimError) {
    return json({ ok: false, code: 'db', error: 'Could not start the run.' }, 500)
  }
  if (!claimedRows || claimedRows.length === 0) {
    return json(
      { ok: false, code: 'rate_limited', error: 'This schedule is already running — try again shortly.' },
      429,
    )
  }
  const claimed = claimedRows[0] as ScheduleRow

  const { row: domain, dbError } = await loadDomain(db, claimed.domain_id, uid)
  const domainLabel = domain?.domain ?? 'unknown'

  const { data: runRow, error: runError } = await db
    .from('scheduled_scan_runs')
    .insert({
      schedule_id: claimed.id,
      user_id: uid,
      domain: domainLabel,
      trigger_type: 'manual',
      status: 'running',
    })
    .select('id')
    .single()
  if (runError || !runRow) {
    await db
      .from('scan_schedules')
      .update({ last_status: 'failed', last_error: sanitizeError('db', 'could not record run') })
      .eq('id', claimed.id)
    return json({ ok: false, code: 'db', error: 'Could not record the run.' }, 500)
  }

  const outcome = await executeSchedule(db, claimed, runRow.id, domain, dbError)
  // Manual runs never touch next_run_at — the regular cadence is preserved.
  await finalizeSchedule(db, claimed, outcome, 'manual')
  console.log(
    `[scheduled-scans] schedule=${claimed.id} domain=${domainLabel} trigger=manual status=${outcome.status}` +
      (outcome.errorSummary ? ` error=${outcome.errorSummary.slice(0, 80)}` : ''),
  )

  if (outcome.status === 'success') {
    return json({ ok: true, runId: runRow.id, scanId: outcome.scanId })
  }
  const code =
    outcome.errorSummary?.startsWith('ownership') || outcome.errorSummary?.startsWith('forbidden')
      ? 'forbidden'
      : outcome.errorSummary?.startsWith('rate_limited')
        ? 'rate_limited'
        : 'scan_failed'
  const status = code === 'rate_limited' ? 429 : code === 'forbidden' ? 403 : 502
  return json(
    { ok: false, code, error: outcome.errorSummary ?? 'The scan did not complete.', runId: runRow.id },
    status,
  )
}

async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS })
  if (req.method !== 'POST') return json({ ok: false, code: 'invalid', error: 'Method not allowed.' }, 405)

  let body: { action?: string; scheduleId?: string }
  try {
    body = (await req.json()) as { action?: string; scheduleId?: string }
  } catch {
    return json({ ok: false, code: 'invalid', error: 'Invalid JSON body.' }, 400)
  }

  if (!FUNCTIONS_URL || !SERVICE_KEY) {
    console.error('[scheduled-scans] LEAKLENS_SERVICE_KEY or SUPABASE_URL missing')
    return json({ ok: false, code: 'config', error: 'Scheduler is not configured.' }, 500)
  }

  const db = serviceClient()

  if (body.action === 'execute') {
    // Scheduler-only: the pg_cron job presents a shared secret header
    // (stored in the database for the job and in this function's env —
    // never in the client bundle). The platform's verify_jwt still gates
    // the request; the secret gates the ACTION.
    const presented = req.headers.get('x-leaklens-scheduler') ?? ''
    if (!SCHEDULER_SECRET || presented !== SCHEDULER_SECRET) {
      return json({ ok: false, code: 'forbidden', error: 'Scheduler access required.' }, 403)
    }
    return handleExecute(db)
  }

  if (body.action === 'run') {
    if (typeof body.scheduleId !== 'string') {
      return json({ ok: false, code: 'invalid', error: 'scheduleId is required.' }, 400)
    }
    // Run Now: a real user JWT — validated by the platform (verify_jwt)
    // and decoded here for the owner check inside handleRun.
    const payload = jwtPayload(req)
    if (!payload?.sub) {
      return json({ ok: false, code: 'unauthorized', error: 'Sign in to run a schedule.' }, 401)
    }
    return handleRun(db, payload, body.scheduleId)
  }

  return json({ ok: false, code: 'invalid', error: 'Unknown action.' }, 400)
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
