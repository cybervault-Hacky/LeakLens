import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Finding } from '../services/secretScanner'
import { saveScan } from './persistence'

const mockState = vi.hoisted(() => ({
  configured: true,
  userId: 'user-123' as string | null,
  scanInserts: [] as Array<Record<string, unknown>>,
  findingInserts: [] as Array<Array<Record<string, unknown>>>,
  failScanInsert: false,
  throwOnFrom: false,
}))

vi.mock('./supabase', () => {
  const fakeClient = {
    from(table: string) {
      if (table === 'scans') {
        return {
          insert(row: Record<string, unknown>) {
            mockState.scanInserts.push(row)
            return {
              select: () => ({
                single: async () =>
                  mockState.failScanInsert
                    ? { data: null, error: { message: 'insert failed' } }
                    : { data: { id: 'scan-1' }, error: null },
              }),
            }
          },
        }
      }
      return {
        insert(rows: Array<Record<string, unknown>>) {
          mockState.findingInserts.push(rows)
          return Promise.resolve({ error: null })
        },
      }
    },
  }
  return {
    isSupabaseConfigured: mockState.configured,
    get supabase() {
      if (!mockState.configured) return null
      return {
        from(table: string) {
          if (mockState.throwOnFrom) throw new Error('unexpected client failure')
          return fakeClient.from(table)
        },
      }
    },
    ensureUserId: async () => mockState.userId,
  }
})

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'f-1',
    category: 'AWS Access Key ID',
    severity: 'high',
    confidence: 'high',
    fileName: 'config.js',
    lineNumber: 3,
    maskedValue: 'AKIA••••••••••••MPLE',
    explanation: 'An AWS access key ID was found.',
    remediation: 'Rotate the key immediately.',
    ...overrides,
  }
}

beforeEach(() => {
  mockState.configured = true
  mockState.userId = 'user-123'
  mockState.scanInserts.length = 0
  mockState.findingInserts.length = 0
  mockState.failScanInsert = false
  mockState.throwOnFrom = false
})

describe('saveScan', () => {
  it('skips silently in demo mode (no Supabase client)', async () => {
    mockState.configured = false
    const res = await saveScan({ name: 'x', filesScanned: 1, findings: [] })
    expect(res).toEqual({ ok: false, reason: 'demo' })
    expect(mockState.scanInserts).toHaveLength(0)
  })

  it('reports an auth failure when no session can be established', async () => {
    mockState.userId = null
    const res = await saveScan({ name: 'x', filesScanned: 1, findings: [] })
    expect(res).toEqual({ ok: false, reason: 'auth' })
    expect(mockState.scanInserts).toHaveLength(0)
  })

  it('stores only metadata + masked findings, with correct severity and counts', async () => {
    const findings = [
      finding({ id: 'f-1', severity: 'high', maskedValue: 'AKIA••••••••••••MPLE' }),
      finding({
        id: 'f-2',
        category: 'Stripe Secret Key',
        severity: 'critical',
        maskedValue: 'sk_live_••••••••8X92',
        lineNumber: 10,
      }),
      finding({
        id: 'f-3',
        category: 'Hardcoded Password',
        severity: 'medium',
        maskedValue: 'hu••••••••cret',
        fileName: null,
        lineNumber: 1,
      }),
    ]

    const res = await saveScan({ name: 'config.js', filesScanned: 1, findings })
    expect(res).toEqual({ ok: true })

    // Scan row: only safe metadata, tied to the authenticated user.
    expect(mockState.scanInserts).toHaveLength(1)
    const scanRow = mockState.scanInserts[0]!
    expect(scanRow).toEqual({
      user_id: 'user-123',
      name: 'config.js',
      status: 'completed',
      files_scanned: 1,
      findings_count: 3,
      severity: 'critical', // highest of high/medium/critical
    })

    // Findings rows: masked values only, exact line numbers.
    expect(mockState.findingInserts).toHaveLength(1)
    const rows = mockState.findingInserts[0]!
    expect(rows).toHaveLength(3)
    expect(rows[0]).toEqual({
      scan_id: 'scan-1',
      type: 'AWS Access Key ID',
      masked_value: 'AKIA••••••••••••MPLE',
      file_name: 'config.js',
      line_number: 3,
      severity: 'high',
    })
    expect(rows[2]!.file_name).toBeNull()
    // No payload may ever contain an unmasked-looking raw secret.
    const serialized = JSON.stringify(mockState.scanInserts) + JSON.stringify(rows)
    expect(serialized).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(serialized).not.toContain('hunter2supersecret')
  })

  it('records zero-finding scans with null severity and no findings rows', async () => {
    const res = await saveScan({ name: 'clean.js', filesScanned: 1, findings: [] })
    expect(res).toEqual({ ok: true })
    expect(mockState.scanInserts[0]).toMatchObject({
      findings_count: 0,
      severity: null,
    })
    expect(mockState.findingInserts).toHaveLength(0)
  })

  it('reports a save failure when the scan insert fails', async () => {
    mockState.failScanInsert = true
    const res = await saveScan({ name: 'x', filesScanned: 1, findings: [] })
    expect(res).toEqual({ ok: false, reason: 'save' })
    expect(mockState.findingInserts).toHaveLength(0)
  })

  it('never rejects — unexpected client exceptions resolve to a save failure', async () => {
    mockState.throwOnFrom = true
    await expect(saveScan({ name: 'x', filesScanned: 1, findings: [] })).resolves.toEqual({
      ok: false,
      reason: 'save',
    })
  })
})
