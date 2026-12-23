/**
 * Security Overview — aggregate dashboard data from actual Supabase rows
 * (both scanners + the finding-status overlay), plus the transparent
 * 0–100 Security Score.
 *
 * Everything here is RLS-scoped to the authenticated user. Contracts:
 *   - Never rejects; typed error + actual database `detail` on failure.
 *   - Demo mode (Supabase not configured) resolves as `isDemo` — the UI
 *     shows an honest empty state instead of fabricated numbers.
 *   - The score is computed CLIENT-side from persisted rows by the pure
 *     `computeSecurityScore`, so the same inputs always give the same
 *     number and nothing can be silently fudged.
 */
import { ensureUserId, supabase } from './supabase'
import type { Severity } from './types'
import {
  buildUnifiedFindings,
  type FindingEvent,
  type FindingStateRow,
  type SecretFindingRow,
  type SecretScanRow,
  type UnifiedFinding,
  type UnifiedSeverity,
  type WebsiteFindingRow,
  type WebsiteScanRef,
} from './findings'

// ------------------------------------------------------------ scoring --

/**
 * Security Score methodology — shown verbatim in the UI and in PDF reports.
 */
export const SECURITY_SCORE_METHODOLOGY =
  'The Security Score is a weighted average of the components that have data. ' +
  'Website checks (weight 50): for each verified site, the latest scan is scored as ' +
  '100 × (passed + 0.5 × warnings) ÷ (passed + warnings + failed); informational and ' +
  'not-tested checks are excluded from the denominator, so checks that could not run are ' +
  'never counted as passing. Failures/warnings you have marked resolved in Findings ' +
  'Center are excluded until you re-scan. Site scores are averaged. ' +
  'Secret exposure (weight 50): starts at 100 and open findings deduct — critical −8, ' +
  'high −5, medium −2, low −1 (per-severity caps 40/30/20/10) — floored at 0; resolved ' +
  'findings deduct nothing. Components without data are removed and the remaining weights ' +
  'are renormalised. With no scans at all the score is UNAVAILABLE (shown as “—”), ' +
  'never 0. The score recalculates from the database on every load.'

const SECRET_PENALTY: Record<Severity, number> = { critical: 8, high: 5, medium: 2, low: 1 }
const SECRET_PENALTY_CAP: Record<Severity, number> = { critical: 40, high: 30, medium: 20, low: 10 }

export interface ScoreSiteInput {
  domain: string
  passed: number
  warnings: number
  failed: number
  /** Fail/warn rows on that latest scan the user explicitly resolved. */
  resolvedWarn: number
  resolvedFail: number
}

export interface ScoreInput {
  hasSecretScans: boolean
  /** Severities of OPEN (unified, deduplicated) secret findings. */
  openSecretSeverities: Severity[]
  /** One entry per verified site's latest scan. */
  sites: ScoreSiteInput[]
  /** Total verified sites (for the coverage figure). */
  verifiedSiteCount: number
}

export interface ScoreResult {
  /** null = unavailable (no data at all) — deliberately distinct from 0. */
  value: number | null
  websiteComponent: number | null
  secretComponent: number | null
  included: Array<'website' | 'secret'>
  /** Verified sites whose latest scan had no applicable checks after resolution. */
  uncoveredSites: number
}

/**
 * Pure score computation. Documented in SECURITY_SCORE_METHODOLOGY.
 */
export function computeSecurityScore(input: ScoreInput): ScoreResult {
  // Website component: mean of per-site scores with ≥1 applicable check.
  const siteScores: number[] = []
  let uncovered = 0
  for (const site of input.sites) {
    const warnings = Math.max(0, site.warnings - site.resolvedWarn)
    const failed = Math.max(0, site.failed - site.resolvedFail)
    const applicable = site.passed + warnings + failed
    if (applicable === 0) {
      uncovered += 1
      continue
    }
    siteScores.push(Math.round((100 * (site.passed + 0.5 * warnings)) / applicable))
  }
  const websiteComponent =
    siteScores.length === 0
      ? null
      : Math.round(siteScores.reduce((sum, s) => sum + s, 0) / siteScores.length)

  // Coverage: verified sites with no usable latest scan at all.
  const sitesWithoutScore = Math.max(0, input.verifiedSiteCount - input.sites.length)
  uncovered += sitesWithoutScore

  // Secret component: penalty model, only when secret scans exist.
  let secretComponent: number | null = null
  if (input.hasSecretScans) {
    const deduction = (['critical', 'high', 'medium', 'low'] as Severity[]).reduce(
      (sum, sev) => {
        const count = input.openSecretSeverities.filter((s) => s === sev).length
        return sum + Math.min(count * SECRET_PENALTY[sev], SECRET_PENALTY_CAP[sev])
      },
      0,
    )
    secretComponent = Math.max(0, 100 - deduction)
  }

  const included: Array<'website' | 'secret'> = []
  if (websiteComponent !== null) included.push('website')
  if (secretComponent !== null) included.push('secret')

  let value: number | null = null
  if (websiteComponent !== null && secretComponent !== null) {
    value = Math.round((websiteComponent + secretComponent) / 2)
  } else if (websiteComponent !== null) {
    value = websiteComponent
  } else if (secretComponent !== null) {
    value = secretComponent
  }

  return { value, websiteComponent, secretComponent, included, uncoveredSites: uncovered }
}

// ------------------------------------------------------------ overview --

export interface OverviewStats {
  verifiedSites: number
  secretScans: number
  websiteScans: number
  openFindings: number
  criticalFindings: number
  resolvedFindings: number
}

export interface ActivityScan {
  id: string
  label: string
  createdAt: string
  detail: string
  score: number | null
}

export interface ActivityFinding {
  key: string
  source: 'secret' | 'website'
  title: string
  severity: UnifiedSeverity
  resource: string
  discoveredAt: string
}

export interface SecurityOverview {
  stats: OverviewStats
  score: ScoreResult
  trends: {
    /** Website posture scores over time (real persisted scores, oldest → newest). */
    score: { at: string; score: number }[]
    /** Unified findings first discovered per day (last 14 days). */
    discovered: { date: string; count: number }[]
    /** Resolution events per day (last 14 days, from the overlay history). */
    resolved: { date: string; count: number }[]
    /** Open findings by severity. */
    severity: Record<UnifiedSeverity, number>
  }
  activity: {
    secretScans: ActivityScan[]
    websiteScans: ActivityScan[]
    newFindings: ActivityFinding[]
    resolvedFindings: ActivityFinding[]
  }
  /** Full unified list (capped) — reused for the combined PDF report. */
  findings: UnifiedFinding[]
}

export type OverviewLoadResult = {
  data: SecurityOverview | null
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

const MAX_SCANS = 500
const MAX_ROWS = 2000

function dayKey(iso: string): string {
  const d = new Date(iso)
  const m = `${d.getMonth() + 1}`.padStart(2, '0')
  const day = `${d.getDate()}`.padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

function lastNDayKeys(n: number): string[] {
  const keys: string[] = []
  const now = new Date()
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    keys.push(dayKey(d.toISOString()))
  }
  return keys
}

function bucketByDay(events: { at: string }[], window: string[]): { date: string; count: number }[] {
  const counts = new Map<string, number>(window.map((k) => [k, 0]))
  for (const e of events) {
    const k = dayKey(e.at)
    if (counts.has(k)) counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  return window.map((date) => ({ date, count: counts.get(date) ?? 0 }))
}

function toActivityFinding(f: UnifiedFinding): ActivityFinding {
  return {
    key: f.key,
    source: f.source,
    title: f.title,
    severity: f.severity,
    resource: f.resource,
    discoveredAt: f.discoveredAt,
  }
}

/**
 * Load every Security Overview figure from this user's actual rows.
 * Never rejects.
 */
export async function fetchSecurityOverview(): Promise<OverviewLoadResult> {
  if (!supabase) return { data: null, error: null, isDemo: true }
  try {
    const userId = await ensureUserId()
    if (!userId) {
      return {
        data: null,
        error: 'auth',
        detail: 'could not establish an authenticated session',
        isDemo: false,
      }
    }

    const [scansRes, secretRes, wScansRes, wFindRes, domainsRes, statesRes] = await Promise.all([
      supabase
        .from('scans')
        .select('id, name, created_at, findings_count, severity')
        .order('created_at', { ascending: false })
        .limit(MAX_SCANS),
      supabase.from('scan_findings').select('*').limit(MAX_ROWS),
      supabase
        .from('website_scans')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(MAX_SCANS),
      supabase
        .from('website_findings')
        .select('*')
        .in('status', ['fail', 'warn', 'info'])
        .limit(MAX_ROWS),
      supabase.from('website_domains').select('id, domain, verified_at'),
      supabase.from('finding_states').select('*').limit(MAX_ROWS),
    ])

    const firstError =
      scansRes.error ||
      secretRes.error ||
      wScansRes.error ||
      wFindRes.error ||
      domainsRes.error ||
      statesRes.error
    if (
      firstError ||
      !scansRes.data ||
      !secretRes.data ||
      !wScansRes.data ||
      !wFindRes.data ||
      !domainsRes.data ||
      !statesRes.data
    ) {
      const detail = errorMessage(firstError, 'overview load returned no data')
      console.error('[LeakLens] fetchSecurityOverview: load failed —', detail)
      return { data: null, error: 'load', detail, isDemo: false }
    }

    const secretScans = scansRes.data as Array<SecretScanRow & { findings_count: number; severity: Severity | null }>
    const secretRows = secretRes.data as SecretFindingRow[]
    const websiteScans = wScansRes.data as Array<
      WebsiteScanRef & {
        passed: number
        warnings: number
        failed: number
        score: number | null
        mode: string
      }
    >
    const websiteRows = wFindRes.data as WebsiteFindingRow[]
    const states = statesRes.data as FindingStateRow[]

    const findings = buildUnifiedFindings({
      secretScans,
      secretRows,
      websiteScans,
      websiteRows,
      states,
    })

    // --- latest scan per domain (scans are newest-first) ---
    const latestByDomain = new Map<string, (typeof websiteScans)[number]>()
    for (const s of websiteScans) {
      if (!latestByDomain.has(s.domain)) latestByDomain.set(s.domain, s)
    }
    const latestIds = new Set([...latestByDomain.values()].map((s) => s.id))

    const resolvedOnLatest = (scanId: string, checkStatus: 'fail' | 'warn') =>
      findings.filter(
        (f) =>
          f.source === 'website' &&
          f.scanId === scanId &&
          f.checkStatus === checkStatus &&
          f.status === 'resolved',
      ).length

    const sites: ScoreSiteInput[] = [...latestByDomain.values()].map((s) => ({
      domain: s.domain,
      passed: s.passed,
      warnings: s.warnings,
      failed: s.failed,
      resolvedWarn: resolvedOnLatest(s.id, 'warn'),
      resolvedFail: resolvedOnLatest(s.id, 'fail'),
    }))

    const openSecret = findings.filter((f) => f.source === 'secret' && f.status === 'open')
    const score = computeSecurityScore({
      hasSecretScans: secretScans.length > 0,
      openSecretSeverities: openSecret
        .map((f) => f.severity)
        .filter((s): s is Severity => s !== 'informational'),
      sites,
      verifiedSiteCount: domainsRes.data.length,
    })

    // --- stats ---
    const openFindings = findings.filter((f) => f.status === 'open')
    const stats: OverviewStats = {
      verifiedSites: domainsRes.data.length,
      secretScans: secretScans.length,
      websiteScans: websiteScans.length,
      openFindings: openFindings.length,
      criticalFindings: openFindings.filter((f) => f.severity === 'critical').length,
      resolvedFindings: findings.filter((f) => f.status === 'resolved').length,
    }

    // --- trends ---
    const window = lastNDayKeys(14)
    const scoreTrend = websiteScans
      .filter((s) => typeof s.score === 'number')
      .slice(0, 14)
      .map((s) => ({ at: s.created_at, score: s.score as number }))
      .reverse()

    const resolvedEvents: { at: string }[] = []
    for (const f of findings) {
      for (const ev of f.history as FindingEvent[]) {
        if (ev.action === 'resolved') resolvedEvents.push({ at: ev.at })
      }
    }

    const severity: Record<UnifiedSeverity, number> = {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      informational: 0,
    }
    for (const f of openFindings) severity[f.severity] += 1

    // --- activity ---
    const secretActivity: ActivityScan[] = secretScans.slice(0, 5).map((s) => ({
      id: s.id,
      label: s.name,
      createdAt: s.created_at,
      detail: `${s.findings_count} finding${s.findings_count === 1 ? '' : 's'}`,
      score: null,
    }))
    const websiteActivity: ActivityScan[] = websiteScans.slice(0, 5).map((s) => ({
      id: s.id,
      label: s.domain,
      createdAt: s.created_at,
      detail: s.mode === 'server' ? 'Server scan' : 'Browser scan',
      score: typeof s.score === 'number' ? s.score : null,
    }))

    const newFindings = [...findings]
      .sort((a, b) => (a.discoveredAt < b.discoveredAt ? 1 : -1))
      .slice(0, 5)
      .map(toActivityFinding)

    const resolvedList = findings
      .filter((f) => f.status === 'resolved')
      .sort((a, b) => ((a.updatedAt ?? a.discoveredAt) < (b.updatedAt ?? b.discoveredAt) ? 1 : -1))
      .slice(0, 5)
      .map(toActivityFinding)

    return {
      data: {
        stats,
        score,
        trends: {
          score: scoreTrend,
          discovered: bucketByDay(
            findings.map((f) => ({ at: f.discoveredAt })),
            window,
          ),
          resolved: bucketByDay(resolvedEvents, window),
          severity,
        },
        activity: {
          secretScans: secretActivity,
          websiteScans: websiteActivity,
          newFindings,
          resolvedFindings: resolvedList,
        },
        findings,
      },
      error: null,
      isDemo: false,
    }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[LeakLens] fetchSecurityOverview: unexpected error —', detail)
    return { data: null, error: 'load', detail, isDemo: false }
  }
}
