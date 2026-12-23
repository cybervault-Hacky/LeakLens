// @vitest-environment jsdom
/**
 * Audit test suite — exercises real user flows against the actual components
 * (router, pages, scanner) in jsdom. Written for the functionality/readiness
 * audit; no production code is modified by these tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import App from '../App'
import { SLACK_BOT_TOKEN, STRIPE_LIVE_KEY } from '../lib/syntheticSecrets'

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
}

let consoleErrors: unknown[][]

// Top-level mock for useScans so the empty-state branch is reachable.
// `override.value === undefined` → real sample data; set to [] for empty state.
const scanOverride = vi.hoisted(() => ({
  value: undefined as unknown[] | undefined,
}))

vi.mock('../lib/useScans', async () => {
  const { SAMPLE_SCANS } = await import('../lib/data')
  return {
    useScans: () => ({
      scans: scanOverride.value ?? SAMPLE_SCANS,
      isSample: scanOverride.value === undefined,
      loading: false,
    }),
  }
})

beforeEach(() => {
  consoleErrors = []
  // Settings persists to localStorage — start every test from defaults.
  window.localStorage.clear()
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args)
  })
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args)
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  scanOverride.value = undefined
})

/**
 * NOTE (audit finding): the "Source code" label in NewScan and all labels
 * rendered by TextField are NOT programmatically associated with their inputs
 * (no htmlFor/id), so getByLabelText fails. Tests query the control directly
 * instead; the a11y gap is reported separately.
 */
function getSourceTextarea(): HTMLTextAreaElement {
  const el = document.querySelector('textarea')
  if (!el) throw new Error('textarea not found')
  return el as HTMLTextAreaElement
}

/**
 * Rendered text EXCLUDING form controls (the user's own pasted input lives in
 * the textarea and is expected to contain the raw code — findings must not).
 */
function renderedTextWithoutInputs(): string {
  const clone = document.body.cloneNode(true) as HTMLElement
  clone.querySelectorAll('textarea, input').forEach((el) => el.remove())
  return clone.textContent ?? ''
}

/** Text of the summary tile with the given label (label + value <p> pair). */
function tileValue(label: string): string {
  const candidates = screen.getAllByText(label).filter(
    (el) =>
      el.tagName === 'P' &&
      el.parentElement?.tagName === 'DIV' &&
      el.parentElement.querySelectorAll(':scope > p').length === 2,
  )
  expect(candidates.length, `tile "${label}" not unique`).toBe(1)
  return candidates[0].parentElement!.textContent ?? ''
}

const FAILING_SAMPLE = [
  'const a = 1',
  'const b = 2',
  'aws_key = "AKIAIOSFODNN7EXAMPLE"',
  'password = "hunter2supersecret"',
  'const safe = process.env.API_KEY',
  'const token = "YOUR_API_KEY"',
].join('\n')

// ---------------------------------------------------------------------------
// 1. Dashboard (Overview)
// ---------------------------------------------------------------------------

describe('Dashboard', () => {
  // The Dashboard was upgraded into a Security Overview (real Supabase
  // aggregates; no sample numbers). In this suite Supabase is not
  // configured, so the page must show the honest demo state — accuracy of
  // the real aggregates is covered by overviewFlow.audit.test.tsx against
  // in-memory tables.
  it('renders quick actions and the New Scan CTA', () => {
    renderAt('/')
    expect(screen.getByRole('link', { name: /Start Secret Scan/ })).toBeTruthy()
    expect(screen.getByRole('link', { name: /Open Website Security/ })).toBeTruthy()
    expect(screen.getByRole('link', { name: /View Findings Center/ })).toBeTruthy()
    expect(screen.getByRole('link', { name: /View Security Reports/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /New Scan/ })).toBeTruthy()
  })

  it('quick actions navigate to their real pages', async () => {
    renderAt('/')
    fireEvent.click(screen.getByRole('link', { name: /Start Secret Scan/ }))
    expect(screen.getByText('Paste Code')).toBeTruthy()

    renderAt('/findings')
    expect(screen.getByRole('heading', { name: 'Findings Center' })).toBeTruthy()
    expect(await screen.findByText('Findings Center unavailable in demo mode')).toBeTruthy()
  })

  it('Security Reports quick action opens the Reports page', async () => {
    renderAt('/')
    fireEvent.click(screen.getByRole('link', { name: /View Security Reports/ }))
    expect(screen.getByRole('heading', { name: 'Security Reports' })).toBeTruthy()
    expect(await screen.findByText('Reports unavailable in demo mode')).toBeTruthy()
  })

  it('labels demo mode honestly — no fabricated statistics', async () => {
    renderAt('/')
    // AppLayout demo banner + the overview's own honest empty state.
    expect(screen.getByText(/Demo mode/)).toBeTruthy()
    expect(await screen.findByText('Overview unavailable in demo mode')).toBeTruthy()
    // The real-data sections must not render invented zeros or sample rows.
    expect(screen.queryByText('Verified websites')).toBeNull()
    expect(screen.queryByText('Security posture score')).toBeNull()
    expect(screen.queryByText('api-gateway-service')).toBeNull()
  })

  it('New Scan button navigates to the New Scan page', () => {
    renderAt('/')
    fireEvent.click(screen.getByRole('button', { name: /New Scan/ }))
    expect(screen.getByText('Paste Code')).toBeTruthy()
    expect(document.querySelector('textarea')).toBeTruthy()
  })

  it('renders the demo empty state instead of sample numbers', async () => {
    scanOverride.value = []
    renderAt('/')
    expect(await screen.findByText('Overview unavailable in demo mode')).toBeTruthy()
    expect(screen.queryByText('Total Scans')).toBeNull()
  })

  it('produces no console errors/warnings on render', () => {
    renderAt('/')
    expect(consoleErrors).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// 2. New Scan — the core flow
// ---------------------------------------------------------------------------

describe('New Scan', () => {
  it('paste to scan to real findings with line numbers, masking, no raw secrets', async () => {
    renderAt('/scan/new')
    const textarea = getSourceTextarea()
    fireEvent.change(textarea, { target: { value: FAILING_SAMPLE } })

    const scanBtn = screen.getByRole('button', { name: /Scan for Secrets/ })
    expect((scanBtn as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(scanBtn)

    // Loading state is shown synchronously after click.
    expect(screen.getByRole('button', { name: /Scanning/ })).toBeTruthy()

    expect(await screen.findByText('Potential exposed secrets · Pasted snippet')).toBeTruthy()
    expect(screen.getByText('AWS Access Key ID')).toBeTruthy()
    expect(screen.getByText('Hardcoded Password')).toBeTruthy()
    expect(screen.getByText('L3')).toBeTruthy()
    expect(screen.getByText('L4')).toBeTruthy()

    // Raw secrets must never appear anywhere in the rendered output.
    expect(renderedTextWithoutInputs()).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(renderedTextWithoutInputs()).not.toContain('hunter2supersecret')

    // Summary tiles: 2 findings, both high.
    expect(screen.getByText('Total findings').parentElement!.textContent).toContain('2')
    expect(tileValue('High')).toContain('2')

    // Selecting a finding reveals explanation + remediation.
    fireEvent.click(screen.getByText('AWS Access Key ID'))
    expect(await screen.findByText('What we found')).toBeTruthy()
    expect(screen.getByText('Recommended fix')).toBeTruthy()
    expect(screen.getByText(/AWS access key ID/)).toBeTruthy()
    expect(screen.getByText(/Rotate the key immediately/)).toBeTruthy()

    expect(consoleErrors).toEqual([])
  })

  it('filters placeholders and env references (no findings for safe code)', async () => {
    renderAt('/scan/new')
    const textarea = getSourceTextarea()
    const safe = ['api_key = "YOUR_API_KEY"', 'token = process.env.API_KEY', 'const ok = 1'].join(
      '\n',
    )
    fireEvent.change(textarea, { target: { value: safe } })
    fireEvent.click(screen.getByRole('button', { name: /Scan for Secrets/ }))
    expect(await screen.findByText('No potential secrets detected')).toBeTruthy()
    expect(screen.getByText(/didn’t find patterns/)).toBeTruthy()
  })

  it('detects all supported pattern categories end-to-end', async () => {
    renderAt('/scan/new')
    const everything = [
      'const aws = "AKIAIOSFODNN7EXAMPLE"',
      'const gh = "ghp_1234567890abcdefghijklmnopqrstuvwxyz"',
      `const slack = "${SLACK_BOT_TOKEN}"`,
      `const stripe = "${STRIPE_LIVE_KEY}"`,
      'const google = "AIzaSyD-1234567890abcdefghijKLMNOPQRSTU"',
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEpAIBAAKCAQEAxExampleBody123',
      '-----END RSA PRIVATE KEY-----',
      'const db = "postgres://app:Passw0rd123@host/db"',
      'password = "hunter2supersecret"',
    ].join('\n')
    fireEvent.change(getSourceTextarea(), { target: { value: everything } })
    fireEvent.click(screen.getByRole('button', { name: /Scan for Secrets/ }))

    await screen.findByText('Potential exposed secrets · Pasted snippet', {}, { timeout: 3000 })

    for (const cat of [
      'AWS Access Key ID',
      'GitHub Token',
      'Slack Token',
      'Stripe Secret Key',
      'Google API Key',
      'Private Key Block',
      'Database Credentials',
      'Hardcoded Password',
    ]) {
      expect(screen.getByText(cat), `missing category: ${cat}`).toBeTruthy()
    }

    // 8 findings: 2 critical (Stripe live, PEM), 6 high.
    expect(screen.getByText('Total findings').parentElement!.textContent).toContain('8')
    expect(tileValue('Critical')).toContain('2')
    expect(tileValue('High')).toContain('6')

    // Line numbers: AWS on L1, PEM starts L6, password on L10.
    expect(screen.getByText('L1')).toBeTruthy()
    expect(screen.getByText('L6')).toBeTruthy()
    expect(screen.getByText('L10')).toBeTruthy()

    // No raw secret anywhere in output.
    for (const raw of [
      'AKIAIOSFODNN7EXAMPLE',
      'ghp_1234567890abcdefghijklmnopqrstuvwxyz',
      SLACK_BOT_TOKEN,
      '4eC39HqLyjWDarjtT1zdp7dc',
      'AIzaSyD-1234567890abcdefghijKLMNOPQRSTU',
      'MIIEpAIBAAKCAQEAxExampleBody123',
      'Passw0rd123',
      'hunter2supersecret',
    ]) {
      expect(renderedTextWithoutInputs(), `leaked: ${raw}`).not.toContain(raw)
    }
  })

  it('makes no network requests during a scan (privacy)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const xhrSpy = vi.spyOn(XMLHttpRequest.prototype, 'open')
    renderAt('/scan/new')
    fireEvent.change(getSourceTextarea(), { target: { value: FAILING_SAMPLE } })
    fireEvent.click(screen.getByRole('button', { name: /Scan for Secrets/ }))
    await screen.findByText('Potential exposed secrets · Pasted snippet')
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(xhrSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
    xhrSpy.mockRestore()
  })

  it('supports scanning multiple times and Reset', async () => {
    renderAt('/scan/new')
    const textarea = getSourceTextarea()

    // First scan.
    fireEvent.change(textarea, { target: { value: FAILING_SAMPLE } })
    fireEvent.click(screen.getByRole('button', { name: /Scan for Secrets/ }))
    await screen.findByText('Potential exposed secrets · Pasted snippet')

    // Reset clears input and results.
    fireEvent.click(screen.getByRole('button', { name: /Reset/ }))
    expect(textarea.value).toBe('')
    expect(screen.queryByText('Potential exposed secrets · Pasted snippet')).toBeNull()
    expect(
      (screen.getByRole('button', { name: /Scan for Secrets/ }) as HTMLButtonElement).disabled,
    ).toBe(true)

    // Second scan with different content works.
    fireEvent.change(textarea, {
      target: { value: 'const gh = "ghp_1234567890abcdefghijklmnopqrstuvwxyz"' },
    })
    fireEvent.click(screen.getByRole('button', { name: /Scan for Secrets/ }))
    await screen.findByText('Potential exposed secrets · Pasted snippet')
    expect(screen.getByText('GitHub Token')).toBeTruthy()
    expect(screen.queryByText('AWS Access Key ID')).toBeNull()
  })

  it('shows validation errors for unsupported, oversized, and binary files', () => {
    renderAt('/scan/new')
    fireEvent.click(screen.getByRole('button', { name: /Upload File/ }))
    const input = document.querySelector('input[type="file"]') as HTMLInputElement

    // Unsupported extension.
    fireEvent.change(input, {
      target: { files: [new File(['x'], 'photo.png', { type: 'image/png' })] },
    })
    expect(screen.getByText(/Unsupported file type/)).toBeTruthy()

    // Oversized file (> 1 MB).
    const big = new File([new ArrayBuffer(1024 * 1024 + 1)], 'big.js', {
      type: 'text/javascript',
    })
    fireEvent.change(input, { target: { files: [big] } })
    expect(screen.getByText(/larger than 1 MB/)).toBeTruthy()

    // Binary content disguised with a supported extension.
    fireEvent.change(input, {
      target: { files: [new File(['PK'], 'data.json', { type: 'application/zip' })] },
    })
    expect(screen.getByText(/binary file/)).toBeTruthy()
  })

  it('upload to file chip to scan works and findings show the file name', async () => {
    renderAt('/scan/new')
    fireEvent.click(screen.getByRole('button', { name: /Upload File/ }))
    const input = document.querySelector('input[type="file"]') as HTMLInputElement

    const code = ['// app config', 'password = "hunter2supersecret"'].join('\n')
    fireEvent.change(input, {
      target: { files: [new File([code], 'config.js', { type: 'text/javascript' })] },
    })

    // File chip appears with name.
    expect(screen.getByText('config.js')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Scan for Secrets/ }))
    expect(await screen.findByText('Potential exposed secrets · config.js')).toBeTruthy()
    expect(screen.getByText('Hardcoded Password')).toBeTruthy()
    expect(screen.getByText('L2')).toBeTruthy()
    expect(renderedTextWithoutInputs()).not.toContain('hunter2supersecret')

    // Remove file: chip disappears, scan disabled.
    fireEvent.click(screen.getByLabelText('Remove file'))
    expect(screen.queryByLabelText('Remove file')).toBeNull()
    expect(
      (screen.getByRole('button', { name: /Scan for Secrets/ }) as HTMLButtonElement).disabled,
    ).toBe(true)
    // AUDIT BUG (documented, not fixed): the findings list for the removed
    // file remains on screen until Reset or the next scan — only the chip is
    // cleared (the header re-labels to "Pasted snippet" in upload mode).
    expect(screen.getByText('Hardcoded Password')).toBeTruthy()
  })

  it('keeps the scan button disabled when empty (no crash on empty)', () => {
    renderAt('/scan/new')
    const btn = screen.getByRole('button', { name: /Scan for Secrets/ }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
  })

  it('editor Clear button empties the textarea', () => {
    renderAt('/scan/new')
    const textarea = getSourceTextarea()
    fireEvent.change(textarea, { target: { value: 'const x = 1' } })
    fireEvent.click(screen.getByRole('button', { name: /Clear/ }))
    expect(textarea.value).toBe('')
    expect(screen.queryByRole('button', { name: /Clear/ })).toBeNull()
  })

  it('mode tabs switch between Paste and Upload', () => {
    renderAt('/scan/new')
    expect(document.querySelector('textarea')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Upload File/ }))
    expect(document.querySelector('textarea')).toBeNull()
    expect(document.querySelector('input[type="file"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Paste Code/ }))
    expect(document.querySelector('textarea')).toBeTruthy()
  })
})

// ---------------------------------------------------------------------------
// 3. Scan History
// ---------------------------------------------------------------------------

describe('Scan History', () => {
  it('lists all sample scans', () => {
    renderAt('/history')
    for (const name of [
      'api-gateway-service',
      'frontend-config',
      'payments-module',
      'ci-deploy-scripts',
      'legacy-auth',
      'marketing-site',
      'data-pipeline',
      'mobile-sdk',
    ]) {
      expect(screen.getByText(name), `missing row: ${name}`).toBeTruthy()
    }
  })

  it('search filters by name and Clear filters restores rows', () => {
    renderAt('/history')
    fireEvent.change(screen.getByPlaceholderText('Search scans by name…'), {
      target: { value: 'payments' },
    })
    expect(screen.getByText('payments-module')).toBeTruthy()
    expect(screen.queryByText('api-gateway-service')).toBeNull()

    fireEvent.change(screen.getByPlaceholderText('Search scans by name…'), {
      target: { value: 'zzz-no-such-scan' },
    })
    expect(screen.getByText('No matching scans')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Clear filters/ }))
    expect(screen.getByText('api-gateway-service')).toBeTruthy()
  })

  it('status filter works', () => {
    renderAt('/history')
    const select = screen.getByDisplayValue('All statuses')
    fireEvent.change(select, { target: { value: 'failed' } })
    expect(screen.getByText('payments-module')).toBeTruthy()
    expect(screen.queryByText('api-gateway-service')).toBeNull()

    fireEvent.change(select, { target: { value: 'completed' } })
    expect(screen.queryByText('payments-module')).toBeNull()
    expect(screen.getByText('api-gateway-service')).toBeTruthy()
    expect(screen.getByText('mobile-sdk')).toBeTruthy()
  })

  it('produces no console errors/warnings on render', () => {
    renderAt('/history')
    expect(consoleErrors).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// 4. Settings
// ---------------------------------------------------------------------------

describe('Settings', () => {
  it('profile fields are editable and Save shows confirmation', async () => {
    renderAt('/settings')
    const nameInput = screen.getByDisplayValue('Jordan Doe') as HTMLInputElement
    expect(nameInput.value).toBe('Jordan Doe')
    fireEvent.change(nameInput, { target: { value: 'Alex Smith' } })
    expect(nameInput.value).toBe('Alex Smith')

    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }))
    expect(await screen.findByText('Profile saved')).toBeTruthy()
  })

  it('toggles actually flip state', () => {
    renderAt('/settings')
    const switches = screen.getAllByRole('switch')
    // 2 pre-existing Settings toggles + 9 notification preference toggles.
    expect(switches).toHaveLength(11)
    expect(switches[0].getAttribute('aria-checked')).toBe('true')
    fireEvent.click(switches[0])
    expect(switches[0].getAttribute('aria-checked')).toBe('false')
    expect(switches[1].getAttribute('aria-checked')).toBe('false')
    fireEvent.click(switches[1])
    expect(switches[1].getAttribute('aria-checked')).toBe('true')
    // Notification toggles are individually labelled and flip too.
    const high = screen.getByRole('switch', { name: 'High severity alerts' })
    expect(high.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(high)
    expect(high.getAttribute('aria-checked')).toBe('true')
  })

  it('workspace save and clear-cache buttons respond with toasts', async () => {
    renderAt('/settings')
    fireEvent.click(screen.getByRole('button', { name: /Save workspace/ }))
    expect(await screen.findByText('Workspace updated')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Clear local cache/ }))
    expect(await screen.findByText('Local cache cleared')).toBeTruthy()
  })

  it('toast dismiss button removes the toast', async () => {
    renderAt('/settings')
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }))
    await screen.findByText('Profile saved')
    const dismiss = screen.getByLabelText('Dismiss')
    fireEvent.click(dismiss)
    expect(screen.queryByText('Profile saved')).toBeNull()
  })

  it('produces no console errors/warnings on render', () => {
    renderAt('/settings')
    expect(consoleErrors).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// 5. Navigation
// ---------------------------------------------------------------------------

describe('Navigation', () => {
  it('every sidebar item navigates to its page', async () => {
    renderAt('/')
    fireEvent.click(screen.getByRole('link', { name: 'Secret Scanner' }))
    expect(screen.getByText('Paste Code')).toBeTruthy()

    fireEvent.click(screen.getByRole('link', { name: 'Scan History' }))
    expect(screen.getByPlaceholderText('Search scans by name…')).toBeTruthy()

    fireEvent.click(screen.getByRole('link', { name: 'Findings Center' }))
    expect(screen.getByRole('heading', { name: 'Findings Center' })).toBeTruthy()

    fireEvent.click(screen.getByRole('link', { name: 'Security Reports' }))
    expect(screen.getByRole('heading', { name: 'Security Reports' })).toBeTruthy()

    fireEvent.click(screen.getByRole('link', { name: 'Settings' }))
    expect(screen.getByRole('heading', { name: 'Profile' })).toBeTruthy()

    fireEvent.click(screen.getByRole('link', { name: 'Dashboard' }))
    expect(await screen.findByText('Overview unavailable in demo mode')).toBeTruthy()
  })

  it('unknown routes fall back to Overview', async () => {
    renderAt('/definitely/not/a/route')
    expect(await screen.findByText('Overview unavailable in demo mode')).toBeTruthy()
  })

  it('mobile drawer opens, navigates, and closes on selection', () => {
    renderAt('/')
    fireEvent.click(screen.getByLabelText('Open navigation'))
    // Drawer contains a second set of nav links.
    const links = screen.getAllByRole('link', { name: 'Scan History' })
    expect(links.length).toBe(2)
    fireEvent.click(links[1])
    expect(screen.getByPlaceholderText('Search scans by name…')).toBeTruthy()
    // Drawer should be closed again (overlay removed).
    expect(document.querySelector('.z-40')).toBeNull()
  })

  it('produces no console errors/warnings during navigation', () => {
    renderAt('/')
    fireEvent.click(screen.getByRole('link', { name: 'Scan History' }))
    fireEvent.click(screen.getByRole('link', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('link', { name: 'Dashboard' }))
    expect(consoleErrors).toEqual([])
  })
})
