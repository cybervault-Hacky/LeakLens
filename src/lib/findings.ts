/**
 * Findings Center — shared unified-findings model.
 *
 * Brings the two scanners' findings together for issue management WITHOUT
 * touching either engine or its persistence architecture:
 *   - Secret Scanner rows live in `scans` / `scan_findings` (masked only).
 *   - Website Security rows live in `website_scans` / `website_findings`.
 *   - Resolution status is an explicit user-owned overlay in
 *     `finding_states` keyed by (user, source, finding_key). Original scan
 *     rows are never modified or deleted, and nothing is ever auto-resolved
 *     because a later scan did not repeat the finding.
 *
 * Contracts (same as the rest of the persistence layer):
 *   - Loaders never reject: every failure resolves to a typed reason plus
 *     the actual database error (`detail`), logged and surfaced to the user.
 *   - Only masked/derived metadata is handled — this module never sees raw
 *     secret values (scan_findings.masked_value is masked by construction).
 */
import { ensureUserId, supabase } from './supabase'
import type { Severity } from './types'

export type FindingSource = 'secret' | 'website'
export type FindingStatusValue = 'open' | 'resolved'
/** Unified severity: the four secret levels plus informational (website info rows). */
export type UnifiedSeverity = Severity | 'informational'

export interface FindingEvent {
  at: string
  action: 'resolved' | 'reopened' | 'note'
  note?: string
}

export interface UnifiedFinding {
  /** Stable grouping key within its source (see secretFindingKey / websiteFindingKey). */
  key: string
  /** Alias of `key` — satisfies DataTable's `{ id: string }` constraint. */
  id: string
  source: FindingSource
  title: string
  severity: UnifiedSeverity
  /** Affected resource: file name (secret) or domain (website). */
  resource: string
  status: FindingStatusValue
  notes: string | null
  history: FindingEvent[]
  /** ISO timestamp of the first occurrence ever recorded. */
  discoveredAt: string
  /** ISO timestamp of the most recent occurrence recorded. */
  lastSeenAt: string
  /** How many raw scan rows this unified finding represents. */
  occurrences: number
  /** Latest occurrence's scan — used to open the original report. */
  scanId: string
  /** Secret: scan name. Website: scan URL. */
  scanLabel: string
  /** Display evidence string (secret: masked value; website: stored evidence). */
  evidence: string
  // --- Secret-specific (null for website findings) ---
  maskedValue: string | null
  file: string | null
  lineNumber: number | null
  // --- Website-specific (null for secret findings) ---
  domain: string | null
  url: string | null
  /** Latest occurrence's check status: fail | warn | info (website only). */
  checkStatus: 'fail' | 'warn' | 'info' | null
  kind: 'confirmed' | 'potential' | 'informational' | null
  explanation: string | null
  remediation: string | null
  docUrl: string | null
  /** Overlay row's updated_at when a status/note exists, else null. */
  updatedAt: string | null
}

// ------------------------------------------------------------ raw rows --

export interface SecretScanRow {
  id: string
  name: string
  created_at: string
}

export interface SecretFindingRow {
  id: string
  scan_id: string
  type: string
  masked_value: string
  file_name: string | null
  line_number: number | null
  severity: Severity
  created_at: string
}

export interface WebsiteScanRef {
  id: string
  url: string
  domain: string
  created_at: string
}

export interface WebsiteFindingRow {
  id: string
  website_scan_id: string
  check_id: string
  title: string
  status: string
  severity: string | null
  detail: string | null
  remediation: string | null
  created_at: string
  category?: string | null
  kind?: string | null
  evidence?: string | null
  why_it_matters?: string | null
  doc_url?: string | null
  affected?: string | null
}

export interface FindingStateRow {
  id: string
  user_id?: string
  source: FindingSource
  finding_key: string
  status: FindingStatusValue
  notes: string | null
  history: FindingEvent[] | null
  created_at: string
  updated_at: string
}

// ------------------------------------------------------------ keys --

/** Collision-free grouping key for a secret finding across scans. */
export function secretFindingKey(type: string, maskedValue: string, fileName: string | null): string {
  return JSON.stringify(['secret', type, maskedValue, fileName ?? ''])
}

/** Grouping key for a website check finding across scans of the same domain. */
export function websiteFindingKey(domain: string, checkId: string): string {
  return JSON.stringify(['website', domain, checkId])
}

const SEV_RANK: Record<UnifiedSeverity, number> = {
  informational: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
}

/** Rank of a unified severity (used for sorting/filters). */
export function severityRank(s: UnifiedSeverity): number {
  return SEV_RANK[s]
}

/** Website check status → unified severity (info rows are informational). */
function websiteSeverity(status: string, severity: string | null): UnifiedSeverity {
  if (status === 'info') return 'informational'
  const s = (severity ?? (status === 'fail' ? 'medium' : 'low')) as Severity
  return s === 'critical' || s === 'high' || s === 'medium' || s === 'low' ? s : 'medium'
}

// ------------------------------------------------------ pure builder --

export interface UnifiedFindingsInput {
  secretScans: SecretScanRow[]
  secretRows: SecretFindingRow[]
  websiteScans: WebsiteScanRef[]
  websiteRows: WebsiteFindingRow[]
  states: FindingStateRow[]
}

interface Group {
  key: string
  source: FindingSource
  first: { at: string; row: Record<string, unknown> }
  latest: { at: string; row: Record<string, unknown> }
  occurrences: number
}

/**
 * Build the unified findings list from raw rows. Pure function — shared by
 * the Findings Center page and the Security Overview so both always show
 * identical numbers. Website `pass`/`not_tested` rows are not findings.
 */
export function buildUnifiedFindings(input: UnifiedFindingsInput): UnifiedFinding[] {
  const secretScanById = new Map(input.secretScans.map((s) => [s.id, s]))
  const websiteScanById = new Map(input.websiteScans.map((s) => [s.id, s]))
  const stateByKey = new Map(input.states.map((s) => [`${s.source}\u0000${s.finding_key}`, s]))

  const groups = new Map<string, Group>()

  for (const row of input.secretRows) {
    const scan = secretScanById.get(row.scan_id)
    if (!scan) continue
    const key = secretFindingKey(row.type, row.masked_value, row.file_name)
    const at = row.created_at
    const g = groups.get(`secret\u0000${key}`)
    if (!g) {
      groups.set(`secret\u0000${key}`, {
        key,
        source: 'secret',
        first: { at, row: { ...row, scan } },
        latest: { at, row: { ...row, scan } },
        occurrences: 1,
      })
    } else {
      g.occurrences += 1
      if (at < g.first.at) g.first = { at, row: { ...row, scan } }
      if (at >= g.latest.at) g.latest = { at, row: { ...row, scan } }
    }
  }

  for (const row of input.websiteRows) {
    // Only actual issues are findings: fail / warn / info.
    if (row.status !== 'fail' && row.status !== 'warn' && row.status !== 'info') continue
    const scan = websiteScanById.get(row.website_scan_id)
    if (!scan) continue
    const key = websiteFindingKey(scan.domain, row.check_id)
    const at = row.created_at
    const g = groups.get(`website\u0000${key}`)
    if (!g) {
      groups.set(`website\u0000${key}`, {
        key,
        source: 'website',
        first: { at, row: { ...row, scan } },
        latest: { at, row: { ...row, scan } },
        occurrences: 1,
      })
    } else {
      g.occurrences += 1
      if (at < g.first.at) g.first = { at, row: { ...row, scan } }
      if (at >= g.latest.at) g.latest = { at, row: { ...row, scan } }
    }
  }

  const findings: UnifiedFinding[] = []
  for (const g of groups.values()) {
    const state = stateByKey.get(`${g.source}\u0000${g.key}`) ?? null
    const latest = g.latest.row
    const scan = latest.scan as SecretScanRow | WebsiteScanRef

    if (g.source === 'secret') {
      const row = latest as unknown as SecretFindingRow
      findings.push({
        key: g.key,
        id: g.key,
        source: 'secret',
        title: row.type,
        severity: row.severity,
        resource: row.file_name ?? '—',
        status: state?.status ?? 'open',
        notes: state?.notes ?? null,
        history: state?.history ?? [],
        discoveredAt: g.first.at,
        lastSeenAt: g.latest.at,
        occurrences: g.occurrences,
        scanId: scan.id,
        scanLabel: (scan as SecretScanRow).name,
        evidence: `${row.masked_value}${row.file_name ? ` — ${row.file_name}` : ''}${row.line_number ? ` (line ${row.line_number})` : ''}`,
        maskedValue: row.masked_value,
        file: row.file_name,
        lineNumber: row.line_number,
        domain: null,
        url: null,
        checkStatus: null,
        kind: null,
        explanation: null, // filled from the scanner's rule text by the consumer
        remediation: null,
        docUrl: null,
        updatedAt: state?.updated_at ?? null,
      })
    } else {
      const row = latest as unknown as WebsiteFindingRow
      const wscan = scan as WebsiteScanRef
      findings.push({
        key: g.key,
        id: g.key,
        source: 'website',
        title: row.title,
        // Latest occurrence decides the current severity of the issue.
        severity: websiteSeverity(row.status, row.severity),
        resource: wscan.domain,
        status: state?.status ?? 'open',
        notes: state?.notes ?? null,
        history: state?.history ?? [],
        discoveredAt: g.first.at,
        lastSeenAt: g.latest.at,
        occurrences: g.occurrences,
        scanId: wscan.id,
        scanLabel: wscan.url,
        evidence: (row.evidence ?? row.detail ?? '').trim() || '—',
        maskedValue: null,
        file: null,
        lineNumber: null,
        domain: wscan.domain,
        url: wscan.url,
        checkStatus: (row.status as 'fail' | 'warn' | 'info') ?? null,
        kind:
          row.kind === 'confirmed' || row.kind === 'potential' || row.kind === 'informational'
            ? row.kind
            : null,
        explanation: row.why_it_matters ?? null,
        remediation: row.remediation ?? null,
        docUrl: row.doc_url ?? null,
        updatedAt: state?.updated_at ?? null,
      })
    }
  }

  findings.sort((a, b) => (a.discoveredAt < b.discoveredAt ? 1 : a.discoveredAt > b.discoveredAt ? -1 : 0))
  return findings
}

// ------------------------------------------------------------ loading --

export type FindingsLoadResult = {
  findings: UnifiedFinding[]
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
const MAX_SECRET_FINDINGS = 2000
const MAX_WEBSITE_FINDINGS = 2000
const MAX_STATES = 2000

/**
 * Load this user's findings from both modules plus the status overlay.
 * Never rejects.
 */
export async function fetchFindings(): Promise<FindingsLoadResult> {
  if (!supabase) return { findings: [], error: null, isDemo: true }
  let userId: string | null = null
  try {
    userId = await ensureUserId()
  } catch (e) {
    // A sign-in failure is an auth failure, not a database load failure.
    return {
      findings: [],
      error: 'auth',
      detail: e instanceof Error ? e.message : String(e),
      isDemo: false,
    }
  }
  try {
    if (!userId) {
      return {
        findings: [],
        error: 'auth',
        detail: 'could not establish an authenticated session',
        isDemo: false,
      }
    }

    const [scansRes, secretRes, wScansRes, wFindRes, statesRes] = await Promise.all([
      supabase
        .from('scans')
        .select('id, name, created_at')
        .order('created_at', { ascending: false })
        .limit(MAX_SCANS),
      supabase.from('scan_findings').select('*').limit(MAX_SECRET_FINDINGS),
      supabase
        .from('website_scans')
        .select('id, url, domain, created_at')
        .order('created_at', { ascending: false })
        .limit(MAX_SCANS),
      supabase
        .from('website_findings')
        .select('*')
        .in('status', ['fail', 'warn', 'info'])
        .limit(MAX_WEBSITE_FINDINGS),
      supabase.from('finding_states').select('*').limit(MAX_STATES),
    ])

    const firstError =
      scansRes.error || secretRes.error || wScansRes.error || wFindRes.error || statesRes.error
    if (firstError || !scansRes.data || !secretRes.data || !wScansRes.data || !wFindRes.data || !statesRes.data) {
      const detail = errorMessage(firstError, 'findings load returned no data')
      console.error('[LeakLens] fetchFindings: load failed —', detail)
      return { findings: [], error: 'load', detail, isDemo: false }
    }

    const findings = buildUnifiedFindings({
      secretScans: scansRes.data as SecretScanRow[],
      secretRows: secretRes.data as SecretFindingRow[],
      websiteScans: wScansRes.data as WebsiteScanRef[],
      websiteRows: wFindRes.data as WebsiteFindingRow[],
      states: statesRes.data as FindingStateRow[],
    })
    return { findings, error: null, isDemo: false }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[LeakLens] fetchFindings: unexpected error —', detail)
    return { findings: [], error: 'load', detail, isDemo: false }
  }
}

// ------------------------------------------------------ state writes --

export type FindingStateResult =
  | { ok: true; status: FindingStatusValue; notes: string | null; history: FindingEvent[] }
  | { ok: false; reason: 'demo' | 'auth' | 'save'; detail?: string }

export interface SaveFindingStateInput {
  source: FindingSource
  key: string
  status: FindingStatusValue
  /** New note text (replaces the stored note). Undefined = keep existing. */
  note?: string | null
  /** Event appended to the status timeline. */
  event: FindingEvent
}

/**
 * Upsert the user's status overlay for one finding. Never touches the
 * original scan rows; never rejects; every failure carries the actual
 * database error.
 */
export async function saveFindingState(input: SaveFindingStateInput): Promise<FindingStateResult> {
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

    const { source, key, status, note, event } = input

    const { data: existing, error: readError } = await supabase
      .from('finding_states')
      .select('*')
      .eq('source', source)
      .eq('finding_key', key)
      .limit(1)

    if (readError) {
      const detail = errorMessage(readError, 'existing state read failed')
      console.error('[LeakLens] saveFindingState: read failed —', detail)
      return { ok: false, reason: 'save', detail }
    }

    const prev: FindingStateRow | undefined = Array.isArray(existing) ? existing[0] : undefined
    const history: FindingEvent[] = [...(prev?.history ?? []), event]
    const notes = note !== undefined ? note : (prev?.notes ?? null)

    const row = {
      user_id: userId,
      source,
      finding_key: key,
      status,
      notes,
      history,
      updated_at: event.at,
      ...(prev?.id ? { id: prev.id } : {}),
    }

    const { error: upsertError } = await supabase
      .from('finding_states')
      .upsert(row, { onConflict: 'user_id,source,finding_key' })

    if (upsertError) {
      const detail = errorMessage(upsertError, 'state upsert failed')
      console.error('[LeakLens] saveFindingState: upsert failed —', detail)
      return { ok: false, reason: 'save', detail }
    }

    return { ok: true, status, notes, history }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    console.error('[LeakLens] saveFindingState: unexpected error —', detail)
    return { ok: false, reason: 'save', detail }
  }
}
