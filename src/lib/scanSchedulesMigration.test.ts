/**
 * Static security/structure audit of migration 0006 + the scheduled-scans
 * edge function — the parts that only exist in SQL/Deno sources and are
 * verified by reading them (RLS itself is enforced by Postgres and probed
 * during deployment; see the task report).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const migration = readFileSync('supabase/migrations/0006_scan_schedules.sql', 'utf8')
const edgeFn = readFileSync('supabase/functions/scheduled-scans/index.ts', 'utf8')

describe('migration 0006 — schema & RLS', () => {
  it('creates scan_schedules with the required columns', () => {
    for (const col of [
      'user_id',
      'domain_id',
      'schedule_name',
      'frequency',
      'scheduled_time',
      'timezone',
      'next_run_at',
      'last_run_at',
      'last_status',
      'enabled',
      'created_at',
      'updated_at',
    ]) {
      expect(migration, `missing column ${col}`).toContain(col)
    }
  })

  it('uses foreign keys with cascade for domain and user ownership', () => {
    expect(migration).toMatch(/references auth\.users \(id\) on delete cascade/)
    expect(migration).toMatch(/references public\.website_domains \(id\) on delete cascade/)
  })

  it('indexes due-scan lookups and per-user queries', () => {
    expect(migration).toContain('scan_schedules_due_idx')
    expect(migration).toContain('scan_schedules_user_idx')
    expect(migration).toContain('scheduled_scan_runs_user_idx')
  })

  it('enables RLS with owner-only policies on both tables', () => {
    expect(migration).toContain('alter table public.scan_schedules enable row level security')
    expect(migration).toContain('alter table public.scheduled_scan_runs enable row level security')
    expect(migration).toMatch(
      /create policy scan_schedules_owner_all[\s\S]*using \(auth\.uid\(\) = user_id\)[\s\S]*with check \(auth\.uid\(\) = user_id\)/,
    )
    expect(migration).toMatch(
      /create policy scheduled_scan_runs_owner_select[\s\S]*for select[\s\S]*using \(auth\.uid\(\) = user_id\)/,
    )
  })

  it('clients can read but never write execution history', () => {
    expect(migration).toContain('grant select on public.scheduled_scan_runs to authenticated')
    expect(migration).not.toMatch(
      /grant (insert|update|delete) on public\.scheduled_scan_runs to authenticated/,
    )
  })

  it('prevents duplicate ACTIVE schedules for the same configuration', () => {
    expect(migration).toMatch(
      /create unique index if not exists scan_schedules_active_config_uidx[\s\S]*where enabled/,
    )
  })

  it('claims due schedules atomically with FOR UPDATE SKIP LOCKED', () => {
    expect(migration).toContain('claim_due_scan_schedules')
    expect(migration).toMatch(/for update skip locked/)
    expect(migration).toContain('security definer')
    // Claim + next-run functions are service-role only.
    expect(migration).toMatch(
      /revoke execute on function public\.claim_due_scan_schedules\(integer\)\s*from public, anon, authenticated/,
    )
    expect(migration).toMatch(
      /revoke execute on function public\.scan_schedule_next_run[\s\S]*?from public, anon, authenticated/,
    )
  })

  it('revalidates domain ownership and the verification nonce on every client write', () => {
    expect(migration).toContain('scan_schedules_before_write')
    expect(migration).toMatch(/select user_id, verification_nonce\s*into v_owner, v_nonce\s*from public\.website_domains/)
    expect(migration).toMatch(/domain not found or not owned by the current user/)
    expect(migration).toMatch(/ownership verification is required before scheduling/)
    // Clients may not touch execution-managed columns.
    expect(migration).toMatch(/execution fields are managed by the scheduler/)
  })

  it('validates the timezone server-side and stores UTC instants', () => {
    expect(migration).toMatch(/invalid time zone/)
    expect(migration).toContain('scan_schedule_next_run')
    expect(migration).toContain('timestamptz')
  })

  it('documents scheduler setup honestly when pg_cron is unavailable', () => {
    expect(migration).toContain('pg_cron')
    expect(migration).toMatch(/raise notice/i)
  })
})

describe('scheduled-scans edge function — security posture', () => {
  it('reuses the existing scanner over HTTP — no second scanning engine', () => {
    expect(edgeFn).toContain('/functions/v1/website-scanner')
    // No duplicate SSRF/DNS machinery in this file.
    expect(edgeFn).not.toContain('isPrivateIpv4')
    expect(edgeFn).not.toContain('assertPublicDestination')
    expect(edgeFn).not.toContain('verifyDomainOwnership')
  })

  it('persists into the EXISTING scan/finding tables (no duplicates)', () => {
    expect(edgeFn).toContain("from('website_scans')")
    expect(edgeFn).toContain("from('website_findings')")
    expect(edgeFn).not.toContain('scheduled_scan_findings')
  })

  it('gates the cron path behind a server-side secret and Run Now behind a user JWT', () => {
    expect(edgeFn).toContain('x-leaklens-scheduler') // cron secret header
    expect(edgeFn).toContain('SCHEDULER_SECRET')
    expect(edgeFn).toContain('Deno.env.get') // secret lives in function env only
    expect(edgeFn).toContain("payload.role !== 'authenticated'") // Run Now owner JWT
    expect(edgeFn).toContain("eq('user_id', uid)") // owner-scoped read (IDOR-safe)
    // The scheduler secret must never appear in the client bundle — it is
    // only read from the environment and compared server-side.
    expect(edgeFn).not.toContain('VITE_')
  })

  it('rate-limits Run Now and prevents overlapping executions', () => {
    expect(edgeFn).toContain('RUN_COOLDOWN_MS')
    expect(edgeFn).toContain('last_status.neq.running')
    expect(edgeFn).toContain('STALE_CLAIM_MS')
  })

  it('auto-pauses schedules after repeated permanent (ownership) failures', () => {
    expect(edgeFn).toContain('MAX_PERMANENT_FAILURES')
    expect(edgeFn).toContain("'permanent'")
    expect(edgeFn).toContain('patch.enabled = false')
  })

  it('contains no hardcoded credentials or service keys', () => {
    expect(edgeFn).not.toMatch(/sb_secret_[A-Za-z0-9]/)
    expect(edgeFn).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/) // JWT literals
    expect(edgeFn).toContain('Deno.env.get(')
  })

  it('sanitizes errors before persisting or logging them', () => {
    expect(edgeFn).toContain('function sanitizeError')
    expect(edgeFn).not.toContain('.stack')
  })
})
