// @vitest-environment jsdom
/**
 * Website Security module flow tests: navigation (desktop + mobile drawer),
 * URL validation, DNS ownership verification, the scan workflow, report,
 * persistence into the module's own tables, and its separate history tab.
 *
 * Only two boundaries are replaced: src/lib/supabase (in-memory tables, like
 * completeFlow) and global fetch (DNS-over-HTTPS + reachability probe).
 * The real engine, page, verification card, and report components run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import App from '../App'
import { PENDING_VERIFICATION_KEY, VERIFIED_SITES_KEY } from '../lib/websiteScan'

const db = vi.hoisted(() => ({
  configured: true,
  authEnabled: true,
  userPromise: null as Promise<string | null> | null,
  websiteScans: [] as Array<Record<string, unknown>>,
  websiteFindings: [] as Array<Record<string, unknown>>,
  websiteDomains: [] as Array<Record<string, unknown>>,
  scanInsertError: null as string | null,
  /** When set, functions.invoke returns this (server-scan path tests). */
  serverResponse: null as { data: unknown; error: unknown } | null,
}))

vi.mock('../lib/supabase', () => {
  const client = {
    functions: {
      invoke: async () =>
        db.serverResponse ?? { data: null, error: new Error('functions.invoke not mocked') },
    },
    from(table: string) {
      if (table === 'website_scans') {
        return {
          insert(row: Record<string, unknown>) {
            return {
              select: () => ({
                single: async () => {
                  if (db.scanInsertError) {
                    return { data: null, error: { message: db.scanInsertError, code: '42501' } }
                  }
                  const id = `ws-${db.websiteScans.length + 1}`
                  db.websiteScans.push({ id, created_at: new Date().toISOString(), ...row })
                  return { data: { id }, error: null }
                },
              }),
            }
          },
          select: () => ({
            order: async () => ({ data: [...db.websiteScans].reverse(), error: null }),
          }),
          delete: () => ({ eq: async () => ({ error: null }) }),
        }
      }
      if (table === 'website_domains') {
        return {
          upsert(row: Record<string, unknown>) {
            return {
              select: () => ({
                single: async () => {
                  const existing = db.websiteDomains.find(
                    (d) => d.user_id === row.user_id && d.domain === row.domain,
                  )
                  if (existing) {
                    Object.assign(existing, row)
                  } else {
                    db.websiteDomains.push({ id: `wd-${db.websiteDomains.length + 1}`, ...row })
                  }
                  return { data: { id: 'wd-1' }, error: null }
                },
              }),
            }
          },
          select: () => ({
            order: async () => ({ data: [...db.websiteDomains], error: null }),
          }),
        }
      }
      // website_findings
      return {
        insert(rows: Array<Record<string, unknown>>) {
          db.websiteFindings.push(...rows)
          return Promise.resolve({ error: null })
        },
        select: () => ({
          eq: async (_col: string, value: unknown) => ({
            data: db.websiteFindings.filter((r) => r.website_scan_id === value),
            error: null,
          }),
          in: async (col: string, values: unknown[]) => ({
            data: db.websiteFindings.filter((r) => values.includes(r[col])),
            error: null,
          }),
        }),
      }
    },
  }
  return {
    get isSupabaseConfigured() {
      return db.configured
    },
    get supabase() {
      return db.configured ? client : null
    },
    ensureUserId(): Promise<string | null> {
      if (!db.userPromise) {
        db.userPromise = Promise.resolve(db.authEnabled ? 'anon-user-1' : null)
      }
      return db.userPromise
    },
  }
})

/** Well-configured DNS answers for example.com, plus live nonce lookup. */
function installDns(opts: { dmarc?: string; ownershipRecord?: string } = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('dns.google') || url.includes('cloudflare-dns')) {
      const u = new URL(url)
      const name = (u.searchParams.get('name') ?? '').replace(/\.$/, '')
      const type = u.searchParams.get('type') ?? 'A'
      const key = `${name}:${type}`

      // Ownership TXT: static override for failure tests, otherwise the
      // nonce the page stored when verification began.
      if (key === '_leaklens.example.com:TXT') {
        if (opts.ownershipRecord !== undefined) {
          return json({
            Status: 0,
            Answer: opts.ownershipRecord
              ? [{ name: '_leaklens.example.com.', type: 16, TTL: 60, data: opts.ownershipRecord }]
              : [],
          })
        }
        const pending = JSON.parse(
          window.localStorage.getItem(PENDING_VERIFICATION_KEY) ?? '{}',
        ) as Record<string, { nonce?: string }>
        const nonce = pending['example.com']?.nonce
        return json({
          Status: 0,
          Answer: nonce
            ? [{ name: '_leaklens.example.com.', type: 16, TTL: 60, data: `"leaklens-verify=${nonce}"` }]
            : [],
        })
      }

      const records: Record<string, unknown> = {
        'example.com:A': {
          Status: 0,
          AD: true,
          Answer: [{ name: 'example.com.', type: 1, TTL: 60, data: '1.2.3.4' }],
        },
        'example.com:CAA': {
          Status: 0,
          Answer: [{ name: 'example.com.', type: 257, TTL: 60, data: '0 issue "letsencrypt.org"' }],
        },
        'example.com:MX': {
          Status: 0,
          Answer: [{ name: 'example.com.', type: 15, TTL: 60, data: '10 mail.example.com.' }],
        },
        'example.com:TXT': {
          Status: 0,
          Answer: [
            {
              name: 'example.com.',
              type: 16,
              TTL: 60,
              data: '"v=spf1 -all"',
            },
          ],
        },
        '_dmarc.example.com:TXT': {
          Status: 0,
          Answer: [
            {
              name: '_dmarc.example.com.',
              type: 16,
              TTL: 60,
              data: opts.dmarc ?? '"v=DMARC1; p=reject"',
            },
          ],
        },
      }
      return json((records[key] as unknown) ?? { Status: 3 })
    }
    return { ok: true, status: 0 } // reachability probe (opaque no-cors)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock

  function json(body: unknown) {
    return { ok: true, status: 200, json: async () => body }
  }
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
}

/** The module now opens on the Dashboard tab — switch to New Scan first. */
function gotoScanTab() {
  fireEvent.click(screen.getByRole('button', { name: /New Scan/ }))
}

async function scanExampleDotCom() {
  renderAt('/website')
  gotoScanTab()
  fireEvent.change(screen.getByPlaceholderText('https://example.com'), {
    target: { value: 'example.com' },
  })
  fireEvent.click(screen.getByRole('button', { name: /Start scan/ }))
  expect(await screen.findByText('Verify you own example.com')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Verify ownership/ }))
}

beforeEach(() => {
  window.localStorage.clear()
  db.configured = true
  db.authEnabled = true
  db.userPromise = null
  db.websiteScans = []
  db.websiteFindings = []
  db.websiteDomains = []
  db.scanInsertError = null
  db.serverResponse = null
  installDns()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Website Security navigation', () => {
  it('appears in the sidebar in the specified order and opens the module', async () => {
    renderAt('/')
    const nav = document.querySelector('nav')!
    const names = within(nav)
      .getAllByRole('link')
      .map((l) => l.textContent)
    // Order mandated by the Security Intelligence Upgrade (Phase 6):
    // Dashboard, Secret Scanner, Website Security, Findings Center,
    // Security Reports, Scan History, Help, Settings.
    expect(names).toEqual([
      'Dashboard',
      'Secret Scanner',
      'Website Security',
      'Scheduled Scans',
      'Findings Center',
      'Security Reports',
      'Scan History',
      'Guardian AI',
      'Scam Checker',
      'Digital Footprint',
      'Family Safety',
      'AI Assistant',
      'Help',
      'Settings',
    ])

    fireEvent.click(within(nav).getByRole('link', { name: 'Website Security' }))
    expect(screen.getByRole('heading', { name: 'Website Security' })).toBeTruthy()
    // Module opens on the Dashboard tab…
    expect(await screen.findByText('Verified sites')).toBeTruthy()
    // …and the scan form is one tab away.
    gotoScanTab()
    expect(screen.getByRole('heading', { name: 'Scan a website' })).toBeTruthy()
  })

  it('is reachable from the mobile drawer', () => {
    renderAt('/')
    fireEvent.click(screen.getByLabelText('Open navigation'))
    const links = screen.getAllByRole('link', { name: 'Website Security' })
    expect(links.length).toBe(2)
    fireEvent.click(links[1])
    expect(screen.getByRole('heading', { name: 'Website Security' })).toBeTruthy()
    expect(document.querySelector('.z-40')).toBeNull() // drawer closed
  })
})

describe('Website scan workflow', () => {
  it('validates the URL before anything else', () => {
    renderAt('/website')
    gotoScanTab()
    fireEvent.change(screen.getByPlaceholderText('https://example.com'), {
      target: { value: 'not a url??' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Start scan/ }))
    expect(screen.getByText(/valid URL/)).toBeTruthy()
    expect(screen.queryByText(/Verify you own/)).toBeNull()
    expect(db.websiteScans).toHaveLength(0)
  })

  it('gates scanning behind DNS ownership verification', async () => {
    installDns({ ownershipRecord: '"leaklens-verify=WRONG"' })
    renderAt('/website')
    gotoScanTab()
    fireEvent.change(screen.getByPlaceholderText('https://example.com'), {
      target: { value: 'example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Start scan/ }))

    const gate = await screen.findByText('Verify you own example.com')
    expect(gate).toBeTruthy()
    expect(screen.getByText('_leaklens.example.com')).toBeTruthy()
    expect(screen.getByText(/leaklens-verify=/)).toBeTruthy()

    // Mismatched record → honest error, still gated, nothing scanned.
    fireEvent.click(screen.getByRole('button', { name: /Verify ownership/ }))
    expect(await screen.findByText(/not found yet/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Verify ownership/ })).toBeTruthy()
    expect(db.websiteScans).toHaveLength(0)
  })

  it('verifies ownership, runs the scan, renders the report, and saves it', async () => {
    await scanExampleDotCom()

    // Report renders with real check output.
    expect(await screen.findByText('Security report')).toBeTruthy()
    expect(screen.getByText('7 checks')).toBeTruthy()
    expect(screen.getByText('HTTPS encryption')).toBeTruthy()
    expect(screen.getByText('DNSSEC validation')).toBeTruthy()
    expect(screen.getByText('CAA certificate authorization')).toBeTruthy()
    expect(screen.getByText('SPF sender policy')).toBeTruthy()
    expect(screen.getByText('DMARC anti-spoofing policy')).toBeTruthy()
    // All checks pass in this fixture → no remediation lines rendered.
    expect(screen.queryByText(/Fix: /)).toBeNull()

    // Saved to the module's own tables with the correct parent id.
    expect(await screen.findByText('Website scan saved to history')).toBeTruthy()
    expect(db.websiteScans).toHaveLength(1)
    expect(db.websiteScans[0]).toMatchObject({
      user_id: 'anon-user-1',
      url: 'https://example.com/',
      domain: 'example.com',
      status: 'completed',
      checks_total: 7,
      passed: 6,
      warnings: 0,
      failed: 0,
    })
    expect(db.websiteFindings).toHaveLength(7)
    expect(db.websiteFindings[0]!.website_scan_id).toBe(db.websiteScans[0]!.id)

    // Domain is now verified for future scans.
    const verified = JSON.parse(window.localStorage.getItem(VERIFIED_SITES_KEY) ?? '{}')
    expect(verified['example.com']).toBeTruthy()
  })

  it('skips verification for an already-verified domain', async () => {
    window.localStorage.setItem(
      VERIFIED_SITES_KEY,
      JSON.stringify({ 'example.com': { nonce: 'known', at: '' } }),
    )
    renderAt('/website')
    gotoScanTab()
    fireEvent.change(screen.getByPlaceholderText('https://example.com'), {
      target: { value: 'https://example.com/pricing' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Start scan/ }))
    expect(await screen.findByText('Security report')).toBeTruthy()
    expect(screen.queryByText(/Verify you own/)).toBeNull()
  })

  it('scan history is separate and its report reopens from the row', async () => {
    await scanExampleDotCom()
    expect(await screen.findByText('Security report')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Scan History/ }))
    expect(await screen.findByText('example.com')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    expect(await screen.findByText('Security report')).toBeTruthy()
    expect(screen.getByText('Back to history')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Back to history/ }))
    expect(screen.queryByText('Security report')).toBeNull()
    expect(screen.getByText('example.com')).toBeTruthy() // list is back
  })

  it('surfaces the actual database error when saving fails', async () => {
    db.scanInsertError = 'permission denied for table scans'
    await scanExampleDotCom()
    expect(await screen.findByText('Security report')).toBeTruthy()
    expect(
      await screen.findByText(
        /saving it to history failed: permission denied for table scans/,
      ),
    ).toBeTruthy()
    expect(db.websiteScans).toHaveLength(0) // honest: not saved
  })

  it('demo mode scans honestly without saving', async () => {
    db.configured = false
    await scanExampleDotCom()
    expect(await screen.findByText('Security report')).toBeTruthy()
    expect(await screen.findByText('Demo mode — website scan not saved to history')).toBeTruthy()
    expect(db.websiteScans).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: /Scan History/ }))
    expect(await screen.findByText('No website scans yet')).toBeTruthy()
    expect(screen.getByText(/connect Supabase to save website scans/)).toBeTruthy()
  })

  it('runs the server-side scanner first and persists its full report', async () => {
    const sf = (
      id: string,
      category: string,
      status: string,
      opts: Record<string, unknown> = {},
    ) => ({
      id,
      category,
      title: id,
      status,
      severity: opts.severity ?? null,
      kind: opts.kind ?? 'informational',
      evidence: `evidence for ${id}`,
      why: `why for ${id}`,
      remediation: opts.remediation ?? null,
      docUrl: null,
      affected: 'https://example.com/',
    })
    db.serverResponse = {
      data: {
        ok: true,
        report: {
          url: 'https://example.com/',
          domain: 'example.com',
          scannedAt: new Date().toISOString(),
          durationMs: 1234,
          findings: [
            sf('https-enforcement', 'ssl', 'pass'),
            sf('tls-certificate', 'ssl', 'not_tested'),
            sf('csp', 'headers', 'warn', { severity: 'medium', kind: 'confirmed' }),
            sf('hsts', 'headers', 'fail', { severity: 'medium', kind: 'confirmed' }),
            sf('dnssec', 'dns', 'pass'),
            sf('caa', 'dns', 'pass'),
            sf('cookies', 'cookies', 'pass'),
            sf('cors', 'webapp', 'info'),
          ],
          notTested: ['TLS certificate details are not measurable in this runtime'],
          tls: null,
        },
      },
      error: null,
    }

    await scanExampleDotCom()
    expect(await screen.findByText('Security report')).toBeTruthy()

    // Server report renders with posture, methodology, and mode badge…
    expect(screen.getByText('Server-side scan')).toBeTruthy()
    expect(screen.getByText('Posture score')).toBeTruthy()
    // ssl 100×25 + headers 25×25 + dns 100×15 + cookies 100×10 = 5625 / 75 = 75
    // (exposure had no checks, webapp only info → both weights removed).
    expect(screen.getByText('75')).toBeTruthy()
    expect(screen.getByText('8 checks')).toBeTruthy()
    expect(screen.getByText('How the score is calculated')).toBeTruthy()
    // Category label appears in both the score bars and the findings group.
    expect(screen.getAllByText('Security headers').length).toBeGreaterThanOrEqual(2)
    // No fallback banner — the server scan succeeded.
    expect(screen.queryByText(/Server-side scan unavailable/)).toBeNull()

    // Persisted as a server scan with the computed score and full findings.
    expect(await screen.findByText('Website scan saved to history')).toBeTruthy()
    expect(db.websiteScans[0]).toMatchObject({
      mode: 'server',
      score: 75,
      checks_total: 8,
      passed: 4,
      warnings: 1,
      failed: 1,
    })
    expect(db.websiteFindings).toHaveLength(8)
    expect(db.websiteFindings[0]).toMatchObject({
      website_scan_id: db.websiteScans[0]!.id,
      category: 'ssl',
      kind: 'informational',
      evidence: 'evidence for https-enforcement',
    })
    expect(db.websiteDomains).toHaveLength(1)
  })

  it('dashboard loads real aggregates from the saved scan', async () => {
    await scanExampleDotCom()
    expect(await screen.findByText('Website scan saved to history')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Dashboard/ }))
    expect(await screen.findByText('Verified sites')).toBeTruthy()
    expect(screen.getByText('Total scans')).toBeTruthy()
    expect(screen.getByText('Open findings')).toBeTruthy()
    // Browser-mode scans carry no posture score → honest empty trend and
    // no fabricated comparison.
    expect(screen.getByText(/No scored scans yet/)).toBeTruthy()
    expect(screen.getByText(/Scan the same site twice/)).toBeTruthy()
    // The saved scan is listed in Recent scans, and the domain was recorded.
    expect(await screen.findByText('example.com')).toBeTruthy()
    expect(screen.getByText('Previously identified issues')).toBeTruthy()
    expect(db.websiteDomains).toHaveLength(1)
  })

  it('produces no console errors across the full module flow', async () => {
    const errors: unknown[][] = []
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
      errors.push(a)
    })
    await scanExampleDotCom()
    expect(await screen.findByText('Security report')).toBeTruthy()
    await screen.findByText('Website scan saved to history')
    fireEvent.click(screen.getByRole('button', { name: /Scan History/ }))
    await screen.findByText('example.com')
    expect(errors).toEqual([])
  })
})
