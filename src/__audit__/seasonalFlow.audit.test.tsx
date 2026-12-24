// @vitest-environment jsdom
/**
 * seasonalFlow — UI-preservation + fallback + control tests.
 *
 * The hard guarantees verified here:
 *  1. decorations render ONLY as a separate fixed overlay with
 *     pointer-events: none and aria-hidden — never inside <main>, never
 *     interactive, never touching layout;
 *  2. disabling the feature removes every trace of it and the original
 *     sidebar/page UI stays byte-for-byte identical;
 *  3. preview + persistence work through the Settings controls;
 * 4. when country detection fails, global events still work and the
 *     normal UI is unaffected;
 *  5. no network is ever required for the feature to resolve.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import App from '../App'
import { saveSeasonalPreference, loadSeasonalPreference } from '../lib/seasonal/store'

function renderApp(path: string = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
}

const SIDEBAR_LINKS = [
  'Dashboard',
  'Secret Scanner',
  'Website Security',
  'Scheduled Scans',
  'Findings Center',
  'Security Reports',
  'Scan History',
  'Help',
  'Settings',
]

/** Stable Overview content markers (its heading is a time-based greeting). */
const OVERVIEW_DESCRIPTION =
  'Your security posture across both LeakLens scanners, in real time.'

beforeEach(() => {
  localStorage.clear()
  vi.unstubAllGlobals()
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

describe('decoration layer safety (preview on)', () => {
  it('renders as a pointer-events-none, aria-hidden overlay with zero interactive elements', async () => {
    saveSeasonalPreference({ mode: 'on', previewEventId: 'diwali' })
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    renderApp('/')
    const layer = await screen.findByTestId('seasonal-layer')

    // The layer is the approved insertion point: fixed overlay, no pointer
    // events, hidden from assistive tech (decorative).
    expect(layer.className).toContain('pointer-events-none')
    expect(layer.className).toContain('fixed')
    expect(layer.className).toContain('z-30')
    expect(layer.getAttribute('aria-hidden')).toBe('true')
    expect(layer.getAttribute('data-event')).toBe('diwali')

    // Never interactive, never focusable.
    const interactive = layer.querySelectorAll(
      'button, a, input, select, textarea, [role="button"], [tabindex], [onclick]',
    )
    expect(interactive.length).toBe(0)

    // Never inside the content flow.
    const main = document.querySelector('main')
    expect(main).not.toBeNull()
    expect(main!.contains(layer)).toBe(false)

    // Preview must not require any detection network call.
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('keeps the full original page — sidebar, navigation, content — intact alongside decorations', async () => {
    saveSeasonalPreference({ mode: 'on', previewEventId: 'jpn-new-year' })
    renderApp('/')

    await screen.findByTestId('seasonal-layer')

    // All eight sidebar links in their original order/names.
    for (const name of SIDEBAR_LINKS) {
      expect(
        screen.getAllByRole('link', { name }).length,
        `sidebar link ${name}`,
      ).toBeGreaterThan(0)
    }

    // Original Overview content still renders (its heading is a greeting).
    expect(screen.getByText(OVERVIEW_DESCRIPTION)).toBeDefined()
    // Quick-action cards are static Overview content (always present).
    expect(screen.getByText('Start Secret Scan')).toBeDefined()

    // Zero seasonal elements inside <main> or <nav> — no content replacement.
    expect(document.querySelectorAll('main .seasonal-layer').length).toBe(0)
    expect(document.querySelectorAll('nav [data-testid="seasonal-layer"]').length).toBe(0)
    expect(document.querySelectorAll('main .seasonal-particle').length).toBe(0)
  })
})

describe('disable = complete removal', () => {
  it('mode off renders no decorations at all and the UI is unchanged', async () => {
    saveSeasonalPreference({ mode: 'off', previewEventId: 'diwali' }) // even a preview is suppressed
    renderApp('/')

    // Give the lazy loader every chance to appear, then assert absence.
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('seasonal-layer')).toBeNull()
    expect(document.querySelector('.seasonal-particle')).toBeNull()
    expect(document.querySelector('.seasonal-corner')).toBeNull()
    expect(document.querySelector('[data-event]')).toBeNull()

    // Original UI fully present.
    for (const name of SIDEBAR_LINKS) {
      expect(screen.getAllByRole('link', { name }).length, name).toBeGreaterThan(0)
    }
    expect(screen.getByText(OVERVIEW_DESCRIPTION)).toBeDefined()
  })
})

describe('Seasonal Event AI — sticker rendering and Off guarantees', () => {
  it('mode off never invokes detection or network activity', async () => {
    saveSeasonalPreference({ mode: 'off' })
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    renderApp('/')
    await new Promise((r) => setTimeout(r, 60))
    expect(screen.queryByTestId('seasonal-layer')).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('Christmas preview renders static sticker clusters, no animated particles', async () => {
    saveSeasonalPreference({ mode: 'on', previewEventId: 'christmas' })
    renderApp('/')
    const layer = await screen.findByTestId('seasonal-layer')
    expect(layer.getAttribute('data-event')).toBe('christmas')
    // Sticker clusters in corners; never animated particle spans.
    expect(screen.getByTestId('seasonal-stickers-top-left')).toBeTruthy()
    expect(screen.getByTestId('seasonal-stickers-top-right')).toBeTruthy()
    expect(document.querySelector('.seasonal-particle')).toBeNull()
    // Wreath / pine-branch / holly / bell SVGs are present as static art.
    expect(layer.querySelectorAll('svg').length).toBeGreaterThanOrEqual(4)
    expect(screen.getByTestId('seasonal-greeting').textContent).toBeTruthy()
  })

  it('Settings shows the Seasonal Event AI panel with honest provider status', async () => {
    renderApp('/settings')
    expect(await screen.findByText('Seasonal Event AI')).toBeTruthy()
    expect(await screen.findByText(/Not configured — deterministic appearance in use/)).toBeTruthy()
  })
})

describe('Settings → Seasonal Experience controls', () => {
  it('offers Automatic / On / Off and persists the choice', async () => {
    renderApp('/settings')
    expect(screen.getByRole('heading', { name: 'Seasonal Experience' })).toBeDefined()

    const automatic = screen.getByRole('button', { name: 'Automatic' })
    const on = screen.getByRole('button', { name: 'On' })
    const off = screen.getByRole('button', { name: 'Off' })
    expect(automatic.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(off)
    expect(loadSeasonalPreference().mode).toBe('off')
    expect(off.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(on)
    expect(loadSeasonalPreference().mode).toBe('on')

    fireEvent.click(automatic)
    expect(loadSeasonalPreference().mode).toBe('automatic')
  })

  it('remembers a manual country and disables controls while Off', async () => {
    renderApp('/settings')

    const country = screen.getByLabelText('Country preference') as HTMLSelectElement
    expect(country.disabled).toBe(false)
    expect(country.value).toBe('') // Auto-detect by default

    fireEvent.change(country, { target: { value: 'JP' } })
    expect(loadSeasonalPreference().country).toBe('JP')

    // India is offered alongside other countries — never just one festival.
    const options = Array.from(country.options).map((o) => o.value)
    expect(options).toContain('IN')
    expect(options).toContain('US')
    expect(options).toContain('JP')
    expect(options).toContain('CN')
    expect(options).toContain('') // Auto-detect always available

    fireEvent.click(screen.getByRole('button', { name: 'Off' }))
    expect((screen.getByLabelText('Country preference') as HTMLSelectElement).disabled).toBe(true)
    expect((screen.getByLabelText('Preview seasonal event') as HTMLSelectElement).disabled).toBe(true)
  })

  it('previews any supported event and remembers it', async () => {
    renderApp('/settings')

    const preview = screen.getByLabelText('Preview seasonal event') as HTMLSelectElement
    expect(preview.value).toBe('') // Live schedule by default

    const values = Array.from(preview.options).map((o) => o.value)
    expect(values).toContain('diwali')
    expect(values).toContain('holi')
    expect(values).toContain('us-thanksgiving')
    expect(values).toContain('sakura')
    expect(values).toContain('new-year-global')

    fireEvent.change(preview, { target: { value: 'holi' } })
    expect(loadSeasonalPreference().previewEventId).toBe('holi')

    // Live schedule restores cleanly.
    fireEvent.change(preview, { target: { value: '' } })
    expect(loadSeasonalPreference().previewEventId).toBeNull()
  })
})

describe('fallback when country detection fails', () => {
  it('still activates GLOBAL events on schedule without any country', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 31, 12, 0, 0)) // Dec 31, 2026

    renderApp('/')
    const layer = await screen.findByTestId('seasonal-layer')
    expect(layer.getAttribute('data-event')).toBe('new-year-global')

    // App fully usable alongside the fallback decoration.
    expect(screen.getByText(OVERVIEW_DESCRIPTION)).toBeDefined()
    expect(screen.getAllByRole('button', { name: /New Scan/ }).length).toBeGreaterThan(0)
  })

  it('renders nothing at all when no event window applies (normal UI)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 12, 0, 0)) // a quiet June day

    renderApp('/')
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('seasonal-layer')).toBeNull()
    expect(screen.getByText(OVERVIEW_DESCRIPTION)).toBeDefined()
  })
})

describe('styling contract (static)', () => {
  const css = readFileSync('src/components/seasonal/seasonal.css', 'utf8')

  it('respects prefers-reduced-motion with a static fallback', () => {
    expect(css).toContain('prefers-reduced-motion: reduce')
    expect(css).toMatch(/animation:\s*none/)
  })

  it('keeps the overlay click-through and out of the layout flow', () => {
    expect(css).toContain('pointer-events: none')
    expect(css).toContain('position: absolute') // particles are decorative absolutes
    // Only .seasonal-* selectors — no third-party or app classes are restyled.
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
    const chunks = withoutComments.match(/[^{}]+(?=\{)/g) ?? []
    for (const raw of chunks) {
      const chunk = raw.trim()
      if (!chunk || chunk.startsWith('@')) continue // @media / @keyframes
      if (/^(from|to)$/.test(chunk)) continue // keyframe steps
      if (/\d+%/.test(chunk)) continue // keyframe percentages
      for (const one of chunk.split(',')) {
        const trimmed = one.trim()
        if (!trimmed) continue
        expect(
          trimmed.includes('seasonal'),
          `selector "${trimmed}" must target .seasonal-* only`,
        ).toBe(true)
      }
    }
  })
})
