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
 */

export type SaveResult =
  | { ok: true }
  | { ok: false; reason: 'demo' | 'auth' | 'save' }

const SEVERITY_RANK: Record<Severity, number> = { low: 1, medium: 2, high: 3, critical: 4 }

function highestSeverity(findings: Finding[]): Severity | null {
  let best: Severity | null = null
  for (const f of findings) {
    if (best === null || SEVERITY_RANK[f.severity] > SEVERITY_RANK[best]) best = f.severity
  }
  return best
}

export async function saveScan(input: {
  name: string
  filesScanned: number
  findings: Finding[]
}): Promise<SaveResult> {
  if (!supabase) return { ok: false, reason: 'demo' }

  // Never reject: callers toast based on the resolved result, so every
  // failure path must come back as a typed reason (guaranteed feedback).
  try {
    const userId = await ensureUserId()
    if (!userId) return { ok: false, reason: 'auth' }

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

    if (error || !scan) return { ok: false, reason: 'save' }

    if (findings.length > 0) {
      const rows = findings.map((f) => ({
        scan_id: scan.id,
        type: f.category,
        masked_value: f.maskedValue, // already masked by the scanner
        file_name: f.fileName,
        line_number: f.lineNumber,
        severity: f.severity,
      }))
      const { error: findingsError } = await supabase.from('scan_findings').insert(rows)
      // The scan row is saved either way; findings detail is not yet rendered
      // anywhere, so a findings-insert failure is non-fatal (and is never
      // logged, per the no-secrets-in-console rule).
      if (findingsError) return { ok: true }
    }

    return { ok: true }
  } catch {
    return { ok: false, reason: 'save' }
  }
}
