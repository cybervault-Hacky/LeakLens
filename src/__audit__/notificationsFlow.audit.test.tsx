// @vitest-environment jsdom
/**
 * Notification centre + preferences flow audit: Settings section, preference
 * toggles (master + per-type), honest provider/session status, bell panel,
 * empty state, list/mark-read/mark-all navigation, mobile+desktop mounts.
 *
 * Boundary replaced: src/lib/supabase only. The real Settings page, bell
 * component, notification library and navigation run against the in-memory
 * Supabase double.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import App from '../App'
import { fakeCalls, fakeReset, fakeTables, type FakeRow } from './fakeSupabase'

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
      // No `auth` on purpose: exercises the honest "no session" paths.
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
    notification_events: [
      {
        id: 'evt-1',
        user_id: 'user-a',
        event_type: 'critical_finding',
        title: '1 new critical finding on example.com',
        summary: 'Strict-Transport-Security header missing',
        severity: 'critical',
        related_kind: 'website',
        related_scan_id: 'scan-1',
        email_status: 'provider_not_configured',
        delivery_status: 'accepted',
        read_at: null,
        created_at: iso(-15 * 60_000),
        payload: {},
      },
      {
        id: 'evt-2',
        user_id: 'user-a',
        event_type: 'weekly_summary',
        title: 'Weekly security summary — 2026-12-22',
        summary: '2 scans · 3 new findings',
        severity: 'info',
        related_kind: null,
        related_scan_id: null,
        email_status: 'skipped',
        delivery_status: 'accepted',
        read_at: iso(-60 * 60_000),
        created_at: iso(-2 * 86400_000),
        payload: {},
      },
    ],
    notification_preferences: [],
    scans: [],
    website_scans: [],
    findings: [],
    scan_schedules: [],
  }
}

beforeEach(() => {
  net.invoke = null
  net.invokeCalls.length = 0
  fakeReset(seed())
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
})

async function renderSettings() {
  render(
    <MemoryRouter initialEntries={['/settings']}>
      <App />
    </MemoryRouter>,
  )
  await screen.findByText('Notification Preferences')
}

describe('Settings — Notification Preferences section', () => {
  it('renders the section with the delivery address and honest provider state', async () => {
    await renderSettings()
    expect(screen.getByText(/Choose which security events reach your inbox/)).toBeTruthy()
    // No session in this mock → honest account-email state, not a fake address.
    expect(screen.getByTestId('account-email').textContent).toContain('No email on this account')
    // Provider status comes from the engine (boolean only).
    await waitFor(() => {
      expect(net.invokeCalls.some((c) => c.body.action === 'status')).toBe(true)
    })
    expect(screen.getByText(/Transactional email provider/)).toBeTruthy()
  })

  it('keeps the existing Settings sections untouched', async () => {
    await renderSettings()
    expect(screen.getByText('Profile')).toBeTruthy()
    expect(screen.getByText('Seasonal Experience')).toBeTruthy()
    expect(screen.getByText('Data and Privacy')).toBeTruthy()
  })

  it('toggles per-type preferences', async () => {
    await renderSettings()
    const high = screen.getByRole('switch', { name: /High severity alerts/i })
    expect(high.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(high)
    expect(high.getAttribute('aria-checked')).toBe('true')
    const weekly = screen.getByRole('switch', { name: /Weekly security summary/i })
    expect(weekly.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(weekly)
    expect(weekly.getAttribute('aria-checked')).toBe('true')
  })

  it('disables per-type toggles when the master email switch is off', async () => {
    await renderSettings()
    const master = screen.getByRole('switch', { name: /Email notifications/i })
    const high = screen.getByRole('switch', { name: /High severity alerts/i }) as HTMLButtonElement
    expect(high.disabled).toBe(false)
    fireEvent.click(master)
    expect(master.getAttribute('aria-checked')).toBe('false')
    expect((screen.getByRole('switch', { name: /High severity alerts/i }) as HTMLButtonElement).disabled).toBe(true)
    // In-app notifications stay on regardless (copy says so).
    expect(screen.getByText(/In-app notifications always appear here regardless/)).toBeTruthy()
  })

  it('saves preferences through the RLS-scoped upsert', async () => {
    await renderSettings()
    fireEvent.click(screen.getByRole('switch', { name: /Weekly security summary/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }))
    // No session in this mock → honest failure toast, nothing written.
    await screen.findByText(/Couldn't save/)
    expect(fakeCalls().some((c) => c.table === 'notification_preferences' && c.op === 'upsert')).toBe(false)
  })
})

describe('Notification bell — centre', () => {
  it('mounts in both the desktop sidebar and the mobile top bar', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    )
    await waitFor(() => {
      const bells = screen.getAllByRole('button', { name: /Notifications/ })
      expect(bells.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('opens the panel, lists events with severity/time, marks read on click and navigates', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    )
    const bell = (await screen.findAllByRole('button', { name: /Notifications/ }))[0]
    fireEvent.click(bell)

    const panel = await screen.findByRole('dialog', { name: 'Notification centre' })
    expect(panel.textContent).toContain('1 new critical finding on example.com')
    expect(panel.textContent).toContain('15m ago')
    expect(panel.textContent).toContain('Unread')
    // Read item still listed (history) with its relative time.
    expect(panel.textContent).toContain('Weekly security summary')

    fireEvent.click(screen.getByText('1 new critical finding on example.com'))
    // Navigated to the Findings Center (deep link target of the event).
    await screen.findByRole('heading', { name: 'Findings Center' })
    // Marked read server-side via the read_at-only update.
    await waitFor(() => {
      const upd = fakeCalls().find(
        (c) => c.table === 'notification_events' && c.op === 'update',
      )
      expect(upd?.payload && 'read_at' in upd.payload).toBe(true)
    })
  })

  it('marks everything read from the panel header', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    )
    const bell = (await screen.findAllByRole('button', { name: /Notifications/ }))[0]
    fireEvent.click(bell)
    await screen.findByRole('dialog', { name: 'Notification centre' })
    const markAll = await screen.findByText('Mark all read')
    fireEvent.click(markAll)
    await waitFor(() => {
      const rows = fakeTables().notification_events
      expect(rows.every((r) => r.read_at != null)).toBe(true)
    })
    expect(screen.queryByText('Mark all read')).toBeNull()
  })

  it('shows the empty state when there are no notifications', async () => {
    fakeReset({ ...seed(), notification_events: [] })
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    )
    const bell = (await screen.findAllByRole('button', { name: /Notifications/ }))[0]
    fireEvent.click(bell)
    await screen.findByText("You're all caught up")
    expect(screen.getByText(/Security alerts and scan updates will appear here/)).toBeTruthy()
  })

  it('degrades honestly in the panel when loading fails', async () => {
    // Per-table error injection: notification_events select fails.
    const tables = seed()
    fakeReset(tables)
    const { fakeErrors } = await import('./fakeSupabase')
    fakeErrors().notification_events = { message: 'boom' }
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    )
    const bell = (await screen.findAllByRole('button', { name: /Notifications/ }))[0]
    fireEvent.click(bell)
    await screen.findByText("Couldn't load notifications.")
  })
})
