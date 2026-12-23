/**
 * Scheduled Scans — schedule math, validation, CRUD contracts.
 *
 * The next-run tests are the client mirror of the Postgres function
 * public.scan_schedule_next_run (migration 0006); expected instants are
 * asserted in UTC so DST behaviour is checked, not assumed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computeNextRun,
  createSchedule,
  deleteSchedule,
  isValidTimeZone,
  loadSchedulableDomains,
  loadScheduleOverview,
  loadSchedules,
  normalizeTime,
  previewNextRun,
  runScheduleNow,
  setScheduleEnabled,
  updateSchedule,
  validateScheduleForm,
  type SchedulableDomain,
  type ScanSchedule,
} from './schedules'

const mock = vi.hoisted(() => ({
  configured: true,
  userId: 'user-a' as string | null,
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  invokeResponse: null as { data: unknown; error: unknown } | null,
  invokeCalls: [] as Array<{ body: unknown }>,
  upserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
}))

vi.mock('./supabase', () => {
  function matches(row: Record<string, unknown>, eq: Array<[string, unknown]>): boolean {
    return eq.every(([col, val]) => row[col] === val)
  }
  function from(table: string) {
    const eq: Array<[string, unknown]> = []
    let op: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select'
    let payload: Record<string, unknown> | null = null
    let single = false
    const rows = () => (mock.tables[table] ??= [])
    const api: Record<string, unknown> = {}
    api.select = () => api
    api.eq = (col: string, val: unknown) => {
      eq.push([col, val])
      return api
    }
    api.order = () => api
    api.limit = () => api
    api.single = () => {
      single = true
      return api
    }
    api.insert = (row: Record<string, unknown>) => {
      op = 'insert'
      payload = row
      return api
    }
    api.upsert = (row: Record<string, unknown>) => {
      op = 'upsert'
      payload = row
      return api
    }
    api.update = (row: Record<string, unknown>) => {
      op = 'update'
      payload = row
      return api
    }
    api.delete = () => {
      op = 'delete'
      return api
    }
    api.then = (
      onOk?: (v: unknown) => unknown,
      onErr?: (e: unknown) => unknown,
    ) =>
      Promise.resolve()
        .then(() => {
          if (op === 'insert') {
            const row = { id: `id-${rows().length + 1}`, created_at: '2026-12-22T00:00:00Z', ...payload }
            rows().push(row)
            return { data: single ? row : [row], error: null }
          }
          if (op === 'upsert') {
            mock.upserts.push({ table, row: payload as Record<string, unknown> })
            return { data: null, error: null }
          }
          if (op === 'update') {
            const matched = rows().filter((r) => matches(r, eq))
            for (const r of matched) Object.assign(r, payload)
            return { data: matched.map((r) => ({ ...r })), error: null }
          }
          if (op === 'delete') {
            mock.tables[table] = rows().filter((r) => !matches(r, eq))
            return { data: null, error: null }
          }
          const out = rows().filter((r) => matches(r, eq)).map((r) => ({ ...r }))
          return { data: single ? (out[0] ?? null) : out, error: null }
        })
        .then(onOk, onErr)
    return api
  }
  return {
    isSupabaseConfigured: () => mock.configured,
    ensureUserId: async () => mock.userId,
    get supabase() {
      if (!mock.configured) return null
      return {
        from,
        functions: {
          invoke: async (_name: string, opts: { body: unknown }) => {
            mock.invokeCalls.push({ body: opts.body })
            return mock.invokeResponse ?? { data: null, error: new Error('not mocked') }
          },
        },
      }
    },
  }
})

function seed(): void {
  mock.configured = true
  mock.userId = 'user-a'
  mock.invokeResponse = null
  mock.invokeCalls = []
  mock.upserts = []
  mock.tables = {
    scan_schedules: [
      {
        id: 'sch-1',
        user_id: 'user-a',
        domain_id: 'dom-1',
        schedule_name: 'Prod daily',
        frequency: 'daily',
        scheduled_time: '09:00:00',
        timezone: 'Asia/Kolkata',
        next_run_at: '2026-12-23T03:30:00.000Z',
        last_run_at: null,
        last_status: null,
        enabled: true,
        consecutive_failures: 0,
        last_error: null,
        created_at: '2026-12-20T00:00:00Z',
      },
    ],
    scheduled_scan_runs: [
      {
        id: 'run-1',
        schedule_id: 'sch-1',
        user_id: 'user-a',
        domain: 'example.com',
        trigger_type: 'scheduled',
        status: 'success',
        scan_id: 'scan-9',
        error_summary: null,
        started_at: '2026-12-22T03:30:00Z',
        finished_at: '2026-12-22T03:30:40Z',
        duration_ms: 40000,
      },
    ],
    website_domains: [
      {
        id: 'dom-1',
        user_id: 'user-a',
        domain: 'example.com',
        verified_at: '2026-12-01T00:00:00Z',
        verification_nonce: 'abc123',
      },
      {
        id: 'dom-2',
        user_id: 'user-a',
        domain: 'no-nonce.example',
        verified_at: '2026-12-01T00:00:00Z',
        verification_nonce: null,
      },
    ],
  }
}

beforeEach(seed)
afterEach(() => {
  vi.unstubAllGlobals()
})

// --------------------------------------------------------- next run math --

describe('computeNextRun — daily', () => {
  const base = {
    frequency: 'daily' as const,
    scheduledTime: '09:00:00',
    timezone: 'Asia/Kolkata', // UTC+5:30, no DST
    anchor: new Date('2026-12-22T10:00:00Z'),
  }

  it('later the same local day → today at the scheduled time', () => {
    // 22 Dec 10:00 UTC = 15:30 IST → next 09:00 IST is 23 Dec 09:00 IST = 03:30Z
    const next = computeNextRun({ ...base, after: new Date('2026-12-22T10:00:00Z') })
    expect(next.toISOString()).toBe('2026-12-23T03:30:00.000Z')
  })

  it('before the scheduled time today → today at the scheduled time', () => {
    // 22 Dec 00:00 UTC = 05:30 IST → 09:00 IST same day = 03:30Z
    const next = computeNextRun({ ...base, after: new Date('2026-12-22T00:00:00Z') })
    expect(next.toISOString()).toBe('2026-12-22T03:30:00.000Z')
  })

  it('exactly at the scheduled instant → strictly next day', () => {
    const next = computeNextRun({ ...base, after: new Date('2026-12-22T03:30:00Z') })
    expect(next.toISOString()).toBe('2026-12-23T03:30:00.000Z')
  })
})

describe('computeNextRun — weekly (anchor weekday)', () => {
  const anchor = new Date('2026-12-22T06:00:00Z') // Tuesday 22 Dec 2026 (local IST 11:30 Tue)
  const base = {
    frequency: 'weekly' as const,
    scheduledTime: '09:00:00',
    timezone: 'Asia/Kolkata',
    anchor,
  }

  it('same weekday later time → today', () => {
    // after = Tue 22 Dec 00:00 UTC = Tue 05:30 IST → Tue 09:00 IST = 03:30Z (past? 00:00Z=05:30IST <09:00 ✓ same day)
    const next = computeNextRun({ ...base, after: new Date('2026-12-22T00:00:00Z') })
    expect(next.toISOString()).toBe('2026-12-22T03:30:00.000Z')
  })

  it('after this week’s anchor day → next week’s anchor day', () => {
    // after = Wed 23 Dec → next Tuesday = 29 Dec 09:00 IST = 03:30Z
    const next = computeNextRun({ ...base, after: new Date('2026-12-23T10:00:00Z') })
    expect(next.toISOString()).toBe('2026-12-29T03:30:00.000Z')
  })
})

describe('computeNextRun — monthly (anchor day, clamped)', () => {
  it('31st anchor clamps in short months and returns to the 31st', () => {
    const anchor = new Date('2026-01-31T04:00:00Z') // 31 Jan 2026 (IST 09:30)
    const tz = 'Asia/Kolkata'
    const base = { frequency: 'monthly' as const, scheduledTime: '09:00:00', timezone: tz, anchor }
    // after 15 Jan → 31 Jan 09:00 IST = 03:30Z
    expect(
      computeNextRun({ ...base, after: new Date('2026-01-15T00:00:00Z') }).toISOString(),
    ).toBe('2026-01-31T03:30:00.000Z')
    // after 31 Jan run → Feb has no 31st → 28 Feb 2026 09:00 IST
    expect(
      computeNextRun({ ...base, after: new Date('2026-01-31T03:30:00Z') }).toISOString(),
    ).toBe('2026-02-28T03:30:00.000Z')
    // after the Feb run → March returns to the 31st (anchor never drifts)
    expect(
      computeNextRun({ ...base, after: new Date('2026-02-28T03:30:00Z') }).toISOString(),
    ).toBe('2026-03-31T03:30:00.000Z')
  })

  it('leap-year February uses the 29th', () => {
    const anchor = new Date('2028-01-30T04:00:00Z')
    const next = computeNextRun({
      frequency: 'monthly',
      scheduledTime: '09:00:00',
      timezone: 'Asia/Kolkata',
      anchor,
      after: new Date('2028-01-31T10:00:00Z'), // past Jan 30 → February
    })
    expect(next.toISOString()).toBe('2028-02-29T03:30:00.000Z')
  })
})

describe('computeNextRun — daylight-saving transitions', () => {
  it('daily run keeps the same LOCAL time across US spring forward', () => {
    // America/New_York: 8 Mar 2026 02:00 → 03:00 EDT (EST −5 → EDT −4).
    const base = {
      frequency: 'daily' as const,
      scheduledTime: '09:00:00',
      timezone: 'America/New_York',
      anchor: new Date('2026-03-06T12:00:00Z'),
    }
    // Before transition: 6 Mar 09:00 EST = 14:00Z
    expect(
      computeNextRun({ ...base, after: new Date('2026-03-06T12:00:00Z') }).toISOString(),
    ).toBe('2026-03-06T14:00:00.000Z')
    // After transition: 10 Mar 09:00 EDT = 13:00Z (local time preserved, UTC shifts)
    expect(
      computeNextRun({ ...base, after: new Date('2026-03-10T12:00:00Z') }).toISOString(),
    ).toBe('2026-03-10T13:00:00.000Z')
  })

  it('daily run keeps the same LOCAL time across US fall back', () => {
    // America/New_York: 1 Nov 2026 02:00 EDT → 01:00 EST.
    const base = {
      frequency: 'daily' as const,
      scheduledTime: '09:00:00',
      timezone: 'America/New_York',
      anchor: new Date('2026-10-30T12:00:00Z'),
    }
    // 30 Oct 09:00 EDT = 13:00Z
    expect(
      computeNextRun({ ...base, after: new Date('2026-10-30T12:00:00Z') }).toISOString(),
    ).toBe('2026-10-30T13:00:00.000Z')
    // 2 Nov 09:00 EST = 14:00Z
    expect(
      computeNextRun({ ...base, after: new Date('2026-11-02T12:00:00Z') }).toISOString(),
    ).toBe('2026-11-02T14:00:00.000Z')
  })

  it('weekly schedule lands on the anchor weekday across the transition', () => {
    // Anchor: Tuesday 3 Mar 2026 (EST). After the 8 Mar transition…
    const anchor = new Date('2026-03-03T14:00:00Z') // Tue 3 Mar 09:00 EST
    const next = computeNextRun({
      frequency: 'weekly',
      scheduledTime: '09:00:00',
      timezone: 'America/New_York',
      anchor,
      after: new Date('2026-03-11T12:00:00Z'), // Wed 11 Mar (EDT)
    })
    // Next Tuesday = 17 Mar 09:00 EDT = 13:00Z — still Tuesday, still 09:00 local.
    expect(next.toISOString()).toBe('2026-03-17T13:00:00.000Z')
    expect(next.getUTCDay()).toBe(2)
  })
})

// ----------------------------------------------------------- validation --

describe('computeNextRun parity with the deployed SQL (scan_schedule_next_run)', () => {
  // Values below were produced by the live database function — the TS mirror
  // must agree with SQL exactly, or the UI would preview a different time
  // than the scheduler executes.
  const sql = (input: {
    frequency: 'daily' | 'weekly' | 'monthly'
    scheduledTime: string
    timezone: string
    anchor?: string
    after: string
  }): string =>
    computeNextRun({
      frequency: input.frequency,
      scheduledTime: input.scheduledTime,
      timezone: input.timezone,
      anchor: new Date(input.anchor ?? input.after),
      after: new Date(input.after),
    }).toISOString()

  it('daily in Asia/Kolkata', () => {
    expect(
      sql({ frequency: 'daily', scheduledTime: '02:30:00', timezone: 'Asia/Kolkata', after: '2026-12-23T15:20:00Z' }),
    ).toBe('2026-12-23T21:00:00.000Z') // 2026-12-24 02:30 IST
  })
  it('weekly Friday in America/New_York', () => {
    expect(
      sql({
        frequency: 'weekly',
        scheduledTime: '23:00:00',
        timezone: 'America/New_York',
        anchor: '2026-12-25T04:00:00Z',
        after: '2026-12-23T15:20:00Z',
      }),
    ).toBe('2026-12-25T04:00:00.000Z') // Fri 2026-12-24 23:00 EST
  })
  it('monthly clamps a 31st/30th anchor into February (non-leap year)', () => {
    expect(
      sql({
        frequency: 'monthly',
        scheduledTime: '00:00:00',
        timezone: 'America/New_York',
        anchor: '2027-01-31T05:00:00Z',
        after: '2027-02-01T00:00:00Z',
      }),
    ).toBe('2027-02-28T05:00:00.000Z')
    expect(
      sql({
        frequency: 'monthly',
        scheduledTime: '00:00:00',
        timezone: 'America/New_York',
        anchor: '2027-01-30T05:00:00Z',
        after: '2027-02-01T00:00:00Z',
      }),
    ).toBe('2027-02-28T05:00:00.000Z')
  })
  it('anchor at or after "after" is the answer (no premature week skip)', () => {
    expect(
      sql({
        frequency: 'weekly',
        scheduledTime: '02:30:00',
        timezone: 'America/New_York',
        anchor: '2026-03-06T07:30:00Z',
        after: '2026-03-01T00:00:00Z',
      }),
    ).toBe('2026-03-06T07:30:00.000Z')
  })
})

describe('time / timezone helpers', () => {
  it('normalises HH:MM to HH:MM:SS and rejects garbage', () => {
    expect(normalizeTime('09:30')).toBe('09:30:00')
    expect(normalizeTime('09:30:15')).toBe('09:30:00')
    expect(normalizeTime('24:00')).toBeNull()
    expect(normalizeTime('9:30')).toBeNull()
    expect(normalizeTime('noon')).toBeNull()
  })

  it('validates IANA time zones', () => {
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true)
    expect(isValidTimeZone('UTC')).toBe(true)
    expect(isValidTimeZone('Mars/Olympus')).toBe(false)
    expect(isValidTimeZone('')).toBe(false)
  })

  it('previewNextRun returns null for invalid input instead of throwing', () => {
    expect(previewNextRun({ frequency: 'daily', scheduledTime: 'bad', timezone: 'UTC' })).toBeNull()
    expect(
      previewNextRun({ frequency: 'daily', scheduledTime: '09:00', timezone: 'Nope/Nope' }),
    ).toBeNull()
    expect(
      previewNextRun({ frequency: 'daily', scheduledTime: '09:00', timezone: 'UTC' }),
    ).toBeInstanceOf(Date)
  })
})

describe('validateScheduleForm', () => {
  const domain: SchedulableDomain = {
    id: 'dom-1',
    domain: 'example.com',
    verifiedAt: '2026-12-01T00:00:00Z',
    nonce: 'abc',
    schedulable: true,
  }
  const valid = {
    scheduleName: 'Prod',
    domainId: 'dom-1',
    frequency: 'daily' as const,
    scheduledTime: '09:00',
    timezone: 'Asia/Kolkata',
    enabled: true,
  }

  it('accepts a valid form', () => {
    expect(validateScheduleForm(valid, { domains: [domain], existing: [] })).toEqual({})
  })

  it('requires a verified domain and rejects un-schedulable ones', () => {
    expect(validateScheduleForm({ ...valid, domainId: '' }, { domains: [domain], existing: [] }).domainId).toBeTruthy()
    const blocked: SchedulableDomain = { ...domain, id: 'dom-2', nonce: null, schedulable: false }
    expect(
      validateScheduleForm({ ...valid, domainId: 'dom-2' }, { domains: [blocked], existing: [] }).domainId,
    ).toMatch(/verification/i)
    expect(
      validateScheduleForm({ ...valid, domainId: 'dom-x' }, { domains: [domain], existing: [] }).domainId,
    ).toBeTruthy()
  })

  it('rejects invalid time and time zone', () => {
    expect(validateScheduleForm({ ...valid, scheduledTime: '25:00' }, { domains: [domain], existing: [] }).scheduledTime).toBeTruthy()
    expect(validateScheduleForm({ ...valid, timezone: 'Nowhere/Ville' }, { domains: [domain], existing: [] }).timezone).toBeTruthy()
  })

  it('rejects a duplicate ACTIVE schedule for the same configuration', () => {
    const existing: ScanSchedule = {
      id: 'sch-9',
      userId: 'user-a',
      domainId: 'dom-1',
      scheduleName: 'Other name',
      frequency: 'daily',
      scheduledTime: '09:00:00',
      timezone: 'Asia/Kolkata',
      nextRunAt: null,
      lastRunAt: null,
      lastStatus: null,
      enabled: true,
      consecutiveFailures: 0,
      lastError: null,
      createdAt: '2026-12-01T00:00:00Z',
    }
    const errors = validateScheduleForm(valid, { domains: [domain], existing: [existing] })
    expect(errors.form).toMatch(/already exists/i)

    // Paused duplicates don't block a new active schedule.
    expect(
      validateScheduleForm(valid, { domains: [domain], existing: [{ ...existing, enabled: false }] }).form,
    ).toBeUndefined()

    // The schedule being edited never collides with itself.
    expect(
      validateScheduleForm(valid, { domains: [domain], existing: [existing], editingId: 'sch-9' }).form,
    ).toBeUndefined()
  })

  it('caps the schedule name length', () => {
    expect(
      validateScheduleForm({ ...valid, scheduleName: 'x'.repeat(81) }, { domains: [domain], existing: [] })
        .scheduleName,
    ).toBeTruthy()
  })
})

// ------------------------------------------------------------------ CRUD --

describe('schedule CRUD', () => {
  it('loadSchedules maps rows and never throws in demo mode', async () => {
    const res = await loadSchedules()
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.schedules).toHaveLength(1)
      expect(res.schedules[0].frequency).toBe('daily')
      expect(res.runs[0].scanId).toBe('scan-9')
    }

    mock.configured = false
    const demo = await loadSchedules()
    expect(demo).toEqual({ ok: false, reason: 'demo' })
  })

  it('loadSchedulableDomains merges stored and browser nonces', async () => {
    const res = await loadSchedulableDomains()
    expect(res.ok).toBe(true)
    if (res.ok) {
      const example = res.domains.find((d) => d.domain === 'example.com')
      expect(example?.schedulable).toBe(true)
      const blocked = res.domains.find((d) => d.domain === 'no-nonce.example')
      expect(blocked?.schedulable).toBe(false)
    }
  })

  it('createSchedule persists the DNS nonce first, then inserts with the session user', async () => {
    const domain: SchedulableDomain = {
      id: 'dom-1',
      domain: 'example.com',
      verifiedAt: '2026-12-01T00:00:00Z',
      nonce: 'abc123',
      schedulable: true,
    }
    const res = await createSchedule(
      {
        scheduleName: 'Nightly',
        domainId: 'dom-1',
        frequency: 'daily',
        scheduledTime: '02:30',
        timezone: 'America/New_York',
        enabled: true,
      },
      domain,
    )
    expect(res.ok).toBe(true)

    // Nonce upsert targets the user's own domain row…
    expect(mock.upserts[0]).toEqual({
      table: 'website_domains',
      row: { user_id: 'user-a', domain: 'example.com', verification_nonce: 'abc123' },
    })
    // …and the schedule insert carries the session user + normalised time.
    const inserted = mock.tables.scan_schedules.at(-1)!
    expect(inserted.user_id).toBe('user-a')
    expect(inserted.scheduled_time).toBe('02:30:00')
    expect(inserted.frequency).toBe('daily')
    expect(inserted.domain_id).toBe('dom-1')
  })

  it('createSchedule rejects invalid time without touching the database', async () => {
    const res = await createSchedule(
      { scheduleName: '', domainId: 'dom-1', frequency: 'daily', scheduledTime: '99:99', timezone: 'UTC', enabled: true },
      { id: 'dom-1', domain: 'example.com', verifiedAt: '', nonce: 'n', schedulable: true },
    )
    expect(res).toEqual({ ok: false, reason: 'validation', detail: 'invalid time or time zone' })
    expect(mock.upserts).toHaveLength(0)
  })

  it('updateSchedule only sends configuration fields (never execution fields)', async () => {
    const res = await updateSchedule('sch-1', { enabled: false })
    expect(res.ok).toBe(true)
    const updated = mock.tables.scan_schedules[0]
    expect(updated.enabled).toBe(false)
    // Execution columns untouched by the client.
    expect(updated.last_run_at).toBeNull()
    expect(updated.next_run_at).toBe('2026-12-23T03:30:00.000Z')
    expect(updated.last_status).toBeNull()
  })

  it('setScheduleEnabled pauses and resumes', async () => {
    await setScheduleEnabled('sch-1', false)
    expect(mock.tables.scan_schedules[0].enabled).toBe(false)
    await setScheduleEnabled('sch-1', true)
    expect(mock.tables.scan_schedules[0].enabled).toBe(true)
  })

  it('deleteSchedule removes only the targeted row', async () => {
    mock.tables.scan_schedules.push({ ...(mock.tables.scan_schedules[0]), id: 'sch-2' })
    const res = await deleteSchedule('sch-1')
    expect(res.ok).toBe(true)
    expect(mock.tables.scan_schedules.map((s) => s.id)).toEqual(['sch-2'])
  })

  it('auth failure resolves to a typed reason — never a throw', async () => {
    mock.userId = null
    const res = await createSchedule(
      { scheduleName: '', domainId: 'dom-1', frequency: 'daily', scheduledTime: '09:00', timezone: 'UTC', enabled: true },
      { id: 'dom-1', domain: 'example.com', verifiedAt: '', nonce: 'n', schedulable: true },
    )
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.reason).toBe('auth')
  })
})

// --------------------------------------------------------------- run now --

describe('runScheduleNow', () => {
  it('posts the run action with the schedule id', async () => {
    mock.invokeResponse = { data: { ok: true, runId: 'run-2', scanId: 'scan-10' }, error: null }
    const res = await runScheduleNow('sch-1')
    expect(res).toEqual({ ok: true, data: { runId: 'run-2', scanId: 'scan-10' } })
    expect(mock.invokeCalls[0].body).toEqual({ action: 'run', scheduleId: 'sch-1' })
  })

  it('maps rate limiting to a typed reason', async () => {
    mock.invokeResponse = {
      data: null,
      error: Object.assign(new Error('FunctionsHttpError'), {
        context: { json: async () => ({ ok: false, code: 'rate_limited', error: 'wait a minute' }) },
      }),
    }
    const res = await runScheduleNow('sch-1')
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.reason).toBe('rate_limited')
      expect(res.detail).toBe('wait a minute')
    }
  })

  it('maps a missing deployment to unavailable (honest fallback)', async () => {
    mock.invokeResponse = { data: null, error: new Error('Failed to fetch') }
    const res = await runScheduleNow('sch-1')
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.reason).toBe('unavailable')
  })

  it('never runs in demo mode', async () => {
    mock.configured = false
    const res = await runScheduleNow('sch-1')
    expect(res).toEqual({ ok: false, reason: 'demo' })
    expect(mock.invokeCalls).toHaveLength(0)
  })
})

// ------------------------------------------------------- dashboard view --

describe('loadScheduleOverview', () => {
  it('summarises total, active, next and last run', async () => {
    const res = await loadScheduleOverview()
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.total).toBe(1)
      expect(res.data.active).toBe(1)
      expect(res.data.next?.id).toBe('sch-1')
      expect(res.data.lastRun?.status).toBe('success')
    }
  })
})
