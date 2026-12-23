import { ensureUserId, supabase } from './supabase'
import type { Finding } from '../services/secretScanner'
import type { Severity } from './types'

/**
 * Scan-history persistence.
 *
 * Privacy contract (unchanged from the product spec):
 * - Only safe metadata is stored: scan name, status, file count, finding
 *   count, highest severity, file names, line numbers, and MASKED finding
 *   values.
 * - Raw source code and unmasked secret values are never accepted by this
 *   module — it only ever receives `Finding` objects produced by the local
 *   scanner, which contains masked values by construction.
 * - Nothing here runs in demo mode (`supabase === null`).
 *
 * Error contract: failures are NEVER hidden. Every failure resolves to a
 * typed reason plus the actual database/driver error message (`detail`),
 * which is logged and shown to the user. Success is only reported after
 * the database confirms both the scan row and its findings rows.
 */

export type SaveResult =
  | { ok: true; scanId?: string }
  | { ok: false; reason: 'demo' | 'auth' | 'save'; detail?: string }

const SEVERITY_RANK: Record<Severity, number> = { low: 1, medium: 2, high: 3, critical: 4 }

function highestSeverity(findings: Finding[]): Severity | null {
  let best: Severity | null = null
  for (const f of findings) {
    if (best === null || SEVERITY_RANK[f.severity] > SEVERITY_RANK[best]) best = f.severity
  }
  return best
}

/** Extract a human-readable message from a Supabase/PostgREST error. */
function errorMessage(
  error: { message?: string | null; details?: string | null; code?: string | null } | null | undefined,
  fallback: string,
): string {
  if (!error) return fallback
  const parts = [
    error.message || fallback,
    error.code ? `[${error.code}]` : '',
    error.details || '',
  ].filter(Boolean)
  return parts.join(' ')
}

export interface SavedScanFinding {
  id: string
  type: string
  maskedValue: string
  fileName: string | null
  lineNumber: number | null
  severity: Severity
  createdAt: string
}

export type ScanFindingsLoad = {
  items: SavedScanFinding[]
  error: 'auth' | 'load' | null
  detail?: string
  isDemo: boolean
}

/**
 * Load one saved scan's findings (masked values only — the table never
 * stores raw secrets). Never rejects.
 */
export async function fetchScanFindings(scanId: string): Promise<ScanFindingsLoad> {
  if (!supabase) return { items: [], error: null, isDemo: true }
  try {
    const userId = await ensureUserId()
    if (!userId) {
      return {
        items: [],
        error: 'auth',
        detail: 'could not establish an authenticated session',
        isDemo: false,
      }
    }

    const { data, error } = await supabase
      .from('scan_findings')
      .select('*')
      .eq('scan_id', scanId)
      .order('line_number', { ascending: true, nullsFirst: false })

    if (error || !data) {
      const detail = errorMessage(error, 'scan findings load returned no data')
      console.error('[LeakLens] fetchScanFindings: load failed —', detail)
      return { items: [], error: 'load', detail, isDemo: false }
    }

    return {
      items: data.map((row) => ({
        id: String(row.id),
        type: String(row.type),
        maskedValue: String(row.masked_value),
        fileName: (row.file_name as string | null) ?? null,
        lineNumber: (row.line_number as number | null) ?? null,
        severity: row.severity as Severity,
        createdAt: String(row.created_at),
      })),
      error: null,
      isDemo: false,
    }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[LeakLens] fetchScanFindings: unexpected error —', detail)
    return { items: [], error: 'load', detail, isDemo: false }
  }
}

export async function saveScan(input: {
  name: string
  filesScanned: number
  findings: Finding[]
}): Promise<SaveResult> {
  if (!supabase) return { ok: false, reason: 'demo' }

  // Never reject: callers toast based on the resolved result, so every
  // failure path must come back as a typed reason + actual error detail.
  try {
    const userId = await ensureUserId()
    if (!userId) {
      return {
        ok: false,
        reason: 'auth',
        detail: 'could not establish an authenticated session',
      }
    }

    const { name, filesScanned, findings } = input

    const { data: scan, error } = await supabase
      .from('scans')
      .insert({
        user_id: userId,
        name,
        status: 'completed',
        files_scanned: filesScanned,
        findings_count: findings.length,
        severity: highestSeverity(findings),
      })
      .select('id')
      .single()

    if (error || !scan) {
      const detail = errorMessage(error, 'scan insert returned no row')
      console.error('[LeakLens] saveScan: scan insert failed —', detail)
      return { ok: false, reason: 'save', detail }
    }

    if (findings.length > 0) {
      const rows = findings.map((f) => ({
        scan_id: scan.id, // correct parent scan id (requirement 6)
        type: f.category,
        masked_value: f.maskedValue, // already masked by the scanner
        file_name: f.fileName,
        line_number: f.lineNumber,
        severity: f.severity,
      }))
      const { error: findingsError } = await supabase.from('scan_findings').insert(rows)
      if (findingsError) {
        const detail = errorMessage(findingsError, 'findings insert failed')
        console.error('[LeakLens] saveScan: findings insert failed —', detail)
        // Roll back the parent scan row (findings cascade on delete) so
        // history never shows a scan whose findings failed to save.
        const { error: rollbackError } = await supabase.from('scans').delete().eq('id', scan.id)
        if (rollbackError) {
          const rbDetail = errorMessage(rollbackError, 'rollback failed')
          console.error('[LeakLens] saveScan: rollback failed —', rbDetail)
          return { ok: false, reason: 'save', detail: `${detail}; rollback failed: ${rbDetail}` }
        }
        return { ok: false, reason: 'save', detail }
      }
    }

    return { ok: true, scanId: scan.id as string }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[LeakLens] saveScan: unexpected error —', detail)
    return { ok: false, reason: 'save', detail }
  }
}
