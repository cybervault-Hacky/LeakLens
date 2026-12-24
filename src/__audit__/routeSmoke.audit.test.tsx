// @vitest-environment jsdom
/**
 * routeSmoke — every application route renders real content in demo mode.
 *
 * Demo mode (no Supabase env) keeps protected routes browsable, so this
 * suite exercises the exact production route table from src/App.tsx:
 * public auth routes, all protected pages, and the catch-all fallback.
 * For each route it asserts:
 *  1. the page renders without throwing and is not blank;
 *  2. an expected heading / primary marker is present;
 *  3. no console.error is emitted while rendering.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
}

let consoleErrors: unknown[] = []
let errorSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  consoleErrors = []
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  // Benign network stub — pages must not depend on live services to render.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })),
  )
})

afterEach(() => {
  errorSpy.mockRestore()
  vi.unstubAllGlobals()
  cleanup()
})

function expectNoConsoleErrors() {
  expect(
    consoleErrors,
    `console.error during render: ${JSON.stringify(consoleErrors)}`,
  ).toHaveLength(0)
}

function trackConsoleErrors() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const original = errorSpy as any
  original.mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args)
  })
}

const PROTECTED_ROUTES: Array<{ path: string; marker: string; tag?: string }> = [
  // Overview's heading is a time-based greeting; its description is stable.
  { path: '/', marker: 'Your security posture', tag: 'P' },
  { path: '/scan/new', marker: 'New Scan' },
  { path: '/website', marker: 'Website Security' },
  { path: '/scheduled-scans', marker: 'Scheduled Scans' },
  { path: '/findings', marker: 'Findings Center' },
  { path: '/reports', marker: 'Security Reports' },
  { path: '/history', marker: 'Scan History' },
  { path: '/guardian', marker: 'Guardian AI' },
  { path: '/scam-checker', marker: 'Scam & Phishing Checker' },
  { path: '/digital-footprint', marker: 'Digital Footprint Checker' },
  { path: '/family-safety', marker: 'Family Safety' },
  { path: '/assistant', marker: 'LeakLens Assistant' },
  { path: '/help', marker: 'Help & Tutorial' },
  { path: '/settings', marker: 'Settings' },
]

describe('protected routes render real content (demo mode)', () => {
  for (const { path, marker, tag = 'H1' } of PROTECTED_ROUTES) {
    it(`${path} renders “${marker}” with no console errors`, async () => {
      trackConsoleErrors()
      const { container } = renderApp(path)
      const found = await screen.findByText((content, element) =>
        content.includes(marker) && element?.tagName === tag,
      )
      expect(found).toBeTruthy()
      // Not a blank page: main must contain meaningful text.
      const main = container.querySelector('main')
      expect(main).toBeTruthy()
      expect(main!.textContent!.trim().length).toBeGreaterThan(20)
      // App shell chrome is present.
      expect(container.querySelector('aside')).toBeTruthy()
      expectNoConsoleErrors()
    })
  }

  it('unknown routes fall back to the Overview instead of a blank page', async () => {
    trackConsoleErrors()
    renderApp('/this-route-does-not-exist')
    await screen.findByText(/Your security posture/)
    expectNoConsoleErrors()
  })
})

describe('public auth routes render forms', () => {
  it('/login renders an email/password form', async () => {
    trackConsoleErrors()
    renderApp('/login')
    expect(await screen.findByLabelText(/email/i)).toBeTruthy()
    expect(screen.getByLabelText('Password')).toBeTruthy()
    expect(screen.getByRole('button', { name: /sign in|log in/i })).toBeTruthy()
    expectNoConsoleErrors()
  })

  it('/signup renders a signup form', async () => {
    trackConsoleErrors()
    renderApp('/signup')
    expect(await screen.findByLabelText(/email/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: /sign up|create account/i })).toBeTruthy()
    expectNoConsoleErrors()
  })

  it('/forgot-password renders a recovery form', async () => {
    trackConsoleErrors()
    renderApp('/forgot-password')
    expect(await screen.findByLabelText(/email/i)).toBeTruthy()
    expectNoConsoleErrors()
  })

  it('/reset-password renders without crashing', async () => {
    trackConsoleErrors()
    const { container } = renderApp('/reset-password')
    expect(container.textContent!.trim().length).toBeGreaterThan(0)
    expectNoConsoleErrors()
  })

  it('/auth/callback renders a status message without crashing', async () => {
    trackConsoleErrors()
    const { container } = renderApp('/auth/callback')
    await vi.waitFor(() => {
      expect(container.textContent!.trim().length).toBeGreaterThan(0)
    })
    expectNoConsoleErrors()
  })
})

describe('mobile drawer', () => {
  it('opens the navigation drawer from the mobile top bar', async () => {
    renderApp('/')
    await screen.findByText(/Your security posture/)
    // jsdom does not apply Tailwind media queries, so the desktop aside
    // stays in the DOM; the drawer adds a second Primary nav when open.
    expect(screen.getAllByRole('navigation', { name: 'Primary' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }))
    expect(screen.getAllByRole('navigation', { name: 'Primary' })).toHaveLength(2)
  })
})

describe('theme switching', () => {
  it('cycles light → dark → system from the sidebar control', async () => {
    localStorage.setItem('leaklens.theme.v1', 'light')
    renderApp('/')
    await screen.findByText(/Your security posture/)
    const toggle = screen.getByRole('button', { name: /theme/i })
    fireEvent.click(toggle) // light → dark
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    fireEvent.click(toggle) // dark → system (jsdom matchMedia: not dark)
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })
})

describe('sidebar navigation', () => {
  it('exposes all 14 nav destinations', async () => {
    renderApp('/')
    await screen.findByText(/Your security posture/)
    const labels = [
      'Dashboard', 'Secret Scanner', 'Website Security', 'Scheduled Scans',
      'Findings Center', 'Security Reports', 'Scan History', 'Guardian AI',
      'Scam Checker', 'Digital Footprint', 'Family Safety', 'AI Assistant',
      'Help', 'Settings',
    ]
    for (const label of labels) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0)
    }
  })

  it('clicking a sidebar link navigates to the target page', async () => {
    renderApp('/')
    await screen.findByText(/Your security posture/)
    fireEvent.click(screen.getAllByRole('link', { name: /Findings Center/i })[0])
    expect(await screen.findByRole('heading', { name: 'Findings Center' })).toBeTruthy()
    fireEvent.click(screen.getAllByRole('link', { name: /Settings/i })[0])
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy()
  })
})
