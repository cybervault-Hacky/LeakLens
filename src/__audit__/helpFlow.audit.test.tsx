// @vitest-environment jsdom
/**
 * Help & Tutorial flow tests: navigation access (desktop + mobile drawer),
 * the eight-step interactive tutorial, localStorage persistence, skip/restart,
 * real-route actions, and the quick-help FAQ.
 *
 * Only the router is replaced (MemoryRouter) — the real App, sidebar, Help
 * page, tutorial card, and FAQ components are exercised together.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import App from '../App'
import { TOTAL_STEPS, TUTORIAL_STORAGE_KEY } from '../lib/tutorial'

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
}

function storedState(): Record<string, unknown> | null {
  const raw = window.localStorage.getItem(TUTORIAL_STORAGE_KEY)
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Help access', () => {
  it('sidebar shows a Help item with a question-mark icon and opens the page', () => {
    renderAt('/')
    const link = screen.getByRole('link', { name: 'Help' })
    expect(link).toBeTruthy()
    // Question-mark icon (lucide CircleHelp renders <svg> inside the link).
    expect(link.querySelector('svg')).toBeTruthy()

    fireEvent.click(link)
    expect(screen.getByRole('heading', { name: 'Help & Tutorial' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Getting started tutorial' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Quick help' })).toBeTruthy()
  })

  it('Help is reachable from the mobile drawer and closes it on selection', () => {
    renderAt('/')
    fireEvent.click(screen.getByLabelText('Open navigation'))
    const links = screen.getAllByRole('link', { name: 'Help' })
    expect(links.length).toBe(2) // sidebar + drawer
    fireEvent.click(links[1])
    expect(screen.getByRole('heading', { name: 'Help & Tutorial' })).toBeTruthy()
    expect(document.querySelector('.z-40')).toBeNull() // drawer closed
  })
})

describe('Getting started tutorial', () => {
  it('walks all eight steps with a visible progress indicator and completes', () => {
    renderAt('/help')

    // Step 1 + progress state.
    expect(screen.getByRole('heading', { name: 'Introduction' })).toBeTruthy()
    expect(screen.getByText(`Step 1 of ${TOTAL_STEPS}`)).toBeTruthy()
    const bar = screen.getByRole('progressbar')
    expect(bar.getAttribute('aria-valuenow')).toBe('1')
    expect(bar.children.length).toBe(TOTAL_STEPS)
    expect((screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(
      true,
    )

    const remaining = [
      'Start a Scan',
      'Run the Scanner',
      'Understand Results',
      'Scan History',
      'Website Security',
      'Reports & Export',
      'Security Best Practices',
    ]
    remaining.forEach((title, i) => {
      fireEvent.click(screen.getByRole('button', { name: 'Next' }))
      expect(screen.getByText(`Step ${i + 2} of ${TOTAL_STEPS}`)).toBeTruthy()
      expect(screen.getByRole('heading', { name: title })).toBeTruthy()
      expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe(String(i + 2))
    })

    // Previous is enabled; last step offers Mark as Complete instead of Next.
    expect(
      (screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled,
    ).toBe(false)
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Mark as Complete' }))
    expect(screen.getByRole('heading', { name: 'You’re all set!' })).toBeTruthy()
    expect(screen.getByText('Tutorial completed')).toBeTruthy() // success toast
    expect(storedState()).toMatchObject({ step: TOTAL_STEPS, completed: true, skipped: false })
  })

  it('Previous navigates back a step', () => {
    renderAt('/help')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText(`Step 2 of ${TOTAL_STEPS}`)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    expect(screen.getByText(`Step 1 of ${TOTAL_STEPS}`)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Introduction' })).toBeTruthy()
  })

  it('step 2 action opens the real New Scan page', () => {
    renderAt('/help')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open New Scan' }))
    expect(screen.getByRole('heading', { name: 'New Scan' })).toBeTruthy()
    expect(screen.getByText('Paste Code')).toBeTruthy()
  })

  it('step 5 action opens the real Scan History page', () => {
    renderAt('/help')
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText(`Step 5 of ${TOTAL_STEPS}`)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open Scan History' }))
    expect(screen.getByPlaceholderText('Search scans by name…')).toBeTruthy()
  })

  it('resumes from the stored step after a reload', () => {
    window.localStorage.setItem(
      TUTORIAL_STORAGE_KEY,
      JSON.stringify({ step: 4, completed: false, skipped: false }),
    )
    renderAt('/help')
    expect(screen.getByText(`Step 4 of ${TOTAL_STEPS}`)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Understand Results' })).toBeTruthy()
  })

  it('completion persists across visits; Restart Tutorial returns to step 1', () => {
    window.localStorage.setItem(
      TUTORIAL_STORAGE_KEY,
      JSON.stringify({ step: TOTAL_STEPS, completed: true, skipped: false }),
    )
    renderAt('/help')
    expect(screen.getByRole('heading', { name: 'You’re all set!' })).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Restart Tutorial' }))
    expect(screen.getByText(`Step 1 of ${TOTAL_STEPS}`)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Introduction' })).toBeTruthy()
    expect(storedState()).toMatchObject({ step: 1, completed: false, skipped: false })
  })

  it('Skip Tutorial collapses the guide; Start tutorial reopens it', () => {
    renderAt('/help')
    fireEvent.click(screen.getByRole('button', { name: 'Skip Tutorial' }))
    expect(screen.getByText(/Skipped for now/)).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(storedState()).toMatchObject({ skipped: true })

    fireEvent.click(screen.getByRole('button', { name: 'Start tutorial' }))
    expect(screen.getByText(`Step 1 of ${TOTAL_STEPS}`)).toBeTruthy()
    expect(storedState()).toMatchObject({ step: 1, skipped: false })
  })

  it('controls stack on phones and align on desktop (responsive classes)', () => {
    renderAt('/help')
    const skip = screen.getByRole('button', { name: 'Skip Tutorial' })
    const footer = skip.parentElement as HTMLElement
    expect(footer.className).toContain('flex-col-reverse')
    expect(footer.className).toContain('sm:flex-row')

    const next = screen.getByRole('button', { name: 'Next' })
    const controls = next.parentElement as HTMLElement
    expect(controls.className).toContain('flex-col')
    expect(controls.className).toContain('sm:flex-row')
  })
})

describe('Quick help FAQ', () => {
  it('expands an answer, switches panels, and collapses again', () => {
    renderAt('/help')
    const first = screen.getByRole('button', { name: 'What is LeakLens?' })
    expect(first.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(first)
    expect(first.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/local-first secret scanner/)).toBeTruthy()

    // Opening another question closes the previous one.
    const last = screen.getByRole('button', { name: 'Are my scan results saved?' })
    fireEvent.click(last)
    expect(first.getAttribute('aria-expanded')).toBe('false')
    expect(last.getAttribute('aria-expanded')).toBe('true')
    const answer = screen.getByText(/Only when Supabase is connected/)
    expect(answer.closest('[hidden]')).toBeNull() // visible while open

    fireEvent.click(last)
    expect(last.getAttribute('aria-expanded')).toBe('false')
    expect(answer.closest('[hidden]')).not.toBeNull() // collapsed again
  })

  it('covers all eight quick-help questions', () => {
    renderAt('/help')
    const expected = [
      'What is LeakLens?',
      'What types of secrets can it detect?',
      'Why did my scan fail?',
      'Where can I find scan history?',
      'What should I do if a secret is detected?',
      'Are my scan results saved?',
      'How does Website Security verification work?',
      'How do I export a report?',
    ]
    for (const q of expected) {
      expect(screen.getByRole('button', { name: q })).toBeTruthy()
    }
  })
})

describe('Console hygiene', () => {
  it('produces no console errors across the full help flow', () => {
    const errors: unknown[][] = []
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
      errors.push(a)
    })

    renderAt('/help')
    for (let i = 0; i < TOTAL_STEPS - 1; i++) fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark as Complete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restart Tutorial' }))
    fireEvent.click(screen.getByRole('button', { name: 'Skip Tutorial' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start tutorial' }))
    fireEvent.click(screen.getByRole('button', { name: 'Why did my scan fail?' }))

    expect(errors).toEqual([])
  })
})
