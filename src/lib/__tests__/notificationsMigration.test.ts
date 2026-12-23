/**
 * Notifications migration + engine source audit (static).
 *
 * The edge engine runs on the platform (Deno) and is exercised end-to-end
 * through deployed probes; these tests pin the security-relevant source
 * properties that must never regress: schema shape, RLS/grants, idempotency
 * backbone, recipient resolution, provider gating, sanitization, masking,
 * retry policy, and the scheduled-scan integration point.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const migration = readFileSync('supabase/migrations/0007_notifications.sql', 'utf8')
const engine = readFileSync('supabase/functions/notifications/index.ts', 'utf8')
const scheduler = readFileSync('supabase/functions/scheduled-scans/index.ts', 'utf8')
const clientSrc = [
  'src/lib/notifications.ts',
  'src/components/notifications/NotificationBell.tsx',
  'src/components/settings/NotificationSection.tsx',
]
  .map((p) => readFileSync(p, 'utf8'))
  .join('\n')

describe('migration 0007 — schema', () => {
  it('creates exactly the three required tables', () => {
    for (const t of ['notification_preferences', 'notification_events', 'notification_delivery_logs']) {
      expect(migration).toMatch(new RegExp(`create table (if not exists )?public\\.${t}\\b`))
    }
  })

  it('events carry the required delivery columns', () => {
    for (const col of ['provider', 'provider_message_id', 'delivery_status', 'attempt_count', 'last_error']) {
      expect(migration).toMatch(new RegExp(`\\b${col}\\b`))
    }
  })

  it('never stores credential material in app tables', () => {
    // No API-key-ish columns anywhere in the notification schema.
    const tableBlocks = migration
      .split(/create table/i)
      .slice(1)
      .join('\n')
      .split(/commit;/i)[0]
    expect(tableBlocks).not.toMatch(/\b(api_key|apikey|secret_key|token|password)\b\s+text/i)
  })

  it('constrains enums/statuses and counts', () => {
    expect(migration).toMatch(/attempt_count\s+integer not null default 1/i)
    expect(migration).toMatch(/channel\s+text\s+check|check\s*\([^)]*channel/i)
    expect(migration).toMatch(/delivery_status/)
    expect(migration).toMatch(/event_type/)
  })

  it('scopes every table to its owner under RLS', () => {
    expect(migration.match(/enable row level security/gi)?.length).toBe(3)
    expect(migration).toContain('policy "notification_preferences_owner_all"')
    expect(migration).toContain('policy "notification_events_owner_select"')
    expect(migration).toContain('policy "notification_events_owner_read_update"')
    expect(migration).toContain('policy "notification_delivery_logs_owner_select"')
    expect(migration.match(/auth\.uid\(\)\s*=\s*user_id/g)?.length).toBeGreaterThanOrEqual(4)
  })

  it('denies authenticated users write access to events and logs', () => {
    // Grants: events → SELECT only (+ column-level read_at UPDATE);
    // logs → SELECT only; prefs → full CRUD.
    const grantIdx = migration.search(/grant\s+select\s+on\s+public\.notification_events/i)
    expect(grantIdx).toBeGreaterThan(-1)
    const grantSection = migration.slice(grantIdx)
    expect(grantSection).toMatch(/grant\s+select\s+on\s+public\.notification_events\s+to\s+authenticated/i)
    expect(grantSection).not.toMatch(/grant\s+(insert|delete|update)\s+on\s+public\.notification_events\s+to\s+(authenticated|anon)/i)
    expect(grantSection).not.toMatch(/grant\s+(insert|delete|update)\s+on\s+public\.notification_delivery_logs\s+to\s+(authenticated|anon)/i)
    expect(grantSection).toMatch(/grant\s+update\s+\(\s*read_at\s*\)\s+on\s+public\.notification_events\s+to\s+authenticated/i)
  })

  it('makes idempotency a database invariant', () => {
    expect(migration).toMatch(/unique\s*\(\s*user_id\s*,\s*dedupe_key\s*\)/i)
  })

  it('recipient lookup is SECURITY DEFINER and service-role only', () => {
    expect(migration).toMatch(/function public\.notification_recipient_for_user/i)
    expect(migration).toMatch(/security definer/i)
    expect(migration).toMatch(/revoke execute on function public\.notification_recipient_for_user\(uuid\) from authenticated/i)
    expect(migration).toMatch(/grant execute on function public\.notification_recipient_for_user\(uuid\) to service_role/i)
    expect(migration).toMatch(/from auth\.users/)
  })

  it('updates updated_at via trigger', () => {
    expect(migration).toMatch(/create trigger notification_preferences_updated_at/i)
  })
})

describe('engine source — security invariants', () => {
  it('accepts only the two client-forgeable event types from the browser', () => {
    expect(engine).toMatch(/const CLIENT_EVENT_TYPES[^=]*=\s*\[\s*'website_scan_completed',\s*'secret_leak'\s*\]/)
    expect(engine).toMatch(/!CLIENT_EVENT_TYPES\.includes\(eventType\)/)
  })

  it('gates scheduler actions behind the shared secret header', () => {
    expect(engine).toMatch(/action === 'emit_scheduled' \|\| action === 'retry' \|\| action === 'weekly'/)
    expect(engine).toMatch(/presented !== SCHEDULER_SECRET/)
    expect(engine).toMatch(/Scheduler access required\./)
  })

  it('requires an authenticated JWT for ingest and status', () => {
    expect(engine).toMatch(/payload\.role !== 'authenticated' && payload\.role !== 'user'/)
    expect(engine).toMatch(/code: 'unauthorized'/)
  })

  it('resolves recipients only through the service-side rpc', () => {
    expect(engine).toMatch(/db\.rpc\('notification_recipient_for_user'/)
    // The request body never carries a recipient.
    expect(engine).not.toMatch(/body\.(email|to|recipient)/)
    expect(engine).not.toMatch(/schema\('auth'\)/)
  })

  it('strips CR/LF from every dynamic value (header-injection proof)', () => {
    expect(engine).toMatch(/function sanitizeLine[\s\S]*?\\r\\n\\u0000/)
    expect(engine).toMatch(/const subject = sanitizeLine\(/)
    // Titles and summaries pass through sanitizeLine before insert.
    expect(engine).toMatch(/title: sanitizeLine\(input\.title, 160\)/)
    expect(engine).toMatch(/summary: sanitizeLine\(input\.summary, 300\)/)
  })

  it('records provider_not_configured and never claims delivery without a key', () => {
    expect(engine).toMatch(/if \(!RESEND_API_KEY \|\| !FROM_EMAIL\)/)
    expect(engine).toMatch(/'provider_not_configured'/)
    // Delivery status only becomes accepted after a successful provider call.
    expect(engine).toMatch(/if \(outcome\.ok\)[\s\S]{0,200}email_status: 'accepted'/)
    expect(engine).not.toMatch(/email_status: 'accepted'[\s\S]{0,80}sendEmail/)
  })

  it('requires a verified recipient before sending', () => {
    expect(engine).toMatch(/if \(!recipient\.verified\)/)
    expect(engine).toMatch(/email not verified/)
  })

  it('has a dedupe key for every event type it can emit', () => {
    for (const key of [
      'wscan:',
      'critical:',
      'high:',
      'posture:',
      'secret:',
      'critical:secret:',
      'schedfail',
      'schedok',
      'weekly:',
    ]) {
      expect(engine).toContain(key)
    }
  })

  it('rate limits events and emails separately', () => {
    expect(engine).toMatch(/EVENTS_PER_HOUR_LIMIT = 30/)
    expect(engine).toMatch(/EMAILS_PER_HOUR_LIMIT = 5/)
    expect(engine).toMatch(/await eventRateExceeded/)
    expect(engine).toMatch(/await emailRateExceeded/)
  })

  it('retries only transient failures, capped, within a window', () => {
    expect(engine).toMatch(/MAX_EMAIL_ATTEMPTS = 3/)
    expect(engine).toMatch(/RETRY_WINDOW_HOURS = 24/)
    expect(engine).toMatch(/lastError\.startsWith\('perm:'\)/)
    expect(engine).toMatch(/attempts >= MAX_EMAIL_ATTEMPTS/)
  })

  it('renders every required template branch', () => {
    for (const t of [
      'critical_finding',
      'secret_leak',
      'website_scan_completed',
      'scheduled_scan_failed',
      'scheduled_scan_completed',
      'weekly_summary',
      'posture_change',
    ]) {
      expect(engine).toContain(`'${t}'`)
    }
    // Branding + responsive viewport in the shared layout.
    expect(engine).toContain('LeakLens')
    expect(engine).toContain('name="viewport"')
    expect(engine).toContain('Manage notification preferences')
  })

  it('never renders unmasked secret values', () => {
    // Only scan_findings.masked_value reaches template items.
    expect(engine).toMatch(/masked_value/)
    expect(engine).not.toMatch(/raw_value|secret_value|full_secret/)
  })

  it('weekly summaries use real stats and a dated dedupe key', () => {
    expect(engine).toMatch(/dedupeKey: `weekly:\$\{pref\.user_id\}:\$\{weekKey\}`/)
    expect(engine).toMatch(/function computeWeekStats/)
    expect(engine).toMatch(/Recommended next action/)
    expect(engine).toMatch(/eq\('weekly_summary', true\)/)
    // Finding counts scoped through owner scans (no user_id on finding tables).
    expect(engine).toMatch(/\.in\('website_scan_id', webIds\)/)
    expect(engine).toMatch(/\.in\('scan_id', secIds\)/)
  })

  it('handles provider/DB failures without crashing the action', () => {
    expect(engine).toMatch(/handler\(req\)\.catch/)
    expect(engine).toMatch(/code: 'unhandled'/)
    expect(engine).toMatch(/event-insert-failed/)
  })
})

describe('scheduled-scans integration', () => {
  it('notifies the engine after every scheduled finalization', () => {
    expect(scheduler).toMatch(/await finalizeSchedule\(db, schedule, outcome, 'scheduled'\)\s*\n\s*await notifyEngine\(runRow\.id\)/)
    expect(scheduler).toMatch(/action: 'emit_scheduled'/)
    // Manual runs are visible in the UI and must not notify.
    expect(scheduler).not.toMatch(/notifyEngine\(runRow\.id\)\s*\n\s*if \(outcome\.status === 'success'\) \{\s*\n\s*return json\(\{ ok: true, runId: runRow\.id/)
  })
})

describe('client source — no secrets, no browser sending', () => {
  it('never references provider credentials', () => {
    // The env var NAME may appear in setup copy; key material, the provider
    // API host and service credentials must never reach client sources.
    expect(clientSrc).not.toMatch(/api\.resend\.com|LEAKLENS_FROM_EMAIL|LEAKLENS_SERVICE_KEY|sk_live_|Bearer\s+[A-Za-z0-9_-]{20,}/i)
  })

  it('never fetches preferences or events before the panel/section asks', () => {
    // The bell loads lazily on open; the section loads on Settings mount.
    expect(clientSrc).toMatch(/if \(!open\) return/)
  })
})
