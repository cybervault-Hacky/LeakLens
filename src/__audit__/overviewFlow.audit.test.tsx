// @vitest-environment jsdom
/**
 * Security Overview (task 10, Phase 2): real Supabase aggregates, score
 * methodology, trend data, activity navigation, quick actions, honest
 * empty/error states. Runs against the in-memory Supabase double with
 * seeded rows; no fabricated data is ever rendered.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import App from '../App'
import { secretFindingKey } from '../lib/findings'
import { fakeErrors, fakeReset, type FakeRow } from './fakeSupabase'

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
        // Duplicate of f1 in the same scan — must dedupe to one issue.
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
        id: 'w2',
        user_id: 'user-a',
        domain: 'blog.test',
        url: 'https://blog.test/',
        created_at: at(4),
        score: 100,
        mode: 'server',
        passed: 10,
        warnings: 0,
        failed: 0,
        duration_ms: 900,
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
        severity: null, // → medium default
        detail: 'Header absent',
        remediation: 'Add a CSP',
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
        detail: 'Header present but max-age < 1yr',
        remediation: 'Raise max-age',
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
        severity: null, // → informational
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
      {
        // Older scan for the same domain: same check, critical — must be
        // superseded by wf1's severity, not double-counted.
        id: 'wf4',
        user_id: 'user-a',
        website_scan_id: 'w3',
        check_id: 'csp',
        title: 'Content-Security-Policy',
        status: 'fail',
        severity: 'critical',
        detail: 'Header absent',
        remediation: 'Add a CSP',
        created_at: at(5),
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
      { id: 'd2', user_id: 'user-a', domain: 'blog.test', verified_at: at(6) },
      { id: 'd3', user_id: 'user-a', domain: 'ghost.test', verified_at: at(6) },
    ],
    finding_states: [
      {
        id: 'st1',
        user_id: 'user-a',
        source: 'secret',
        finding_key: AWS_KEY,
        status: 'resolved',
        notes: 'Key rotated',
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

/** Primary label of each activity-row button, in display order. */
function activityPrimaries(container: HTMLElement): string[] {
  return within(container)
    .getAllByRole('button')
    .map((b) => b.querySelector('span')!.textContent ?? '')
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

describe('Security Overview', () => {
  it('renders the six real-data summary tiles with exact row counts', async () => {
    renderAt('/')
    // 3 verified domains, 3 website scans, 2 secret scans,
    // 5 open (2 secret + 3 website after the resolved overlay),
    // 1 critical (the superseded old website critical must not count),
    // 1 resolved.
    const expectations: Array<[string, string]> = [
      ['Verified websites', '3'],
      ['Website scans', '3'],
      ['Secret scans', '2'],
      ['Open findings', '5'],
      ['Critical findings', '1'],
      ['Resolved findings', '1'],
    ]
    for (const [label, value] of expectations) {
      const tile = await screen.findByText(label)
      expect(tile.parentElement!.textContent).toContain(value)
    }
  })

  it('computes the posture score from both components with methodology on screen', async () => {
    renderAt('/')
    // website: (16 pass + 0.5×2 warn) / 20 = 17/20 = 85;
    // secret: critical 8 + medium 2 = 10 → 90;
    // score = round((85 + 90) / 2) = 88.
    expect(await screen.findByText('88')).toBeTruthy()
    const method = await screen.findByText('How the score is calculated')
    fireEvent.click(method)
    expect(screen.getByText(/weighted average of the components/)).toBeTruthy()
    expect(screen.getByText(/never counted as passing/)).toBeTruthy()
    expect(screen.getByText(/never 0/)).toBeTruthy()
    // Components and coverage are explicit.
    expect(screen.getByText(/Included: website checks \+ secret exposure/)).toBeTruthy()
    expect(screen.getByText(/1 site not yet covered/)).toBeTruthy()
  })

  it('renders all four trend charts with real historical points', async () => {
    renderAt('/')
    const scoreChart = await screen.findByRole('img', { name: /Security score over time/ })
    expect(scoreChart.getAttribute('aria-label')).toMatch(/score 82/)
    expect(scoreChart.getAttribute('aria-label')).toMatch(/score 100/)
    expect(screen.getByRole('img', { name: /Findings discovered per day/ })).toBeTruthy()
    expect(screen.getByRole('img', { name: /Findings resolved per day/ })).toBeTruthy()
    expect(
      screen.getByRole('img', {
        name: /Severity distribution: Critical 1, High 0, Medium 2, Low 1, Informational 1/,
      }),
    ).toBeTruthy()
  })

  it('lists recent activity from both modules with the newest first', async () => {
    renderAt('/')
    const secretCard = (await screen.findByText('Latest secret scans'))
      .parentElement as HTMLElement
    expect(activityPrimaries(secretCard)).toEqual([
      'api-gateway-service',
      'frontend-config',
    ])

    const webCard = (await screen.findByText('Latest website scans'))
      .parentElement as HTMLElement
    expect(activityPrimaries(webCard)).toEqual([
      'payments.test',
      'blog.test',
      'payments.test',
    ])

    const newCard = (await screen.findByText('Newly discovered'))
      .parentElement as HTMLElement
    // Newest discoveries first: the banner/HSTS issues were first seen today.
    expect(within(newCard).getByText('Server banner disclosure')).toBeTruthy()
    expect(within(newCard).getByText('HTTP Strict-Transport-Security')).toBeTruthy()
    expect(within(newCard).getByText('Slack Token')).toBeTruthy()
    // "Discovered" means FIRST seen: CSP's group was first recorded by the
    // older w3 scan, so it sits outside the 5-item window — and resolution
    // never rewrites discovery history (AWS still counts as discovered).
    expect(within(newCard).queryByText('Content-Security-Policy')).toBeNull()
    expect(within(newCard).getByText('AWS Access Key ID')).toBeTruthy()

    const resolvedCard = (await screen.findByText('Recently resolved'))
      .parentElement as HTMLElement
    expect(within(resolvedCard).getByText('AWS Access Key ID')).toBeTruthy()
  })

  it('navigates a website activity card to its saved report', async () => {
    renderAt('/')
    const webCard = (await screen.findByText('Latest website scans'))
      .parentElement as HTMLElement
    // Two payments.test rows exist — the first is the newest scan (w1).
    fireEvent.click(within(webCard).getAllByText('payments.test')[0])
    // Website Security opens straight into the saved scan report.
    expect(await screen.findByText('Back to history')).toBeTruthy()
    expect(await screen.findByText('Security report')).toBeTruthy()
    expect(screen.getAllByText('Content-Security-Policy').length).toBeGreaterThan(0)
  })

  it('navigates a new finding to its detail view in the Findings Center', async () => {
    renderAt('/')
    const newCard = (await screen.findByText('Newly discovered'))
      .parentElement as HTMLElement
    fireEvent.click(within(newCard).getByText('Slack Token'))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.getAttribute('aria-label')).toContain('Slack Token')
    expect(dialog.textContent).toContain('xoxb-••••••••')
    expect(dialog.textContent).toContain('Original scan')
    expect(dialog.textContent).toContain('api-gateway-service')
  })

  it('navigates a secret scan activity card to its saved scan report', async () => {
    renderAt('/')
    const secretCard = (await screen.findByText('Latest secret scans'))
      .parentElement as HTMLElement
    fireEvent.click(within(secretCard).getByText('api-gateway-service'))
    const dialog = await screen.findByRole('dialog', {
      name: /Scan report: api-gateway-service/,
    })
    expect(dialog.textContent).toContain('Secret Scan Report')
    expect(dialog.textContent).toContain('AWS Access Key ID')
    // Masked only — raw values never reach the UI.
    expect(dialog.textContent).toContain('AKIA••••••••3F2')
    expect(dialog.textContent).not.toContain('AKIAIOSFODNN7EXAMPLE')
    // Rule explanation/remediation is real engine text, not invented copy.
    expect(dialog.textContent).toContain('was found in source code')
    expect(dialog.textContent).toContain('Rotate the key immediately')
  })

  it('quick actions navigate to their real pages', async () => {
    renderAt('/')
    fireEvent.click(await screen.findByRole('link', { name: /Start Secret Scan/ }))
    expect(screen.getByText('Paste Code')).toBeTruthy()

    renderAt('/')
    fireEvent.click(await screen.findByRole('link', { name: /View Findings Center/ }))
    expect(await screen.findByRole('heading', { name: 'Findings Center' })).toBeTruthy()
    // Real data flows in — no demo placeholder.
    expect(await screen.findByText('AWS Access Key ID')).toBeTruthy()

    renderAt('/')
    fireEvent.click(await screen.findByRole('link', { name: /View Security Reports/ }))
    expect(await screen.findByRole('heading', { name: 'Security Reports' })).toBeTruthy()
    expect(await screen.findByRole('button', { name: /Generate & download/ })).toBeTruthy()
  })

  it('shows an honest empty state when the user has no data at all', async () => {
    fakeReset({
      scans: [],
      scan_findings: [],
      website_scans: [],
      website_findings: [],
      website_domains: [],
      finding_states: [],
      report_history: [],
    })
    renderAt('/')
    // Tiles show honest zeros (zero rows is a real 0, not "unavailable").
    const verifiedTile = await screen.findByText('Verified websites')
    expect(verifiedTile.parentElement!.textContent).toContain('0')
    // Score is unavailable, never a fake 0 (ring + both component rows).
    expect((await screen.findAllByText('—')).length).toBeGreaterThanOrEqual(3)
    expect(screen.getByText('unavailable')).toBeTruthy()
    expect(screen.queryByText('0 / 100')).toBeNull()
    expect(
      screen.getByText(/a score is unavailable until real scan data exists/),
    ).toBeTruthy()
    // Charts explain themselves instead of drawing fake lines.
    expect(screen.getByText('No scored scans yet — run a server-side website scan to start the trend.')).toBeTruthy()
    expect(
      screen.getByText('Nothing discovered in the last 14 days — run scans to start tracking.'),
    ).toBeTruthy()
    expect(
      screen.getByText(
        'No resolutions recorded yet — mark findings as resolved in the Findings Center.',
      ),
    ).toBeTruthy()
    expect(screen.getByText('No findings yet — run a scan.')).toBeTruthy()
    // Activity cards are honest too (some copies repeat across cards/charts).
    expect(screen.getAllByText('No website scans yet.').length).toBeGreaterThan(0)
    expect(screen.getAllByText('No secret scans yet.').length).toBeGreaterThan(0)
  })

  it('surfaces database failures instead of silently ignoring them', async () => {
    fakeErrors().scans = { message: 'boom' }
    renderAt('/')
    expect(await screen.findByText(/Couldn’t load the overview/)).toBeTruthy()
    expect(screen.getByText(/boom/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Try again/ })).toBeTruthy()
  })

  it('produces no console errors/warnings while rendering', async () => {
    renderAt('/')
    await screen.findByText('Verified websites')
    expect(consoleErrors).toEqual([])
    expect(consoleWarns).toEqual([])
  })
})
