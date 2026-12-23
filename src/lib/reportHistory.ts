/**
 * Report history — metadata for generated PDF reports, stored in the
 * user-owned `report_history` table (RLS: owner only).
 *
 * The PDFs themselves are generated in the browser from real scan rows and
 * downloaded directly; no files are uploaded to Storage, so there are no
 * bucket policies or signed URLs to manage (documented limitation by design:
 * report metadata only).
 *
 * Same contracts as the other persistence modules: never rejects, typed
 * reasons + actual database `detail`, success only after the DB confirms.
 */
import { ensureUserId, supabase } from './supabase'

export type ReportType = 'secret' | 'website' | 'overview'

export interface ReportHistoryItem {
  id: string
  reportId: string
  title: string
  reportType: ReportType
  scanKind: 'secret' | 'website' | null
  scanId: string | null
  generatedAt: string
}

export type ReportHistoryLoad = {
  items: ReportHistoryItem[]
  error: 'auth' | 'load' | null
  detail?: string
  isDemo: boolean
}

function errorMessage(
  error: { message?: string | null; details?: string | null; code?: string | null } | null | undefined,
  fallback: string,
): string {
  if (!error) return fallback
  const parts = [error.message || fallback, error.code ? `[${error.code}]` : '', error.details || '']
  return parts.filter(Boolean).join(' ')
}

/** Load this user's report history (newest first). Never rejects. */
export async function fetchReportHistory(): Promise<ReportHistoryLoad> {
  if (!supabase) return { items: [], error: null, isDemo: true }
  let userId: string | null = null
  try {
    userId = await ensureUserId()
  } catch (e) {
    // A sign-in failure is an auth failure, not a database load failure.
    return {
      items: [],
      error: 'auth',
      detail: e instanceof Error ? e.message : String(e),
      isDemo: false,
    }
  }
  try {
    if (!userId) {
      return {
        items: [],
        error: 'auth',
        detail: 'could not establish an authenticated session',
        isDemo: false,
      }
    }

    const { data, error } = await supabase
      .from('report_history')
      .select('*')
      .order('generated_at', { ascending: false })
      .limit(200)

    if (error || !data) {
      const detail = errorMessage(error, 'report history load returned no data')
      console.error('[LeakLens] fetchReportHistory: load failed —', detail)
      return { items: [], error: 'load', detail, isDemo: false }
    }

    return {
      items: data.map((row) => ({
        id: String(row.id),
        reportId: String(row.report_id),
        title: String(row.title),
        reportType: row.report_type as ReportType,
        scanKind: (row.scan_kind as 'secret' | 'website' | null) ?? null,
        scanId: (row.scan_id as string | null) ?? null,
        generatedAt: String(row.generated_at),
      })),
      error: null,
      isDemo: false,
    }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[LeakLens] fetchReportHistory: unexpected error —', detail)
    return { items: [], error: 'load', detail, isDemo: false }
  }
}

export type ReportSaveResult = { ok: true } | { ok: false; reason: 'demo' | 'auth' | 'save'; detail?: string }

export interface SaveReportHistoryInput {
  reportId: string
  title: string
  reportType: ReportType
  scanKind: 'secret' | 'website' | null
  scanId: string | null
  generatedAt: string
}

/** Record one generated report. Never rejects. */
export async function saveReportHistory(input: SaveReportHistoryInput): Promise<ReportSaveResult> {
  if (!supabase) return { ok: false, reason: 'demo' }
  let userId: string | null = null
  try {
    userId = await ensureUserId()
  } catch (e) {
    // Sign-in failure — never misreported as a database write failure.
    return {
      ok: false,
      reason: 'auth',
      detail: e instanceof Error ? e.message : String(e),
    }
  }
  try {
    if (!userId) {
      return { ok: false, reason: 'auth', detail: 'could not establish an authenticated session' }
    }

    const { error } = await supabase.from('report_history').insert({
      user_id: userId,
      report_id: input.reportId,
      title: input.title,
      report_type: input.reportType,
      scan_kind: input.scanKind,
      scan_id: input.scanId,
      generated_at: input.generatedAt,
    })

    if (error) {
      const detail = errorMessage(error, 'report history insert failed')
      console.error('[LeakLens] saveReportHistory: insert failed —', detail)
      return { ok: false, reason: 'save', detail }
    }
    return { ok: true }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[LeakLens] saveReportHistory: unexpected error —', detail)
    return { ok: false, reason: 'save', detail }
  }
}
