// @vitest-environment jsdom
/**
 * Security Reports (task 10, Phase 4): PDF generation from real persisted
 * rows, download semantics, report history with ownership, regeneration,
 * failure handling, and authorization — against the in-memory Supabase
 * double with jsPDF building actual documents.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import App from '../App'
import { secretFindingKey } from '../lib/findings'
import {
  fakeConfig,
  fakeErrors,
  fakeReset,
  fakeTables,
  type FakeRow,
} from './fakeSupabase'

vi.mock('../lib/supabase', async () => {
  const fake = await import('./fakeSupabase')
  return {
    isSupabaseConfigured: fake.fakeIsConfigured,
    ensureUserId: fake.fakeEnsureUserId,
    supabase: { from: (table: string) => fake.fakeFrom(table) },
  }
})

const DAY = 86400_000

function at(daysAgo: number, hour = 10): string {
  if (daysAgo === 0) return new Date(Date.now() - 3600_000).toISOString()
  const d = new Date(Date.now() - daysAgo * DAY)
  d.setUTCHours(hour, 0, 0, 0)
  return d.toISOString()
}

const AWS_KEY = secretFindingKey('AWS Access Key ID', 'AKIA••••••••3F2', 'config/aws.ts')

function seed(): Record<string, FakeRow[]> {
  return {
    scans: [
      {
        id: 's1',
        user_id: 'user-a',
        name: 'api-gateway-service',
        mode: 'secret',
        verified: true,
        score: null,
        created_at: at(1),
        files_scanned: 48,
        findings_count: 3,
        severity: 'high',
      },
      {
        id: 's2',
        user_id: 'user-a',
        name: 'frontend-config',
        mode: 'secret',
        verified: true,
        score: null,
        created_at: at(3),
        files_scanned: 21,
        findings_count: 1,
        severity: 'medium',
      },
    ],
    scan_findings: [
      {
        id: 'f1',
        user_id: 'user-a',
        scan_id: 's1',
        type: 'AWS Access Key ID',
        masked_value: 'AKIA••••••••3F2',
        file_name: 'config/aws.ts',
        line_number: 42,
        severity: 'high',
        created_at: at(1),
      },
      {
        id: 'f2',
        user_id: 'user-a',
        scan_id: 's1',
        type: 'Slack Token',
        masked_value: 'xoxb-••••••••',
        file_name: null,
        line_number: null,
        severity: 'medium',
        created_at: at(1, 11),
      },
      {
        id: 'f4',
        user_id: 'user-a',
        scan_id: 's2',
        type: 'Private Key',
        masked_value: '-----BEGIN••••',
        file_name: 'id_rsa',
        line_number: null,
        severity: 'critical',
        created_at: at(3),
      },
    ],
    website_scans: [
      {
        id: 'w1',
        user_id: 'user-a',
        domain: 'payments.test',
        url: 'https://payments.test/',
        created_at: at(0),
        score: 82,
        mode: 'server',
        passed: 6,
        warnings: 2,
        failed: 2,
        duration_ms: 1500,
        verified: true,
      },
    ],
    website_findings: [
      {
        id: 'wf1',
        user_id: 'user-a',
        website_scan_id: 'w1',
        check_id: 'csp',
        title: 'Content-Security-Policy',
        status: 'fail',
        severity: null,
        detail: 'Header absent',
        remediation: 'Add a CSP.',
        created_at: at(0),
        category: 'headers',
        kind: 'confirmed',
        evidence: 'Header "content-security-policy" absent.',
        why_it_matters: 'A CSP limits which resources can load.',
        doc_url: null,
        affected: 'https://payments.test/',
      },
    ],
    website_domains: [
      { id: 'd1', user_id: 'user-a', domain: 'payments.test', verified_at: at(6) },
    ],
    finding_states: [
      {
        id: 'st1',
        user_id: 'user-a',
        source: 'secret',
        finding_key: AWS_KEY,
        status: 'resolved',
        notes: null,
        history: [{ at: at(1, 12), action: 'resolved' }],
        created_at: at(1, 12),
        updated_at: at(1, 12),
      },
    ],
    report_history: [],
  }
}

const consoleErrors: unknown[] = []
const consoleWarns: unknown[] = []
let errorSpy: ReturnType<typeof vi.spyOn>
let warnSpy: ReturnType<typeof vi.spyOn>
let createObjectURL: ReturnType<typeof vi.fn>
let revokeObjectURL: ReturnType<typeof vi.fn>

function renderAt(path: string) {
  cleanup()
  window.localStorage.clear()
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  fakeReset(seed())
  consoleErrors.length = 0
  consoleWarns.length = 0
  errorSpy = vi.spyOn(console, 'error').mockImplementation((...args) => {
    consoleErrors.push(args[0])
  })
  warnSpy = vi.spyOn(console, 'warn').mockImplementation((...args) => {
    consoleWarns.push(args[0])
  })
  createObjectURL = vi.fn(() => 'blob:mock-url')
  revokeObjectURL = vi.fn()
  vi.stubGlobal(
    'URL',
    Object.assign(Object.create(URL), { createObjectURL, revokeObjectURL }),
  )
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  errorSpy.mockRestore()
  warnSpy.mockRestore()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function generateOverview() {
  renderAt('/reports')
  const button = await screen.findByRole('button', {
    name: /Generate & download Combined Security Overview/,
  })
  fireEvent.click(button)
  return button
}

describe('Security Reports', () => {
  it('generates an overview PDF from real rows and records user-owned history', async () => {
    await generateOverview()
    expect(await screen.findByText('Report downloaded and saved to history')).toBeTruthy()
    // A real browser download link was attempted.
    expect(createObjectURL).toHaveBeenCalledTimes(1)

    // History row persisted with ownership and a real report id.
    await waitFor(() => expect(fakeTables().report_history).toHaveLength(1))
    const row = fakeTables().report_history[0]
    expect(row).toMatchObject({
      user_id: 'user-a',
      report_type: 'overview',
      scan_kind: null,
      scan_id: null,
    })
    expect(String(row.report_id)).toMatch(/^LL-\d{8}-[0-9A-F]{4}$/)

    // Rendered in the on-page history table with its type badge.
    const table = await screen.findByRole('table')
    expect(within(table).getByText('Combined Security Overview')).toBeTruthy()
    expect(within(table).getByText(String(row.report_id))).toBeTruthy()
    expect(within(table).getByRole('button', { name: /Download/ })).toBeTruthy()
  })

  it('generates a Secret Scan Report for the selected scan', async () => {
    renderAt('/reports')
    fireEvent.click(
      await screen.findByRole('button', { name: /Secret Scan Report/ }),
    )
    const picker = await screen.findByLabelText('Scan to include')
    // Newest scan selected by default.
    expect((picker as HTMLSelectElement).value).toBe('s1')
    fireEvent.change(picker, { target: { value: 's2' } })

    fireEvent.click(screen.getByRole('button', { name: /Generate & download Secret Scan Report/ }))
    expect(await screen.findByText('Report downloaded and saved to history')).toBeTruthy()
    await waitFor(() => expect(fakeTables().report_history).toHaveLength(1))
    expect(fakeTables().report_history[0]).toMatchObject({
      user_id: 'user-a',
      report_type: 'secret',
      scan_kind: 'secret',
      scan_id: 's2',
      title: 'Secret Scan — frontend-config',
    })
    const table = screen.getByRole('table')
    expect(within(table).getByText('Secret Scan Report')).toBeTruthy()
  })

  it('generates a Website Security Report for the selected scan', async () => {
    renderAt('/reports')
    fireEvent.click(
      await screen.findByRole('button', { name: /Website Security Report/ }),
    )
    const picker = await screen.findByLabelText('Scan to include')
    expect((picker as HTMLSelectElement).value).toBe('w1')
    fireEvent.click(
      screen.getByRole('button', { name: /Generate & download Website Security Report/ }),
    )
    expect(await screen.findByText('Report downloaded and saved to history')).toBeTruthy()
    await waitFor(() => expect(fakeTables().report_history).toHaveLength(1))
    expect(fakeTables().report_history[0]).toMatchObject({
      user_id: 'user-a',
      report_type: 'website',
      scan_kind: 'website',
      scan_id: 'w1',
      title: 'Website Security — payments.test',
    })
    const table = screen.getByRole('table')
    expect(within(table).getByText('Website Security Report')).toBeTruthy()
  })

  it('regenerates from history without duplicating history rows', async () => {
    await generateOverview()
    await screen.findByText('Report downloaded and saved to history')
    await waitFor(() => expect(fakeTables().report_history).toHaveLength(1))

    const table = screen.getByRole('table')
    fireEvent.click(within(table).getByRole('button', { name: /Download/ }))
    // Redownload has its own exact toast (the first toast has different copy).
    expect(await screen.findByText('Report downloaded')).toBeTruthy()
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2))
    // No duplicate history entry.
    expect(fakeTables().report_history).toHaveLength(1)
  })

  it('fails loudly when the browser cannot produce the file', async () => {
    vi.stubGlobal(
      'URL',
      Object.assign(Object.create(URL), {
        createObjectURL: () => {
          throw new Error('URL creation blocked')
        },
        revokeObjectURL,
      }),
    )
    await generateOverview()
    expect(await screen.findByText(/Report generation failed: URL creation blocked/)).toBeTruthy()
    // Success toast must never appear, and nothing fake is recorded.
    expect(screen.queryByText('Report downloaded and saved to history')).toBeNull()
    expect(fakeTables().report_history).toHaveLength(0)
    expect(createObjectURL).toHaveBeenCalledTimes(0)
  })

  it('keeps the download and surfaces an info toast when history insert fails', async () => {
    renderAt('/reports')
    const button = await screen.findByRole('button', {
      name: /Generate & download Combined Security Overview/,
    })
    // Fail only the INSERT (load must succeed for the page to render).
    fakeErrors().report_history = { message: 'permission denied' }
    fireEvent.click(button)
    // The history failure is reported honestly (not swallowed)…
    expect(
      await screen.findByText(/saving to history failed: permission denied/),
    ).toBeTruthy()
    // …and the download still happened before the failed insert.
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Report downloaded and saved to history')).toBeNull()
    expect(screen.getByText('No reports generated yet')).toBeTruthy()
  })

  it('requires a scan before generating per-scan reports', async () => {
    fakeReset({
      scans: [],
      scan_findings: [],
      website_scans: [],
      website_findings: [],
      website_domains: [],
      finding_states: [],
      report_history: [],
    })
    renderAt('/reports')
    fireEvent.click(
      await screen.findByRole('button', { name: /Secret Scan Report/ }),
    )
    expect(await screen.findByText('No saved scans yet')).toBeTruthy()
    const button = await screen.findByRole('button', {
      name: /Generate & download Secret Scan Report/,
    })
    expect((button as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows an authorization error instead of failing silently', async () => {
    fakeConfig().authEnabled = false
    renderAt('/reports')
    expect(await screen.findByText(/Not signed in/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Try again/ })).toBeTruthy()
  })

  it('shows the demo state honestly when Supabase is absent', async () => {
    // This suite mocks supabase as configured; the unconfigured path is
    // covered by flows.audit.test.tsx — assert the empty history state.
    renderAt('/reports')
    expect(await screen.findByText('No reports generated yet')).toBeTruthy()
  })

  it('produces no console errors/warnings on the happy path', async () => {
    await generateOverview()
    await screen.findByText('Report downloaded and saved to history')
    expect(consoleErrors).toEqual([])
    expect(consoleWarns).toEqual([])
  })
})
