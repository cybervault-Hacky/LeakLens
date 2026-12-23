// @vitest-environment jsdom
/**
 * Complete-flow integration tests: scan → detection → anonymous
 * authentication → database save → history display.
 *
 * The real NewScan page, real scanner, real persistence module, real
 * useScans hook, and real toast/router components are exercised together.
 * Only the network boundary (src/lib/supabase.ts) is replaced with an
 * in-memory fake so auth and database behavior can be controlled per test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import App from '../App'

const db = vi.hoisted(() => ({
  configured: true,
  authEnabled: true,
  sessions: 0,
  userPromise: null as Promise<string | null> | null,
  scanRows: [] as Array<Record<string, unknown>>,
  findingRows: [] as Array<Record<string, unknown>>,
  scanInsertError: null as string | null,
}))

vi.mock('../lib/supabase', () => {
  const client = {
    from(table: string) {
      if (table === 'scans') {
        return {
          insert(row: Record<string, unknown>) {
            return {
              select: () => ({
                single: async () => {
                  if (db.scanInsertError) {
                    return { data: null, error: { message: db.scanInsertError, code: '42501' } }
                  }
                  const id = `scan-${db.scanRows.length + 1}`
                  db.scanRows.push({ id, created_at: new Date().toISOString(), ...row })
                  return { data: { id }, error: null }
                },
              }),
            }
          },
          select: () => ({
            order: async () => ({ data: [...db.scanRows].reverse(), error: null }),
          }),
        }
      }
      return {
        insert(rows: Array<Record<string, unknown>>) {
          db.findingRows.push(...rows)
          return Promise.resolve({ error: null })
        },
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
    // Memoized like the real implementation: one anonymous user per page life.
    ensureUserId(): Promise<string | null> {
      if (!db.userPromise) {
        db.sessions += 1
        db.userPromise = Promise.resolve(db.authEnabled ? 'anon-user-1' : null)
      }
      return db.userPromise
    },
  }
})

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  )
}

function pasteAndScan(code: string) {
  const textarea = document.querySelector('textarea') as HTMLTextAreaElement
  fireEvent.change(textarea, { target: { value: code } })
  fireEvent.click(screen.getByRole('button', { name: /Scan for Secrets/ }))
}

/** Rendered text excluding form controls (the user's own pasted input). */
function renderedTextWithoutInputs(): string {
  const clone = document.body.cloneNode(true) as HTMLElement
  clone.querySelectorAll('textarea, input').forEach((el) => el.remove())
  return clone.textContent ?? ''
}

// The AWS documentation example: access key ID + secret access key.
const AWS_DOCS_EXAMPLE = [
  '[default]',
  'aws_access_key_id = AKIAIOSFODNN7EXAMPLE',
  'aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
].join('\n')

beforeEach(() => {
  db.configured = true
  db.authEnabled = true
  db.sessions = 0
  db.userPromise = null
  db.scanRows = []
  db.findingRows = []
  db.scanInsertError = null
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('complete flow: scan → detection → auth → save → history', () => {
  it('persists a scan and displays it in Scan History', async () => {
    renderAt('/scan/new')
    pasteAndScan(AWS_DOCS_EXAMPLE)

    // 1) Pasted text reached the engine; both AWS forms detected, masked.
    expect(await screen.findByText('AWS Access Key ID')).toBeTruthy()
    expect(screen.getByText('AWS Secret Access Key')).toBeTruthy()
    expect(screen.getByText('L2')).toBeTruthy()
    expect(screen.getByText('L3')).toBeTruthy()
    expect(renderedTextWithoutInputs()).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(renderedTextWithoutInputs()).not.toContain('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY')

    // 2) Anonymous authentication established (memoized → exactly once).
    expect(db.sessions).toBe(1)

    // 3) Save feedback toast appears.
    expect(await screen.findByText('Scan saved to history')).toBeTruthy()

    // 4) Database received metadata + masked findings only.
    expect(db.scanRows).toHaveLength(1)
    expect(db.scanRows[0]).toMatchObject({
      user_id: 'anon-user-1',
      name: 'Pasted snippet',
      status: 'completed',
      files_scanned: 1,
      findings_count: 2,
      severity: 'high',
    })
    expect(db.findingRows).toHaveLength(2)
    const serialized = JSON.stringify(db.scanRows) + JSON.stringify(db.findingRows)
    expect(serialized).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(serialized).not.toContain('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY')

    // 5) History page shows the saved scan.
    fireEvent.click(screen.getByRole('link', { name: 'Scan History' }))
    expect(await screen.findByText('Pasted snippet')).toBeTruthy()
    expect(within(screen.getByRole('table')).getByText('Completed')).toBeTruthy()
    expect(screen.queryByText('Sample data')).toBeNull()
  })

  it('detection still works when there is no session, with a clear sign-in toast and empty history', async () => {
    db.authEnabled = false
    renderAt('/scan/new')
    pasteAndScan(AWS_DOCS_EXAMPLE)

    // Detection is independent of auth.
    expect(await screen.findByText('AWS Access Key ID')).toBeTruthy()
    expect(screen.getByText('AWS Secret Access Key')).toBeTruthy()

    // Clear, actionable error toast — no silent failure.
    expect(await screen.findByText(/Sign in to save this to your history/)).toBeTruthy()
    expect(db.scanRows).toHaveLength(0)

    // History is honestly empty (no sample data when configured).
    fireEvent.click(screen.getByRole('link', { name: 'Scan History' }))
    expect(await screen.findByText('No scan history yet')).toBeTruthy()
    expect(screen.queryByText('Pasted snippet')).toBeNull()
    expect(screen.queryByText('Sample data')).toBeNull()
  })

  it('demo mode (no Supabase config): scan works, honest toast, sample history intact', async () => {
    db.configured = false
    renderAt('/scan/new')
    pasteAndScan(AWS_DOCS_EXAMPLE)

    expect(await screen.findByText('AWS Access Key ID')).toBeTruthy()
    expect(await screen.findByText('Demo mode — scan not saved to history')).toBeTruthy()
    expect(db.scanRows).toHaveLength(0)
    expect(db.sessions).toBe(0)

    fireEvent.click(screen.getByRole('link', { name: 'Scan History' }))
    expect(await screen.findByText('api-gateway-service')).toBeTruthy()
    expect(screen.getByText('Sample data')).toBeTruthy()
  })

  it('save failure shows the ACTUAL database error in the toast (no generic message)', async () => {
    db.scanInsertError = 'permission denied for table scans'
    const logged: unknown[][] = []
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => logged.push(a))

    renderAt('/scan/new')
    pasteAndScan(AWS_DOCS_EXAMPLE)

    // Detection still runs locally — engine independent of the save.
    expect(await screen.findByText('AWS Access Key ID')).toBeTruthy()

    // The toast carries the real Supabase/PostgREST error, not "failed".
    expect(
      await screen.findByText(/saving it to history failed: permission denied for table scans/),
    ).toBeTruthy()

    // The same error is logged to the console (message only, no payloads).
    expect(JSON.stringify(logged)).toContain('permission denied for table scans')

    // Nothing was saved → history stays honestly empty.
    expect(db.scanRows).toHaveLength(0)
    fireEvent.click(screen.getByRole('link', { name: 'Scan History' }))
    expect(await screen.findByText('No scan history yet')).toBeTruthy()
    expect(screen.queryByText('Sample data')).toBeNull()
  })

  it('produces no console errors across the full flow', async () => {
    const errors: unknown[][] = []
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => errors.push(a))
    vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => errors.push(a))

    renderAt('/scan/new')
    pasteAndScan(AWS_DOCS_EXAMPLE)
    await screen.findByText('Scan saved to history')
    fireEvent.click(screen.getByRole('link', { name: 'Scan History' }))
    await screen.findByText('Pasted snippet')

    expect(errors).toEqual([])
  })
})
