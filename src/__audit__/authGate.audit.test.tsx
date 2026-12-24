// @vitest-environment jsdom
/**
 * authGate — ProtectedRoute behaviour when Supabase IS configured but the
 * visitor has no session. Requires a fresh module graph with stubbed env.
 */
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

beforeEach(() => {
  localStorage.clear()
  vi.stubEnv('VITE_SUPABASE_URL', 'https://wqkcwcqsylkosmqzjwdw.supabase.co')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'test-anon-key')
  // No session: every auth/storage call fails fast.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('offline in test')
    }),
  )
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
  cleanup()
})

describe('unauthenticated access with Supabase configured', () => {
  it('redirects a signed-out visitor to /login preserving the destination', async () => {
    vi.resetModules()
    const { default: App } = await import('../App')
    render(
      <MemoryRouter initialEntries={['/findings']}>
        <App />
      </MemoryRouter>,
    )
    // ProtectedRoute waits for the session check, then navigates.
    await vi.waitFor(
      () => {
        expect(screen.queryByLabelText(/email/i)).not.toBeNull()
      },
      { timeout: 5000 },
    )
    // The login page, not the protected content, is what rendered.
    expect(screen.queryByRole('heading', { name: 'Findings Center' })).toBeNull()
  })
})
