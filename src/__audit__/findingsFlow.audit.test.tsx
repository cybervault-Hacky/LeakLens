// @vitest-environment jsdom
/**
 * Findings Center (task 10, Phase 3): both scanners in one list without
 * merging engines, working filters/search, detail views with actual
 * evidence, and status/note persistence with ownership — against the
 * in-memory Supabase double. Original scan rows must never change.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import App from '../App'
import { secretFindingKey, websiteFindingKey } from '../lib/findings'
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
const PK_KEY = secretFindingKey('Private Key', '-----BEGIN••••', 'id_rsa')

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
        id: 'f3',
        user_id: 'user-a',
        scan_id: 's1',
        type: 'AWS Access Key ID',
        masked_value: 'AKIA••••••••3F2',
        file_name: 'config/aws.ts',
        line_number: 42,
        severity: 'high',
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
      {
        id: 'w3',
        user_id: 'user-a',
        domain: 'payments.test',
        url: 'https://payments.test/',
        created_at: at(5),
        score: 60,
        mode: 'server',
        passed: 4,
        warnings: 0,
        failed: 4,
        duration_ms: 1100,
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
      {
        id: 'wf2',
        user_id: 'user-a',
        website_scan_id: 'w1',
        check_id: 'hsts',
        title: 'HTTP Strict-Transport-Security',
        status: 'warn',
        severity: 'low',
        detail: 'max-age < 1yr',
        remediation: 'Raise max-age.',
        created_at: at(0),
        category: 'headers',
        kind: 'confirmed',
        evidence: 'Strict-Transport-Security: max-age=15552000',
        why_it_matters: 'HSTS prevents downgrade attacks.',
        doc_url: null,
        affected: 'https://payments.test/',
      },
      {
        id: 'wf3',
        user_id: 'user-a',
        website_scan_id: 'w1',
        check_id: 'server-banner',
        title: 'Server banner disclosure',
        status: 'info',
        severity: null,
        detail: 'Server: nginx/1.24',
        remediation: null,
        created_at: at(0),
        category: 'exposure',
        kind: 'informational',
        evidence: 'Server: nginx/1.24',
        why_it_matters: 'Banners help attackers fingerprint versions.',
        doc_url: null,
        affected: 'https://payments.test/',
      },
    ],
    website_domains: [
      { id: 'd1', user_id: 'user-a', domain: 'payments.test', verified_at: at(6) },
      { id: 'd2', user_id: 'user-a', domain: 'blog.test', verified_at: at(6) },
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
})

afterEach(() => {
  cleanup()
  errorSpy.mockRestore()
  warnSpy.mockRestore()
})

describe('Findings Center', () => {
  it('lists findings from both scanners with source badges and counts', async () => {
    renderAt('/findings')
    expect(await screen.findByText('Content-Security-Policy')).toBeTruthy()
    expect(screen.getByText('AWS Access Key ID')).toBeTruthy()
    expect(screen.getByText('Slack Token')).toBeTruthy()
    expect(screen.getByText('Private Key')).toBeTruthy()
    expect(screen.getByText('5 open · 1 resolved')).toBeTruthy()

    const table = screen.getByRole('table')
    // Both engines are represented, labelled by module.
    expect(within(table).getAllByText('Secret Scanner').length).toBeGreaterThan(0)
    expect(within(table).getAllByText('Website Security').length).toBeGreaterThan(0)
    // Masked values never leak into the list.
    expect(screen.queryByText(/AKIAIOSFODNN7EXAMPLE/)).toBeNull()
  })

  it('filters by severity — including the superseded-critical trap', async () => {
    renderAt('/findings')
    await screen.findByText('Content-Security-Policy')
    fireEvent.click(screen.getByRole('button', { name: 'Critical' }))
    expect(screen.getByText('Private Key')).toBeTruthy()
    // The old critical CSP row was superseded by the latest (medium) — it
    // must NOT appear under Critical.
    expect(screen.queryByText('Content-Security-Policy')).toBeNull()
    expect(screen.queryByText('Slack Token')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'All severities' }))
    expect(screen.getByText('Slack Token')).toBeTruthy()
  })

  it('filters by status', async () => {
    renderAt('/findings')
    await screen.findByText('Content-Security-Policy')
    fireEvent.change(screen.getByLabelText('Filter by status'), {
      target: { value: 'resolved' },
    })
    expect(screen.getByText('AWS Access Key ID')).toBeTruthy()
    expect(screen.queryByText('Private Key')).toBeNull()
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'open' } })
    expect(screen.getByText('Private Key')).toBeTruthy()
    expect(screen.queryByText('AWS Access Key ID')).toBeNull()
  })

  it('filters by source module', async () => {
    renderAt('/findings')
    await screen.findByText('Content-Security-Policy')
    fireEvent.change(screen.getByLabelText('Filter by source'), {
      target: { value: 'website' },
    })
    expect(screen.getByText('Content-Security-Policy')).toBeTruthy()
    expect(screen.getByText('HTTP Strict-Transport-Security')).toBeTruthy()
    expect(screen.getByText('Server banner disclosure')).toBeTruthy()
    expect(screen.queryByText('Slack Token')).toBeNull()
    fireEvent.change(screen.getByLabelText('Filter by source'), { target: { value: 'secret' } })
    expect(screen.getByText('Private Key')).toBeTruthy()
    expect(screen.queryByText('Content-Security-Policy')).toBeNull()
  })

  it('searches by title and affected resource', async () => {
    renderAt('/findings')
    const search = await screen.findByPlaceholderText(
      'Search by finding title or affected resource…',
    )
    fireEvent.change(search, { target: { value: 'payments' } })
    expect(screen.getByText('Content-Security-Policy')).toBeTruthy()
    expect(screen.getByText('HTTP Strict-Transport-Security')).toBeTruthy()
    expect(screen.queryByText('Slack Token')).toBeNull()

    fireEvent.change(search, { target: { value: 'AWS' } })
    expect(screen.getByText('AWS Access Key ID')).toBeTruthy()
    expect(screen.queryByText('Private Key')).toBeNull()

    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByText('No search results')).toBeTruthy()
    expect(screen.getByText(/Nothing matches “zzz”/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Clear search/ })).toBeTruthy()
  })

  it('opens a detail with actual evidence, impact, remediation, and original scan', async () => {
    renderAt('/findings')
    fireEvent.click(await screen.findByRole('button', { name: 'AWS Access Key ID' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.getAttribute('aria-label')).toBe('Finding details: AWS Access Key ID')
    // Actual stored evidence — masked value + file + line.
    expect(dialog.textContent).toContain('AKIA••••••••3F2 — config/aws.ts (line 42)')
    // Real rule text from the scanner engine.
    expect(dialog.textContent).toContain('was found in source code')
    expect(dialog.textContent).toContain('Rotate the key immediately')
    // Severity-derived impact language (not invented).
    expect(dialog.textContent).toContain('High severity — significant access')
    // Original scan reference — never fabricated.
    expect(dialog.textContent).toContain('Original scan')
    expect(dialog.textContent).toContain('api-gateway-service')
    // Status history from the overlay.
    expect(dialog.textContent).toContain('Status history')
    expect(dialog.textContent).toContain('Resolved')
    // No raw credential anywhere.
    expect(dialog.textContent).not.toContain('AKIAIOSFODNN7EXAMPLE')
  })

  it('opens a website finding with its stored evidence and scan reference', async () => {
    renderAt('/findings')
    fireEvent.click(await screen.findByRole('button', { name: 'Content-Security-Policy' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Header "content-security-policy" absent.')
    expect(dialog.textContent).toContain('A CSP limits which resources can load.')
    expect(dialog.textContent).toContain('Add a CSP.')
    expect(dialog.textContent).toContain('https://payments.test/')
    expect(dialog.textContent).toContain('Open original report')
  })

  it('marks a finding resolved — persists with ownership, originals untouched', async () => {
    renderAt('/findings')
    fireEvent.click(await screen.findByRole('button', { name: 'Private Key' }))
    const dialog = await screen.findByRole('dialog')
    const originalsBefore = JSON.stringify(fakeTables().scan_findings)
    const websiteBefore = JSON.stringify(fakeTables().website_findings)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark as resolved' }))
    expect(await screen.findByText('Finding marked as resolved')).toBeTruthy()
    // Footer flips to reopen — status change applied in the UI.
    expect(await within(screen.getByRole('dialog')).findByRole('button', {
      name: 'Reopen finding',
    })).toBeTruthy()

    // Persisted row: owned by the user, keyed to the original finding.
    await waitFor(() =>
      expect(
        fakeTables().finding_states.find((r) => r.finding_key === PK_KEY),
      ).toBeDefined(),
    )
    const row = fakeTables().finding_states.find((r) => r.finding_key === PK_KEY)!
    expect(row).toMatchObject({
      user_id: 'user-a',
      source: 'secret',
      status: 'resolved',
      finding_key: PK_KEY,
    })
    expect((row.history as Array<{ action: string }>).map((h) => h.action)).toEqual([
      'resolved',
    ])
    expect(fakeConfig().ensureUserCalls).toBeGreaterThan(0)

    // Original scan rows are never mutated or deleted.
    expect(JSON.stringify(fakeTables().scan_findings)).toBe(originalsBefore)
    expect(JSON.stringify(fakeTables().website_findings)).toBe(websiteBefore)

    // Counts update after reload.
    expect(await screen.findByText('4 open · 2 resolved')).toBeTruthy()
  })

  it('reopens a resolved finding and records the status change', async () => {
    renderAt('/findings')
    fireEvent.click(await screen.findByRole('button', { name: 'AWS Access Key ID' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reopen finding' }))
    expect(await screen.findByText('Finding reopened')).toBeTruthy()
    await waitFor(() => {
      const row = fakeTables().finding_states.find((r) => r.finding_key === AWS_KEY)!
      expect(row.status).toBe('open')
      expect((row.history as Array<{ action: string }>).map((h) => h.action)).toEqual([
        'resolved',
        'reopened',
      ])
    })
    expect(await screen.findByText('6 open · 0 resolved')).toBeTruthy()
  })

  it('saves remediation notes against the original finding key', async () => {
    renderAt('/findings')
    fireEvent.click(await screen.findByRole('button', { name: 'Content-Security-Policy' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByPlaceholderText('Add what you did to fix this…'), {
      target: { value: 'CSP deployed via reverse proxy on 2026-12-22.' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Remediation note saved')).toBeTruthy()
    const CSP_KEY = websiteFindingKey('payments.test', 'csp')
    await waitFor(() =>
      expect(fakeTables().finding_states.find((r) => r.finding_key === CSP_KEY)).toBeDefined(),
    )
    const row = fakeTables().finding_states.find((r) => r.finding_key === CSP_KEY)!
    expect(row.user_id).toBe('user-a')
    expect(row.source).toBe('website')
    expect(row.notes).toContain('CSP deployed via reverse proxy')
    expect((row.history as Array<{ action: string }>)[0].action).toBe('note')
  })

  it('shows the professional empty state when there are no findings', async () => {
    fakeReset({
      scans: [],
      scan_findings: [],
      website_scans: [],
      website_findings: [],
      website_domains: [],
      finding_states: [],
      report_history: [],
    })
    renderAt('/findings')
    expect(await screen.findByText('No findings discovered')).toBeTruthy()
    expect(
      screen.getByText(
        /Findings from the Secret Scanner and Website Security will appear here/,
      ),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: /Start a scan/ })).toBeTruthy()
    // Never fake rows.
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('shows an authorization error instead of failing silently', async () => {
    fakeConfig().authEnabled = false
    renderAt('/findings')
    expect(await screen.findByText(/Not signed in/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Try again/ })).toBeTruthy()
  })

  it('surfaces database failures instead of ignoring them', async () => {
    fakeErrors().finding_states = { message: 'rls exploded' }
    renderAt('/findings')
    expect(await screen.findByText(/Couldn’t load findings/)).toBeTruthy()
    expect(screen.getByText(/rls exploded/)).toBeTruthy()
  })

  it('produces no console errors/warnings', async () => {
    renderAt('/findings')
    await screen.findByText('Content-Security-Policy')
    expect(consoleErrors).toEqual([])
    expect(consoleWarns).toEqual([])
  })
})
