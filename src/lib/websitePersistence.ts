import { ensureUserId, supabase } from './supabase'
import type { WebsiteCheck, WebsiteScanResult } from './websiteScan'
import {
  browserResultToView,
  computePostureScore,
  type ReportView,
} from './websiteReport'
import type { Category } from '../../supabase/functions/website-scanner/index'

/**
 * Website Security persistence — a separate module from the Secret
 * Scanner's src/lib/persistence.ts, backed by its own Supabase tables
 * (`website_scans`, `website_findings`) with their own RLS policies.
 *
 * Same contracts as the secret-scan saver:
 * - Never rejects; every failure resolves to a typed reason + the actual
 *   database error (`detail`), which is logged and shown to the user.
 * - Success is only reported after the database confirms both rows.
 * - Stores metadata + check results only — never raw secrets (there are
 *   none: this module never handles source code).
 */

export type WebsiteSaveResult =
  | { ok: true; scanId?: string }
  | { ok: false; reason: 'demo' | 'auth' | 'save'; detail?: string }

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

export async function saveWebsiteScan(result: WebsiteScanResult): Promise<WebsiteSaveResult> {
  if (!supabase) return { ok: false, reason: 'demo' }

  try {
    const userId = await ensureUserId()
    if (!userId) {
      return { ok: false, reason: 'auth', detail: 'could not establish an authenticated session' }
    }

    const { data: scan, error } = await supabase
      .from('website_scans')
      .insert({
        user_id: userId,
        url: result.url,
        domain: result.domain,
        status: 'completed',
        mode: 'browser',
        checks_total: result.checks.length,
        passed: result.counts.passed,
        warnings: result.counts.warnings,
        failed: result.counts.failed,
      })
      .select('id')
      .single()

    if (error || !scan) {
      const detail = errorMessage(error, 'scan insert returned no row')
      console.error('[LeakLens] saveWebsiteScan: scan insert failed —', detail)
      return { ok: false, reason: 'save', detail }
    }

    const rows = result.checks.map((c) => ({
      website_scan_id: scan.id,
      check_id: c.id,
      title: c.title,
      status: c.status,
      severity: c.severity,
      detail: c.detail,
      remediation: c.remediation,
    }))
    const { error: findingsError } = await supabase.from('website_findings').insert(rows)
    if (findingsError) {
      const detail = errorMessage(findingsError, 'check rows insert failed')
      console.error('[LeakLens] saveWebsiteScan: findings insert failed —', detail)
      // Roll back the parent row (cascade) so history never shows a scan
      // whose report failed to save.
      const { error: rollbackError } = await supabase
        .from('website_scans')
        .delete()
        .eq('id', scan.id)
      if (rollbackError) {
        const rbDetail = errorMessage(rollbackError, 'rollback failed')
        console.error('[LeakLens] saveWebsiteScan: rollback failed —', rbDetail)
        return { ok: false, reason: 'save', detail: `${detail}; rollback failed: ${rbDetail}` }
      }
      return { ok: false, reason: 'save', detail }
    }

    // Record the verified domain (dashboard "verified sites"). Auxiliary to
    // the scan itself: a failure here is logged, never silently ignored, and
    // never falsifies the confirmed scan save above.
    await upsertWebsiteDomain(userId, result.domain)

    return { ok: true, scanId: scan.id as string }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[LeakLens] saveWebsiteScan: unexpected error —', detail)
    return { ok: false, reason: 'save', detail }
  }
}

/** Upsert this user's ownership record for a domain. Logs failures. */
async function upsertWebsiteDomain(userId: string, domain: string): Promise<void> {
  if (!supabase) return
  try {
    const { error } = await supabase
      .from('website_domains')
      .upsert(
        { user_id: userId, domain, verified_at: new Date().toISOString() },
        { onConflict: 'user_id,domain' },
      )
      .select('id')
      .single()
    if (error) {
      console.error(
        '[LeakLens] upsertWebsiteDomain failed —',
        errorMessage(error, 'domain upsert failed'),
      )
    }
  } catch (e) {
    console.error(
      '[LeakLens] upsertWebsiteDomain unexpected error —',
      e instanceof Error ? e.message : String(e),
    )
  }
}

/**
 * Persist a SERVER-side scan: the enriched row (score, category scores,
 * duration, mode) plus full findings (category/kind/evidence/why/doc/
 * affected). Same honest contract as saveWebsiteScan: success only after
 * the database confirms both inserts; findings failure rolls the parent
 * back; every failure carries the actual database error.
 */
export async function saveServerWebsiteScan(view: ReportView): Promise<WebsiteSaveResult> {
  if (!supabase) return { ok: false, reason: 'demo' }

  try {
    const userId = await ensureUserId()
    if (!userId) {
      return { ok: false, reason: 'auth', detail: 'could not establish an authenticated session' }
    }

    const { data: scan, error } = await supabase
      .from('website_scans')
      .insert({
        user_id: userId,
        url: view.url,
        domain: view.domain,
        status: 'completed',
        mode: 'server',
        score: view.posture?.total ?? null,
        category_scores: view.posture
          ? Object.fromEntries(view.posture.categories.map((c) => [c.category, c.score]))
          : null,
        duration_ms: view.durationMs,
        checks_total: view.summary.total,
        passed: view.summary.passed,
        warnings: view.summary.warnings,
        failed: view.summary.failed,
      })
      .select('id')
      .single()

    if (error || !scan) {
      const detail = errorMessage(error, 'scan insert returned no row')
      console.error('[LeakLens] saveServerWebsiteScan: scan insert failed —', detail)
      return { ok: false, reason: 'save', detail }
    }

    const rows = view.findings.map((f) => ({
      website_scan_id: scan.id,
      check_id: f.id,
      title: f.title,
      status: f.status,
      severity: f.severity,
      detail: f.evidence, // legacy column kept in sync for older readers
      remediation: f.remediation,
      category: f.category,
      kind: f.kind,
      evidence: f.evidence,
      why_it_matters: f.why,
      doc_url: f.docUrl,
      affected: f.affected,
    }))
    const { error: findingsError } = await supabase.from('website_findings').insert(rows)
    if (findingsError) {
      const detail = errorMessage(findingsError, 'finding rows insert failed')
      console.error('[LeakLens] saveServerWebsiteScan: findings insert failed —', detail)
      const { error: rollbackError } = await supabase
        .from('website_scans')
        .delete()
        .eq('id', scan.id)
      if (rollbackError) {
        const rbDetail = errorMessage(rollbackError, 'rollback failed')
        console.error('[LeakLens] saveServerWebsiteScan: rollback failed —', rbDetail)
        return { ok: false, reason: 'save', detail: `${detail}; rollback failed: ${rbDetail}` }
      }
      return { ok: false, reason: 'save', detail }
    }

    await upsertWebsiteDomain(userId, view.domain)

    return { ok: true, scanId: scan.id as string }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[LeakLens] saveServerWebsiteScan: unexpected error —', detail)
    return { ok: false, reason: 'save', detail }
  }
}

export interface WebsiteScanSummary {
  id: string
  url: string
  domain: string
  createdAt: string
  passed: number
  warnings: number
  failed: number
  total: number
  /** 'server' | 'browser' — how the scan was produced. */
  mode: string
  score: number | null
  durationMs: number | null
}

export type LoadResult<T> = {
  items: T[]
  error: 'auth' | 'load' | null
  detail?: string
  isDemo: boolean
}

/** Load this user's website scans (newest first). Never rejects. */
export async function fetchWebsiteScans(): Promise<LoadResult<WebsiteScanSummary>> {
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
      .from('website_scans')
      .select('*')
      .order('created_at', { ascending: false })

    if (error || !data) {
      const detail = errorMessage(error, 'load failed')
      console.error('[LeakLens] fetchWebsiteScans: load failed —', detail)
      return { items: [], error: 'load', detail, isDemo: false }
    }

    return {
      items: data.map((row) => ({
        id: row.id,
        url: row.url,
        domain: row.domain,
        createdAt: row.created_at,
        passed: row.passed,
        warnings: row.warnings,
        failed: row.failed,
        total: row.checks_total,
        mode: row.mode ?? 'browser',
        score: typeof row.score === 'number' ? row.score : null,
        durationMs: typeof row.duration_ms === 'number' ? row.duration_ms : null,
      })),
      error: null,
      isDemo: false,
    }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[LeakLens] fetchWebsiteScans: unexpected error —', detail)
    return { items: [], error: 'load', detail, isDemo: false }
  }
}

/** Load one saved report's checks. Never rejects. */
export async function fetchWebsiteScanReport(
  scanId: string,
): Promise<LoadResult<WebsiteCheck>> {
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
      .from('website_findings')
      .select('*')
      .eq('website_scan_id', scanId)

    if (error || !data) {
      const detail = errorMessage(error, 'report load failed')
      console.error('[LeakLens] fetchWebsiteScanReport: load failed —', detail)
      return { items: [], error: 'load', detail, isDemo: false }
    }

    return {
      items: data.map((row) => ({
        id: row.check_id,
        title: row.title,
        status: row.status,
        severity: row.severity,
        detail: row.detail,
        remediation: row.remediation,
      })),
      error: null,
      isDemo: false,
    }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[LeakLens] fetchWebsiteScanReport: unexpected error —', detail)
    return { items: [], error: 'load', detail, isDemo: false }
  }
}

// ------------------------------------------------------------ dashboard --

export interface DashboardScanRow {
  id: string
  domain: string
  url: string
  createdAt: string
  score: number | null
  passed: number
  warnings: number
  failed: number
  total: number
  mode: string
  durationMs: number | null
}

export interface PastIssue {
  checkId: string
  title: string
  severity: string | null
  occurrences: number
  domains: number
  lastSeen: string
  stillOpen: boolean
}

export interface ScoreComparison {
  domain: string
  latest: { at: string; score: number }
  previous: { at: string; score: number }
}

export interface WebsiteDashboard {
  verifiedSites: number
  totalScans: number
  /** Fail/warn findings on each domain's most recent scan. */
  openFindings: number
  /** Severity=critical subset of the open findings. */
  criticalFindings: number
  scoreTrend: { at: string; score: number }[]
  recentScans: DashboardScanRow[]
  pastIssues: PastIssue[]
  comparison: ScoreComparison | null
}

export type DashboardResult = {
  data: WebsiteDashboard | null
  error: 'auth' | 'load' | null
  detail?: string
  isDemo: boolean
}

const MAX_SCANS = 500
const MAX_FINDINGS = 2000

/**
 * Load every dashboard figure from actual Supabase rows (this user's data
 * only — RLS applies server-side). Never rejects.
 */
export async function fetchWebsiteDashboard(): Promise<DashboardResult> {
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

    const [domainsRes, scansRes, findingsRes] = await Promise.all([
      supabase
        .from('website_domains')
        .select('id, domain, verified_at')
        .order('verified_at', { ascending: false }),
      supabase
        .from('website_scans')
        .select('*')
        .order('created_at', { ascending: false }),
      supabase.from('website_findings').select('*').in('status', ['fail', 'warn']),
    ])

    if (domainsRes.error || !domainsRes.data) {
      const detail = errorMessage(domainsRes.error, 'domain load failed')
      console.error('[LeakLens] fetchWebsiteDashboard: domains load failed —', detail)
      return { data: null, error: 'load', detail, isDemo: false }
    }
    if (scansRes.error || !scansRes.data) {
      const detail = errorMessage(scansRes.error, 'scan load failed')
      console.error('[LeakLens] fetchWebsiteDashboard: scans load failed —', detail)
      return { data: null, error: 'load', detail, isDemo: false }
    }
    if (findingsRes.error || !findingsRes.data) {
      const detail = errorMessage(findingsRes.error, 'findings load failed')
      console.error('[LeakLens] fetchWebsiteDashboard: findings load failed —', detail)
      return { data: null, error: 'load', detail, isDemo: false }
    }

    const scans: DashboardScanRow[] = scansRes.data.slice(0, MAX_SCANS).map((row) => ({
      id: row.id,
      domain: row.domain,
      url: row.url,
      createdAt: row.created_at,
      score: typeof row.score === 'number' ? row.score : null,
      passed: row.passed,
      warnings: row.warnings,
      failed: row.failed,
      total: row.checks_total,
      mode: row.mode ?? 'browser',
      durationMs: typeof row.duration_ms === 'number' ? row.duration_ms : null,
    }))
    const findings = findingsRes.data.slice(0, MAX_FINDINGS)

    // Latest scan per domain (scans are newest-first).
    const latestByDomain = new Map<string, DashboardScanRow>()
    for (const s of scans) {
      if (!latestByDomain.has(s.domain)) latestByDomain.set(s.domain, s)
    }
    const latestIds = new Set([...latestByDomain.values()].map((s) => s.id))
    const openRows = findings.filter((f) => latestIds.has(f.website_scan_id))

    // Score trend: most recent scored scans, oldest → newest for plotting.
    const scoreTrend = scans
      .filter((s) => s.score !== null)
      .slice(0, 10)
      .map((s) => ({ at: s.createdAt, score: s.score! }))
      .reverse()

    const recentScans = scans.slice(0, 10)

    // Previously identified issues: fail/warn findings that appeared on an
    // EARLIER scan (issues only on the latest scan belong to "open
    // findings"), grouped by check across domains, flagging whether the
    // same check is still open on the domain's latest scan.
    const issueGroups = new Map<
      string,
      {
        checkId: string
        title: string
        severity: string | null
        occurrences: number
        domainSet: Set<string>
        lastSeen: string
        stillOpen: boolean
        seenOnEarlier: boolean
      }
    >()
    const openKeys = new Set(openRows.map((f) => `${f.website_scan_id}:${f.check_id}`))
    for (const f of findings) {
      const scan = scans.find((s) => s.id === f.website_scan_id)
      if (!scan) continue
      const latest = latestByDomain.get(scan.domain)
      const stillOpen = latest ? openKeys.has(`${latest.id}:${f.check_id}`) : false
      const seenOnEarlier = !latestIds.has(scan.id)
      const seenAt = f.created_at ?? scan.createdAt
      const existing = issueGroups.get(f.check_id)
      if (existing) {
        existing.occurrences += 1
        existing.domainSet.add(scan.domain)
        existing.seenOnEarlier = existing.seenOnEarlier || seenOnEarlier
        existing.stillOpen = existing.stillOpen || stillOpen
        if (seenAt > existing.lastSeen) existing.lastSeen = seenAt
      } else {
        issueGroups.set(f.check_id, {
          checkId: f.check_id,
          title: f.title,
          severity: f.severity ?? null,
          occurrences: 1,
          domainSet: new Set([scan.domain]),
          lastSeen: seenAt,
          stillOpen,
          seenOnEarlier,
        })
      }
    }
    const pastIssues = [...issueGroups.values()]
      .filter((g) => g.seenOnEarlier)
      .map(({ domainSet, seenOnEarlier, ...rest }) => ({
        ...rest,
        domains: domainSet.size,
      }))
      .sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1))
      .slice(0, 8)

    // Scan comparison: newest domain that has at least two scored scans.
    let comparison: ScoreComparison | null = null
    const scoredPerDomain = new Map<string, DashboardScanRow[]>()
    for (const s of scans) {
      if (s.score === null) continue
      const list = scoredPerDomain.get(s.domain) ?? []
      list.push(s)
      scoredPerDomain.set(s.domain, list)
    }
    for (const s of scans) {
      const list = scoredPerDomain.get(s.domain) ?? []
      if (s.id === list[0]?.id && list.length >= 2 && list[0].score !== null && list[1].score !== null) {
        comparison = {
          domain: s.domain,
          latest: { at: list[0].createdAt, score: list[0].score! },
          previous: { at: list[1].createdAt, score: list[1].score! },
        }
        break
      }
    }

    return {
      data: {
        verifiedSites: domainsRes.data.length,
        totalScans: scans.length,
        openFindings: openRows.length,
        criticalFindings: openRows.filter((f) => f.severity === 'critical').length,
        scoreTrend,
        recentScans,
        pastIssues,
        comparison,
      },
      error: null,
      isDemo: false,
    }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[LeakLens] fetchWebsiteDashboard: unexpected error —', detail)
    return { data: null, error: 'load', detail, isDemo: false }
  }
}

// ------------------------------------------------------ report reload --

export type ReportLoadResult = {
  view: ReportView | null
  error: 'auth' | 'load' | null
  detail?: string
  isDemo: boolean
}

/**
 * Rebuild a saved scan's full report view. Server scans are reconstructed
 * from the enriched columns (score, category scores, evidence, why, doc
 * links); browser scans use the legacy check rows. Never rejects.
 */
export async function fetchWebsiteReportView(scan: WebsiteScanSummary): Promise<ReportLoadResult> {
  if (!supabase) return { view: null, error: null, isDemo: true }

  try {
    const userId = await ensureUserId()
    if (!userId) {
      return {
        view: null,
        error: 'auth',
        detail: 'could not establish an authenticated session',
        isDemo: false,
      }
    }

    const { data, error } = await supabase
      .from('website_findings')
      .select('*')
      .eq('website_scan_id', scan.id)

    if (error || !data) {
      const detail = errorMessage(error, 'report load failed')
      console.error('[LeakLens] fetchWebsiteReportView: load failed —', detail)
      return { view: null, error: 'load', detail, isDemo: false }
    }

    if (scan.mode === 'server') {
      const findings = data.map((row) => ({
        id: row.check_id as string,
        category: (row.category ?? 'webapp') as Category,
        title: row.title as string,
        status: row.status as 'pass' | 'fail' | 'warn' | 'info' | 'not_tested',
        severity: (row.severity ?? null) as 'critical' | 'high' | 'medium' | 'low' | null,
        kind: (row.kind ?? 'informational') as 'confirmed' | 'potential' | 'informational',
        evidence: (row.evidence ?? row.detail ?? '') as string,
        why: (row.why_it_matters ?? null) as string | null,
        remediation: (row.remediation ?? null) as string | null,
        docUrl: (row.doc_url ?? null) as string | null,
        affected: (row.affected ?? scan.url) as string,
      }))
      const notTested = findings
        .filter((f) => f.status === 'not_tested')
        .map((f) => `${f.title} — ${f.evidence}`)
      const view: ReportView = {
        url: scan.url,
        domain: scan.domain,
        scannedAt: scan.createdAt,
        durationMs: scan.durationMs,
        mode: 'server',
        posture: computePostureScore(
          findings.map((f) => ({ ...f, severity: f.severity, why: f.why ?? '', remediation: f.remediation, docUrl: f.docUrl })),
        ),
        summary: {
          passed: findings.filter((f) => f.status === 'pass').length,
          warnings: findings.filter((f) => f.status === 'warn').length,
          failed: findings.filter((f) => f.status === 'fail').length,
          info: findings.filter((f) => f.status === 'info').length,
          notTested: findings.filter((f) => f.status === 'not_tested').length,
          total: findings.length,
        },
        findings,
        notTested,
      }
      return { view, error: null, isDemo: false }
    }

    // Legacy browser scan.
    const checks = data.map((row) => ({
      id: row.check_id as string,
      title: row.title as string,
      status: row.status as WebsiteCheck['status'],
      severity: row.severity as WebsiteCheck['severity'],
      detail: (row.detail ?? row.evidence ?? '') as string,
      remediation: (row.remediation ?? null) as string | null,
    }))
    const view = browserResultToView({
      url: scan.url,
      domain: scan.domain,
      checks,
      counts: {
        passed: scan.passed,
        warnings: scan.warnings,
        failed: scan.failed,
        info: checks.filter((c) => c.status === 'info').length,
      },
    })
    return { view, error: null, isDemo: false }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[LeakLens] fetchWebsiteReportView: unexpected error —', detail)
    return { view: null, error: 'load', detail, isDemo: false }
  }
}
