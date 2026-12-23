/**
 * Website Security — shared report logic.
 *
 * 1. Posture scoring (documented methodology, computed CLIENT-side from the
 *    exact finding list so the same numbers appear in the UI, in the
 *    persisted row, and in the PDF/print export).
 * 2. Server scan invocation via the `website-scanner` edge function, with
 *    an explicit fallback contract: only unreachable/infrastructure errors
 *    fall back to the browser-limited scan; authorization/rate-limit
 *    rejections are hard errors (never masked by a weaker scan).
 *
 * Type-only imports from the edge function keep its runtime out of the
 * browser bundle.
 */
import type {
  Category,
  ScanReport as ServerScanReport,
  ServerFinding,
} from '../../supabase/functions/website-scanner/index'
import { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError } from '@supabase/supabase-js'
import { supabase } from './supabase'
import type { WebsiteScanResult } from './websiteScan'

// ------------------------------------------------------------ scoring --

export const CATEGORY_LABELS: Record<Category, string> = {
  ssl: 'SSL/TLS',
  headers: 'Security headers',
  dns: 'DNS & email',
  cookies: 'Cookies',
  exposure: 'Exposure',
  webapp: 'Web app',
}

/**
 * Category weights for the 0–100 posture score (sum = 100).
 * SSL and headers carry the most weight because they protect every
 * visitor on every request; web-app probes are the least weighted since
 * they are single, non-destructive indicators.
 */
export const CATEGORY_WEIGHTS: Record<Category, number> = {
  ssl: 25,
  headers: 25,
  dns: 15,
  cookies: 10,
  exposure: 15,
  webapp: 10,
}

export interface CategoryScore {
  category: Category
  label: string
  /** 0–100, or null when the category had no applicable checks. */
  score: number | null
  applicable: number
  passed: number
  warned: number
  failed: number
  info: number
  notTested: number
}

export interface PostureScore {
  total: number
  categories: CategoryScore[]
}

export const SCORE_METHODOLOGY =
  'Category score = 100 × (passed + 0.5 × warnings) ÷ applicable checks. ' +
  'Informational and not-tested checks are excluded from the denominator so unavailable checks can never inflate or deflate a score. ' +
  'The total posture score is the weighted average of category scores using SSL/TLS 25, Security headers 25, DNS & email 15, Exposure 15, Cookies 10, Web app 10; ' +
  'if a category has no applicable checks its weight is removed and the remaining weights are renormalised. ' +
  'Every check that could not be run is listed explicitly as not tested.'

/**
 * Compute the posture score from a scan's findings. Pure function — the
 * same input always produces the same score (no arbitrary values).
 */
export function computePostureScore(findings: ServerFinding[]): PostureScore {
  const categories: CategoryScore[] = []
  const order: Category[] = ['ssl', 'headers', 'dns', 'cookies', 'exposure', 'webapp']
  for (const category of order) {
    const own = findings.filter((f) => f.category === category)
    const passed = own.filter((f) => f.status === 'pass').length
    const warned = own.filter((f) => f.status === 'warn').length
    const failed = own.filter((f) => f.status === 'fail').length
    const info = own.filter((f) => f.status === 'info').length
    const notTested = own.filter((f) => f.status === 'not_tested').length
    const applicable = passed + warned + failed
    categories.push({
      category,
      label: CATEGORY_LABELS[category],
      score: applicable === 0 ? null : Math.round((100 * (passed + 0.5 * warned)) / applicable),
      applicable,
      passed,
      warned,
      failed,
      info,
      notTested,
    })
  }
  const usable = categories.filter((c) => c.score !== null)
  const weightSum = usable.reduce((sum, c) => sum + CATEGORY_WEIGHTS[c.category], 0)
  const total =
    weightSum === 0
      ? 0
      : Math.round(
          usable.reduce((sum, c) => sum + c.score! * CATEGORY_WEIGHTS[c.category], 0) / weightSum,
        )
  return { total, categories }
}

// ------------------------------------------------------ report view --

/**
 * Unified rendering model for the report component. Both scan modes
 * (server-side and browser-limited fallback) are normalised into this
 * shape so the UI has exactly one code path.
 */
export interface ReportFinding {
  id: string
  category: Category
  title: string
  status: 'pass' | 'fail' | 'warn' | 'info' | 'not_tested'
  severity: 'critical' | 'high' | 'medium' | 'low' | null
  kind: 'confirmed' | 'potential' | 'informational'
  evidence: string
  why: string | null
  remediation: string | null
  docUrl: string | null
  affected: string
}

export interface ReportView {
  url: string
  domain: string
  /** ISO timestamp of when the scan ran (null when unknown). */
  scannedAt: string | null
  durationMs: number | null
  mode: 'server' | 'browser'
  /** null in browser-limited mode — a full posture score would be misleading. */
  posture: PostureScore | null
  summary: { passed: number; warnings: number; failed: number; info: number; notTested: number; total: number }
  findings: ReportFinding[]
  notTested: string[]
}

/** Build the report view from a server-side scan report. */
export function serverReportToView(report: ServerScanReport): ReportView {
  const findings = report.findings.map((f) => ({
    id: f.id,
    category: f.category,
    title: f.title,
    status: f.status,
    severity: f.severity,
    kind: f.kind,
    evidence: f.evidence,
    why: f.why ?? null,
    remediation: f.remediation,
    docUrl: f.docUrl,
    affected: f.affected,
  }))
  const notTestedFindings = findings.filter((f) => f.status === 'not_tested').length
  return {
    url: report.url,
    domain: report.domain,
    scannedAt: report.scannedAt ?? null,
    durationMs: report.durationMs ?? null,
    mode: 'server',
    posture: computePostureScore(report.findings),
    summary: {
      passed: findings.filter((f) => f.status === 'pass').length,
      warnings: findings.filter((f) => f.status === 'warn').length,
      failed: findings.filter((f) => f.status === 'fail').length,
      info: findings.filter((f) => f.status === 'info').length,
      notTested: notTestedFindings,
      total: findings.length,
    },
    findings,
    notTested: report.notTested ?? [],
  }
}

const BROWSER_CATEGORY: Record<string, Category> = {
  https: 'ssl',
  reachability: 'ssl',
  dnssec: 'dns',
  caa: 'dns',
  mx: 'dns',
  spf: 'dns',
  dmarc: 'dns',
}

const BROWSER_SCOPE_NOTE =
  'Security headers, cookies, exposure, and web-app checks require the server-side scanner — browser-limited mode only measured transport and DNS.'

/**
 * Build the report view from the browser-limited scan (fallback path).
 * No posture score: this mode covers a fraction of the checks, and a
 * 0–100 number over 7 DNS-ish checks would not mean what users think.
 */
export function browserResultToView(result: WebsiteScanResult): ReportView {
  const findings: ReportFinding[] = result.checks.map((c) => ({
    id: c.id,
    category: BROWSER_CATEGORY[c.id] ?? 'webapp',
    title: c.title,
    status: c.status,
    severity: c.severity,
    kind: c.status === 'fail' || c.status === 'warn' ? 'potential' : 'informational',
    evidence: c.detail,
    why: null,
    remediation: c.remediation,
    docUrl: null,
    affected: result.url,
  }))
  return {
    url: result.url,
    domain: result.domain,
    scannedAt: new Date().toISOString(),
    durationMs: null,
    mode: 'browser',
    posture: null,
    summary: {
      passed: result.counts.passed,
      warnings: result.counts.warnings,
      failed: result.counts.failed,
      info: result.counts.info,
      notTested: 0,
      total: findings.length,
    },
    findings,
    notTested: [BROWSER_SCOPE_NOTE],
  }
}

// -------------------------------------------------------- server scan --

export interface ServerScanInput {
  url: string
  domain: string
  nonce: string
  dkimSelectors?: string[]
}

export type HardErrorCode = 'invalid' | 'forbidden' | 'blocked' | 'rate_limited'

export type ServerScanResult =
  | { ok: true; report: ServerScanReport; mode: 'server' }
  /** Rejected by the server (validation/authorization/rate limit) — do NOT retry with the browser scan. */
  | { ok: false; fallback: false; code: HardErrorCode; error: string }
  /** Server unreachable / infrastructure problem — caller may fall back to the browser-limited scan. */
  | { ok: false; fallback: true; note: string; error: string }

const HARD_CODES: HardErrorCode[] = ['invalid', 'forbidden', 'blocked', 'rate_limited']

function isHardCode(code: unknown): code is HardErrorCode {
  return typeof code === 'string' && (HARD_CODES as string[]).includes(code)
}

/**
 * Run the server-side scan through the deployed `website-scanner` edge
 * function. Never throws; every failure path is explicit so the caller can
 * choose between a hard error UI and the documented browser fallback.
 */
export async function runServerScan(input: ServerScanInput): Promise<ServerScanResult> {
  if (!supabase) {
    return {
      ok: false,
      fallback: true,
      note: 'Supabase is not configured (demo mode).',
      error: 'The scan service is not available in demo mode.',
    }
  }
  try {
    const { data, error } = await supabase.functions.invoke('website-scanner', {
      body: {
        url: input.url,
        domain: input.domain,
        nonce: input.nonce,
        dkimSelectors: input.dkimSelectors ?? [],
      },
      timeout: 30_000,
    })

    if (error) {
      if (error instanceof FunctionsHttpError) {
        try {
          const body = (await error.context.json()) as { ok?: boolean; code?: string; error?: string }
          if (body && body.ok === false && isHardCode(body.code)) {
            return {
              ok: false,
              fallback: false,
              code: body.code,
              error: body.error || 'The scan request was rejected by the server.',
            }
          }
          if (body && body.ok === false && body.code === 'unreachable') {
            return {
              ok: false,
              fallback: true,
              note: body.error || 'The server could not reach the target.',
              error: 'The server-side scan could not reach this site.',
            }
          }
        } catch {
          /* non-JSON body — fall through to infrastructure fallback */
        }
        return {
          ok: false,
          fallback: true,
          note: `Scan service responded unexpectedly (HTTP ${error.context?.status ?? 'error'}).`,
          error: 'The scan service returned an unexpected response.',
        }
      }
      if (error instanceof FunctionsRelayError) {
        return {
          ok: false,
          fallback: true,
          note: 'Supabase relay could not reach the scan service.',
          error: 'The scan service is temporarily unreachable.',
        }
      }
      if (error instanceof FunctionsFetchError) {
        return {
          ok: false,
          fallback: true,
          note: 'Network error while calling the scan service.',
          error: 'Could not reach the scan service (network error).',
        }
      }
      return {
        ok: false,
        fallback: true,
        note: error instanceof Error ? error.message : String(error),
        error: 'The scan service call failed.',
      }
    }

    if (data && typeof data === 'object' && 'ok' in data) {
      const payload = data as { ok: boolean; report?: ServerScanReport }
      if (payload.ok === true && payload.report && Array.isArray(payload.report.findings)) {
        return { ok: true, report: payload.report, mode: 'server' }
      }
      return {
        ok: false,
        fallback: true,
        note: 'The scan service response was missing its report.',
        error: 'The scan service returned an incomplete report.',
      }
    }

    return {
      ok: false,
      fallback: true,
      note: 'Unrecognised response from the scan service.',
      error: 'The scan service returned an unexpected response.',
    }
  } catch (e) {
    // invoke() resolves rather than throws, but never let a scan crash the UI.
    return {
      ok: false,
      fallback: true,
      note: e instanceof Error ? e.message : String(e),
      error: 'The scan service call failed unexpectedly.',
    }
  }
}
