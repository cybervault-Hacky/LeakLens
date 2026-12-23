// @vitest-environment jsdom
/**
 * Scheduled Scans flow tests: navigation, stats, schedule cards, activity
 * feed, create/edit validation, duplicate prevention, pause/resume, delete
 * confirmation, Run Now (success + rate limit), demo fallback, and the
 * Dashboard strip — against the in-memory Supabase double.
 *
 * Boundary replaced: src/lib/supabase only. The real page, schedule
 * library, validation and navigation run.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import App from '../App'
import { fakeReset, fakeTables, type FakeRow } from './fakeSupabase'

const net = vi.hoisted(() => ({
  invoke: null as null | { data: unknown; error: unknown },
  invokeCalls: [] as Array<{ body: Record<string, unknown> }>,
}))

vi.mock('../lib/supabase', async () => {
  const fake = await import('./fakeSupabase')
  return {
    isSupabaseConfigured: fake.fakeIsConfigured,
    ensureUserId: fake.fakeEnsureUserId,
    supabase: {
      from: (table: string) => fake.fakeFrom(table),
      functions: {
        invoke: async (_name: string, opts: { body: Record<string, unknown> }) => {
          net.invokeCalls.push({ body: opts.body })
          return net.invoke ?? { data: null, error: new Error('invoke not mocked') }
        },
      },
    },
  }
})

function iso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString()
}

function seed(): Record<string, FakeRow[]> {
  return {
    scan_schedules: [
      {
        id: 'sch-1',
        user_id: 'user-a',
        domain_id: 'dom-1',
        schedule_name: 'Prod daily',
        frequency: 'daily',
        scheduled_time: '09:00:00',
        timezone: 'Asia/Kolkata',
        next_run_at: iso(3600_000),
        last_run_at: iso(-86400_000),
        last_status: 'success',
        enabled: true,
        consecutive_failures: 0,
        last_error: null,
        created_at: iso(-7 * 86400_000),
      },
      {
        id: 'sch-2',
        user_id: 'user-a',
        domain_id: 'dom-2',
        schedule_name: 'Legacy paused',
        frequency: 'weekly',
        scheduled_time: '22:00:00',
        timezone: 'UTC',
        next_run_at: null,
        last_run_at: iso(-3 * 86400_000),
        last_status: 'failed',
        enabled: false,
        consecutive_failures: 2,
        last_error: 'forbidden: TXT nonce mismatch',
        created_at: iso(-30 * 86400_000),
      },
    ],
    scheduled_scan_runs: [
      {
        id: 'run-2',
        schedule_id: 'sch-2',
        user_id: 'user-a',
        domain: 'legacy.example',
        trigger_type: 'manual',
        status: 'failed',
        scan_id: null,
        error_summary: 'forbidden: TXT nonce mismatch',
        started_at: iso(-3600_000),
        finished_at: iso(-3590_000),
        duration_ms: 10000,
      },
      {
        id: 'run-1',
        schedule_id: 'sch-1',
        user_id: 'user-a',
        domain: 'example.com',
        trigger_type: 'scheduled',
        status: 'success',
        scan_id: 'scan-1',
        error_summary: null,
        started_at: iso(-86400_000),
        finished_at: iso(-86400_000 + 40000),
        duration_ms: 40000,
      },
    ],
    website_domains: [
      {
        id: 'dom-1',
        user_id: 'user-a',
        domain: 'example.com',
        verified_at: iso(-5 * 86400_000),
        verification_nonce: 'nonce-1',
      },
      {
        id: 'dom-2',
        user_id: 'user-a',
        domain: 'legacy.example',
        verified_at: iso(-40 * 86400_000),
        verification_nonce: 'nonce-2',
      },
      {
        id: 'dom-3',
        user_id: 'user-a',
        domain: 'no-nonce.example',
        verified_at: iso(-5 * 86400_000),
        verification_nonce: null,
      },
    ],
  }
}

function renderApp(path = '/scheduled-scans') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  localStorage.clear()
  fakeReset(seed())
  net.invoke = null
  net.invokeCalls = []
})

afterEach(() => {
  cleanup()
})

describe('Scheduled Scans page', () => {
  it('renders stats, schedule cards and the activity feed', async () => {
    renderApp()
    expect(await screen.findByText('Prod daily')).toBeTruthy()
    expect(screen.getByText('Legacy paused')).toBeTruthy()

    // Stats row
    expect(screen.getByText('Total schedules')).toBeTruthy()
    expect(screen.getByText('2')).toBeTruthy()
    expect(screen.getByText('Active schedules')).toBeTruthy()
    expect(screen.getByText('Next scheduled scan')).toBeTruthy()
    expect(screen.getByText('Last execution')).toBeTruthy()

    // Card details (two cards → scope to the Prod daily one)
    expect(screen.getByText('Daily · 09:00')).toBeTruthy()
    expect(screen.getAllByText('Success').length).toBeGreaterThan(0)
    const pausedCard = screen.getByText('Legacy paused').closest('div[class*="rounded-xl"]') as HTMLElement
    expect(within(pausedCard).getAllByText('Paused').length).toBeGreaterThan(0)

    // Activity: triggers, statuses, error summary, report link
    expect(screen.getByText('Scheduled Scan Activity')).toBeTruthy()
    expect(screen.getByText('Scheduled')).toBeTruthy()
    expect(screen.getByText('Manual')).toBeTruthy()
    expect(screen.getAllByText('forbidden: TXT nonce mismatch').length).toBeGreaterThan(0)
    expect(screen.getByRole('link', { name: 'View report' })).toBeTruthy()

    // Desktop nav contains the new item (order asserted in websiteFlow).
    expect(screen.getAllByRole('link', { name: 'Scheduled Scans' }).length).toBeGreaterThan(0)
  })

  it('shows an honest empty state when there are no schedules', async () => {
    fakeReset({ ...seed(), scan_schedules: [], scheduled_scan_runs: [] })
    renderApp()
    expect(await screen.findByText('No schedules yet')).toBeTruthy()
    expect(screen.getByText(/Schedule automatic Website Security scans/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Create your first schedule/i })).toBeTruthy()
  })
})

describe('create schedule flow', () => {
  it('validates required fields with inline errors', async () => {
    renderApp()
    fireEvent.click(await screen.findByRole('button', { name: /New Schedule/i }))
    const dialog = await screen.findByRole('dialog', { name: 'New schedule' })

    fireEvent.click(within(dialog).getByRole('button', { name: /Create schedule/i }))
    expect(within(dialog).getByText('Choose a verified website.')).toBeTruthy()

    // Invalid time
    fireEvent.change(within(dialog).getByLabelText('Verified website'), { target: { value: 'dom-1' } })
    const time = within(dialog).getByLabelText('Preferred time') as HTMLInputElement
    fireEvent.change(time, { target: { value: '99:99' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /Create schedule/i }))
    expect(within(dialog).getByText('Enter a valid time (HH:MM).')).toBeTruthy()
    expect(fakeTables().scan_schedules).toHaveLength(2) // nothing written
  })

  it('creates a schedule with the session user and normalised time', async () => {
    renderApp()
    fireEvent.click(await screen.findByRole('button', { name: /New Schedule/i }))
    const dialog = await screen.findByRole('dialog', { name: 'New schedule' })

    fireEvent.change(within(dialog).getByLabelText('Schedule name'), { target: { value: 'Nightly check' } })
    fireEvent.change(within(dialog).getByLabelText('Verified website'), { target: { value: 'dom-1' } })
    fireEvent.change(within(dialog).getByLabelText('Preferred time'), { target: { value: '02:30' } })

    fireEvent.click(within(dialog).getByRole('button', { name: /Create schedule/i }))

    expect(await screen.findByText('Nightly check')).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'New schedule' })).toBeNull()

    const rows = fakeTables().scan_schedules
    expect(rows).toHaveLength(3)
    const created = rows.find((r) => r.schedule_name === 'Nightly check')!
    expect(created.user_id).toBe('user-a')
    expect(created.scheduled_time).toBe('02:30:00')
    expect(created.domain_id).toBe('dom-1')
    expect(created.enabled).toBe(true)
  })

  it('blocks a duplicate ACTIVE schedule for the same configuration', async () => {
    renderApp()
    fireEvent.click(await screen.findByRole('button', { name: /New Schedule/i }))
    const dialog = await screen.findByRole('dialog', { name: 'New schedule' })

    fireEvent.change(within(dialog).getByLabelText('Verified website'), { target: { value: 'dom-1' } })
    fireEvent.change(within(dialog).getByLabelText('Preferred time'), { target: { value: '09:00' } })
    fireEvent.change(within(dialog).getByLabelText('Time zone'), { target: { value: 'Asia/Kolkata' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /Create schedule/i }))

    expect(within(dialog).getByText(/already exists/i)).toBeTruthy()
    expect(fakeTables().scan_schedules).toHaveLength(2)
  })

  it('omits domains without a stored verification nonce from the selector', async () => {
    renderApp()
    fireEvent.click(await screen.findByRole('button', { name: /New Schedule/i }))
    const dialog = await screen.findByRole('dialog', { name: 'New schedule' })
    const select = within(dialog).getByLabelText('Verified website') as HTMLSelectElement
    const values = Array.from(select.options).map((o) => o.value)
    expect(values).toContain('dom-1')
    expect(values).toContain('dom-2')
    expect(values).not.toContain('dom-3') // no nonce → not schedulable
  })
})

describe('manage schedule actions', () => {
  it('pauses and resumes a schedule', async () => {
    renderApp()
    const pauseBtn = await screen.findByRole('button', { name: 'Pause schedule' })
    fireEvent.click(pauseBtn)
    await waitFor(() => {
      expect(fakeTables().scan_schedules.find((r) => r.id === 'sch-1')!.enabled).toBe(false)
    })
    // Both schedules are paused now → two resume buttons, none active.
    expect(screen.getAllByRole('button', { name: 'Resume schedule' })).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Pause schedule' })).toBeNull()
  })

  it('deletes a schedule only after confirmation', async () => {
    renderApp()
    fireEvent.click((await screen.findAllByRole('button', { name: 'Delete schedule' }))[0])
    const confirm = await screen.findByRole('dialog', { name: 'Delete schedule?' })
    expect(within(confirm).getByText(/Past activity and reports stay available/)).toBeTruthy()

    // Cancel keeps it.
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    expect(fakeTables().scan_schedules).toHaveLength(2)

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete schedule' })[0])
    const confirm2 = await screen.findByRole('dialog', { name: 'Delete schedule?' })
    fireEvent.click(within(confirm2).getByRole('button', { name: 'Delete' }))
    await waitFor(() => {
      expect(fakeTables().scan_schedules.find((r) => r.id === 'sch-1')).toBeUndefined()
    })
    expect(await screen.findByText('Legacy paused')).toBeTruthy()
  })

  it('Run Now invokes the server path with the schedule id', async () => {
    net.invoke = { data: { ok: true, runId: 'run-9', scanId: 'scan-9' }, error: null }
    renderApp()
    fireEvent.click((await screen.findAllByRole('button', { name: 'Run now' }))[0])
    await waitFor(() => {
      expect(net.invokeCalls).toHaveLength(1)
    })
    expect(net.invokeCalls[0].body).toEqual({ action: 'run', scheduleId: 'sch-1' })
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull()) // success → no error banner
  })

  it('Run Now surfaces a rate-limit response as a visible error', async () => {
    net.invoke = {
      data: null,
      error: Object.assign(new Error('FunctionsHttpError'), {
        context: { json: async () => ({ ok: false, code: 'rate_limited', error: 'ran moments ago' }) },
      }),
    }
    renderApp()
    fireEvent.click((await screen.findAllByRole('button', { name: 'Run now' }))[0])
    const alert = await screen.findByRole('alert')
    expect(alert.textContent ?? '').toMatch(/moments ago/i)
    expect(screen.getAllByRole('button', { name: 'Run now' })).toHaveLength(2) // spinner reset
  })
})

describe('navigation', () => {
  it('is reachable from the mobile drawer', async () => {
    renderApp('/')
    fireEvent.click(await screen.findByRole('button', { name: 'Open navigation' }))
    const drawer = document.querySelector('.z-40')
    expect(drawer).toBeTruthy()
    expect(within(drawer as HTMLElement).getByRole('link', { name: 'Scheduled Scans' })).toBeTruthy()
    fireEvent.click(within(drawer as HTMLElement).getByRole('link', { name: 'Scheduled Scans' }))
    expect(await screen.findByRole('heading', { name: 'Scheduled Scans' })).toBeTruthy()
    expect(document.querySelector('.z-40')).toBeNull() // drawer closes on navigate
  })

  it('active state highlights the current route', async () => {
    renderApp('/scheduled-scans')
    await screen.findByText('Prod daily')
    const links = screen.getAllByRole('link', { name: 'Scheduled Scans' })
    const active = links.find((l) => l.className.includes('bg-brand-50'))
    expect(active).toBeTruthy()
  })
})

describe('Dashboard integration', () => {
  it('shows the compact Scheduled Scans strip without touching other sections', async () => {
    renderApp('/')
    // Existing Overview content still present…
    expect(await screen.findByText('Start Secret Scan')).toBeTruthy()
    // …plus the appended strip with live schedule numbers.
    expect(await screen.findByRole('heading', { name: 'Scheduled Scans' })).toBeTruthy()
    expect(screen.getByText('automatic Website Security runs for verified sites')).toBeTruthy()
    expect(screen.getByText('Active scheduled scans')).toBeTruthy()
    const strip = screen.getByText('automatic Website Security runs for verified sites').closest('div[class*="rounded-xl"]')!
    expect(within(strip as HTMLElement).getByRole('link', { name: /Manage/ })).toBeTruthy()
    // Recent activity section untouched.
    expect(screen.getByRole('heading', { name: 'Recent activity' })).toBeTruthy()
  })
})
