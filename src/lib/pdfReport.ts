/**
 * Professional PDF reports — built client-side from REAL persisted scan
 * data with jsPDF (+ autotable), downloaded directly to the device.
 *
 * Design decisions (documented in the product report):
 *   - No files are uploaded to Supabase Storage: PDFs never leave the
 *     device except via the user's own download, and report_history stores
 *     only metadata (name, type, date, associated scan) so a later
 *     "Download" can regenerate the identical document from live rows.
 *   - Secrets are ALWAYS masked: secret findings come from
 *     scan_findings.masked_value which is masked by construction, and this
 *     module never accepts raw values.
 *   - Every claim in a report traces to stored rows or to the exported
 *     scoring methodology — nothing is estimated or fabricated.
 *   - Failure is explicit: builders throw on internal failure and
 *     downloadPdf throws when the browser cannot produce a file; callers
 *     must only toast success after these resolve.
 *
 * The heavy dependencies are loaded via dynamic import so the main bundle
 * stays lean; generation shows a loading state in the UI.
 */
import type { jsPDF } from 'jspdf'
import type { Severity } from './types'
import type { UnifiedFinding, UnifiedSeverity } from './findings'
import { ruleTextFor } from '../services/secretScanner'
import {
  SCORE_METHODOLOGY,
  type ReportView,
} from './websiteReport'
import { SECURITY_SCORE_METHODOLOGY, type SecurityOverview } from './securityOverview'
import type { ReportType } from './reportHistory'

// ------------------------------------------------------------ types --

export interface PdfMeta {
  reportId: string
  /** ISO timestamp of when this report document was generated. */
  generatedAt: string
}

export interface PdfBuildResult {
  bytes: Uint8Array
  filename: string
  reportId: string
  generatedAt: string
}

export interface SecretReportScan {
  name: string
  createdAt: string
  filesScanned: number
  findingsCount: number
  severity: Severity | null
}

export interface SecretReportFinding {
  type: string
  maskedValue: string
  fileName: string | null
  lineNumber: number | null
  severity: Severity
}

export interface WebsiteReportScanMeta {
  domain: string
  url: string
  createdAt: string
  score: number | null
  mode: string
  passed: number
  warnings: number
  failed: number
}

/** Generate a fresh report identity: LL-YYYYMMDD-XXXX. */
export function createReportMeta(now: Date = new Date()): PdfMeta {
  const y = now.getFullYear()
  const m = `${now.getMonth() + 1}`.padStart(2, '0')
  const d = `${now.getDate()}`.padStart(2, '0')
  let rand = ''
  const bytes = new Uint8Array(2)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
    rand = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  } else {
    rand = Math.floor(Math.random() * 0xffff)
      .toString(16)
      .padStart(4, '0')
  }
  return { reportId: `LL-${y}${m}${d}-${rand.toUpperCase()}`, generatedAt: now.toISOString() }
}

// ------------------------------------------------------------ theme --

const MARGIN = 16
const PAGE_W = 210
const PAGE_H = 297
const BOTTOM = 278 // content must stay above the footer band

const BRAND: [number, number, number] = [37, 99, 235]
const INK: [number, number, number] = [17, 24, 39]
const MUTED: [number, number, number] = [107, 114, 128]
const LINE: [number, number, number] = [229, 231, 235]
const SURFACE: [number, number, number] = [248, 249, 250]

const SEV_COLORS: Record<UnifiedSeverity, [number, number, number]> = {
  critical: [225, 29, 72],
  high: [249, 115, 22],
  medium: [245, 158, 11],
  low: [14, 165, 233],
  informational: [107, 114, 128],
}

const SEV_LABEL: Record<UnifiedSeverity, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  informational: 'Informational',
}

/**
 * Make arbitrary stored text safe for jsPDF's standard (WinAnsi) fonts so
 * characters like → or — never render as garbage.
 */
export function sanitizePdfText(text: string): string {
  return text
    .replace(/[\u2190-\u21FF]/g, '->')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/\u2022/g, '·')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFEFF]/g, '')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
}

function fmtDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function trunc(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`
}

// ------------------------------------------------------------ layout --

type Doc = jsPDF
type AutoTableFn = (doc: Doc, options: Record<string, unknown>) => void

type JsPdfCtor = new (options?: { unit?: string; format?: string; orientation?: string }) => Doc

async function loadTools(): Promise<{ Doc: JsPdfCtor; autoTable: AutoTableFn }> {
  const [{ jsPDF }, autotable] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  return {
    Doc: jsPDF as unknown as JsPdfCtor,
    autoTable: autotable.autoTable as unknown as AutoTableFn,
  }
}

function ensureSpace(doc: Doc, y: number, needed: number): number {
  if (y + needed > BOTTOM) {
    doc.addPage()
    return 24
  }
  return y
}

function sectionTitle(doc: Doc, y: number, text: string): number {
  const next = ensureSpace(doc, y, 14)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(12)
  doc.setTextColor(...INK)
  doc.text(sanitizePdfText(text), MARGIN, next)
  doc.setDrawColor(...LINE)
  doc.setLineWidth(0.4)
  doc.line(MARGIN, next + 3.5, PAGE_W - MARGIN, next + 3.5)
  return next + 11
}

function para(doc: Doc, y: number, text: string, opts?: { size?: number; color?: [number, number, number]; bold?: boolean }): number {
  const size = opts?.size ?? 9
  doc.setFont('helvetica', opts?.bold ? 'bold' : 'normal')
  doc.setFontSize(size)
  doc.setTextColor(...(opts?.color ?? MUTED))
  const lines: string[] = doc.splitTextToSize(sanitizePdfText(text), PAGE_W - 2 * MARGIN)
  const lineH = size * 1.5
  for (const line of lines) {
    const next = ensureSpace(doc, y, lineH + 2)
    doc.text(line, MARGIN, next)
    y = next + lineH
  }
  return y + 3
}

function bullet(doc: Doc, y: number, text: string, opts?: { size?: number; color?: [number, number, number] }): number {
  const size = opts?.size ?? 9
  const width = PAGE_W - 2 * MARGIN - 8
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(size)
  doc.setTextColor(...(opts?.color ?? INK))
  const lines: string[] = doc.splitTextToSize(sanitizePdfText(text), width)
  const lineH = size * 1.5
  for (let i = 0; i < lines.length; i++) {
    const next = ensureSpace(doc, y, lineH + 2)
    if (i === 0) doc.text('•', MARGIN + 1, next)
    doc.text(lines[i], MARGIN + 8, next)
    y = next + lineH
  }
  return y + 1.5
}

function drawCover(
  doc: Doc,
  opts: {
    title: string
    subtitle: string
    rows: Array<[string, string]>
  },
): void {
  // Brand
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(24)
  doc.setTextColor(...BRAND)
  doc.text('LeakLens', MARGIN, 36)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(...MUTED)
  doc.text('Security Intelligence Platform', MARGIN, 43)
  doc.setDrawColor(...BRAND)
  doc.setLineWidth(1.2)
  doc.line(MARGIN, 50, PAGE_W - MARGIN, 50)

  // Title block
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(26)
  doc.setTextColor(...INK)
  const titleLines: string[] = doc.splitTextToSize(sanitizePdfText(opts.title), PAGE_W - 2 * MARGIN)
  let y = 84
  for (const line of titleLines) {
    doc.text(line, MARGIN, y)
    y += 13
  }
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(12)
  doc.setTextColor(...MUTED)
  doc.text(sanitizePdfText(opts.subtitle), MARGIN, y + 2)

  // Meta panel
  const panelY = Math.max(y + 24, 150)
  const rowH = 11
  const panelH = opts.rows.length * rowH + 10
  doc.setFillColor(...SURFACE)
  doc.setDrawColor(...LINE)
  doc.setLineWidth(0.5)
  doc.roundedRect(MARGIN, panelY, PAGE_W - 2 * MARGIN, panelH, 3, 3, 'FD')
  let ry = panelY + 8
  for (const [label, value] of opts.rows) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8.5)
    doc.setTextColor(...MUTED)
    doc.text(sanitizePdfText(label.toUpperCase()), MARGIN + 7, ry)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(...INK)
    const val: string[] = doc.splitTextToSize(sanitizePdfText(value), PAGE_W - 2 * MARGIN - 70)
    doc.text(val[0] ?? '', MARGIN + 62, ry)
    ry += rowH
  }

  doc.setFont('helvetica', 'italic')
  doc.setFontSize(8)
  doc.setTextColor(...MUTED)
  doc.text(
    'Confidential — generated from your LeakLens workspace. Findings reflect saved scan data at the times shown.',
    MARGIN,
    270,
    { maxWidth: PAGE_W - 2 * MARGIN },
  )
  doc.addPage()
}

function drawFooters(doc: Doc, reportId: string): void {
  const total = doc.getNumberOfPages()
  for (let i = 1; i <= total; i++) {
    doc.setPage(i)
    doc.setDrawColor(...LINE)
    doc.setLineWidth(0.4)
    doc.line(MARGIN, 284, PAGE_W - MARGIN, 284)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7.5)
    doc.setTextColor(...MUTED)
    doc.text(sanitizePdfText(`LeakLens · Confidential · ${reportId}`), MARGIN, 289)
    doc.text(`Page ${i} of ${total}`, PAGE_W - MARGIN, 289, { align: 'right' })
  }
}

function runTable(
  doc: Doc,
  autoTable: AutoTableFn,
  opts: {
    head: string[]
    body: string[][]
    startY: number
    severityCol?: number
    colWidths?: number[]
  },
): number {
  autoTable(doc, {
    startY: opts.startY,
    head: [opts.head],
    body: opts.body.map((row) => row.map((c) => sanitizePdfText(c))),
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 8,
      cellPadding: 2.4,
      textColor: INK,
      lineColor: LINE,
      lineWidth: 0.3,
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: [241, 243, 245],
      textColor: [55, 65, 81],
      fontStyle: 'bold',
      fontSize: 7.5,
    },
    columnStyles: opts.colWidths
      ? Object.fromEntries(opts.colWidths.map((w, i) => [i, { cellWidth: w }]))
      : {},
    margin: { left: MARGIN, right: MARGIN },
    ...(opts.severityCol !== undefined
      ? {
          didParseCell: (data: {
            column: { index: number }
            cell: { raw?: unknown; styles?: { textColor?: [number, number, number]; fontStyle?: string } }
            section: string
          }) => {
            if (data.section === 'body' && data.column.index === opts.severityCol) {
              const raw = String(data.cell.raw ?? '')
              const key = (Object.keys(SEV_LABEL) as UnifiedSeverity[]).find(
                (k) => SEV_LABEL[k] === raw,
              )
              if (key && data.cell.styles) {
                data.cell.styles.textColor = SEV_COLORS[key]
                data.cell.styles.fontStyle = 'bold'
              }
            }
          },
        }
      : {}),
  })
  const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY
  return (typeof finalY === 'number' ? finalY : opts.startY) + 9
}

function severityTableBody(findings: Array<{ severity: UnifiedSeverity }>): string[][] {
  const counts: Record<UnifiedSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    informational: 0,
  }
  for (const f of findings) counts[f.severity] += 1
  return (Object.keys(SEV_LABEL) as UnifiedSeverity[]).map((k) => [SEV_LABEL[k], String(counts[k])])
}

const DISCLAIMER =
  'This report is generated from automated scans performed by LeakLens and is provided for informational purposes only. ' +
  'It does not constitute a complete security audit, penetration test, or guarantee that the target is free of vulnerabilities. ' +
  'Findings reflect the state of the scanned resources at the time of each scan; always verify remediation with a fresh scan. ' +
  'LeakLens is not liable for decisions made on the basis of this report.'

const SECRET_LIMITATIONS =
  'The Secret Scanner performs static pattern analysis over the content you submit. It cannot execute code, ' +
  'reach runtime configuration, or prove the absence of a secret outside the submitted material. ' +
  'Detection is limited to LeakLens rules; a clean result is not a guarantee that no secret exists.'

const WEBSITE_LIMITATIONS =
  'Website checks are performed from a single vantage point using non-destructive GET requests. ' +
  'Authenticated areas, business-logic flaws, and checks marked “not tested” were not evaluated. ' +
  'Evidence is captured verbatim from responses at scan time.'

const OVERVIEW_LIMITATIONS =
  'This overview aggregates your saved scans. Websites without a scored server-side scan contribute no website component; ' +
  'findings reflect saved rows and your explicit resolution status. Coverage gaps are listed above and should be closed by running more scans.'

// ------------------------------------------------------ secret report --

const MAX_TABLE_ROWS = 500
const MAX_DETAIL_BLOCKS = 40

export async function buildSecretScanPdf(
  meta: PdfMeta,
  scan: SecretReportScan,
  findings: SecretReportFinding[],
): Promise<PdfBuildResult> {
  const { Doc, autoTable } = await loadTools()
  const doc = new Doc({ unit: 'mm', format: 'a4' }) as Doc

  const counts = { critical: 0, high: 0, medium: 0, low: 0 }
  for (const f of findings) counts[f.severity] += 1

  drawCover(doc, {
    title: 'Secret Scan Report',
    subtitle: scan.name,
    rows: [
      ['Report ID', meta.reportId],
      ['Generated', fmtDate(meta.generatedAt)],
      ['Scan date', fmtDate(scan.createdAt)],
      ['Source module', 'Secret Scanner'],
      ['Files scanned', String(scan.filesScanned)],
      ['Findings', String(findings.length)],
      ['Highest severity', scan.severity ? SEV_LABEL[scan.severity] : 'None'],
    ],
  })

  let y = 24
  y = sectionTitle(doc, y, 'Summary')
  y = para(
    doc,
    y,
    `Scan “${scan.name}” analysed ${scan.filesScanned} file${scan.filesScanned === 1 ? '' : 's'} on ${fmtDate(scan.createdAt)} and recorded ${findings.length} potential finding${findings.length === 1 ? '' : 's'}. ` +
      `Severity mix — critical ${counts.critical}, high ${counts.high}, medium ${counts.medium}, low ${counts.low}.`,
    { color: INK },
  )
  y = para(
    doc,
    y,
    'Privacy: every credential value below is shown masked exactly as stored by LeakLens. Raw secret values are never exported in this report.',
    { size: 8.5 },
  )

  y = sectionTitle(doc, y + 4, 'Severity distribution')
  y = runTable(doc, autoTable, {
    head: ['Severity', 'Count'],
    body: severityTableBody(findings.map((f) => ({ severity: f.severity }))),
    startY: y,
    severityCol: 0,
    colWidths: [60, 40],
  })

  y = sectionTitle(doc, y, 'Findings')
  if (findings.length === 0) {
    y = para(doc, y, 'No potential secrets were detected in the submitted material.', { color: INK })
  } else {
    const shown = findings.slice(0, MAX_TABLE_ROWS)
    y = runTable(doc, autoTable, {
      head: ['#', 'Finding', 'Severity', 'Value (masked)', 'Location'],
      body: shown.map((f, i) => [
        String(i + 1),
        f.type,
        SEV_LABEL[f.severity],
        trunc(f.maskedValue, 46),
        f.fileName ? `${f.fileName}${f.lineNumber ? ` · L${f.lineNumber}` : ''}` : '—',
      ]),
      startY: y,
      severityCol: 2,
      colWidths: [8, 34, 22, 66, 48],
    })
    if (findings.length > shown.length) {
      y = para(doc, y, `…and ${findings.length - shown.length} more findings (not listed individually).`, {
        size: 8,
      })
    }
  }

  y = sectionTitle(doc, y + 4, 'Remediation recommendations')
  const seenTypes = new Set<string>()
  let blocks = 0
  for (const f of findings) {
    if (seenTypes.has(f.type)) continue
    seenTypes.add(f.type)
    const text = ruleTextFor(f.type)?.remediation
    if (!text) continue
    if (blocks >= 15) break
    blocks += 1
    y = ensureSpace(doc, y, 26)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9)
    doc.setTextColor(...INK)
    doc.text(sanitizePdfText(f.type), MARGIN, y)
    y += 5
    y = bullet(doc, y, text)
  }
  if (blocks === 0) {
    y = para(doc, y, 'No findings to remediate.', { color: INK })
  }

  y = sectionTitle(doc, y + 4, 'Scan limitations')
  y = para(doc, y, SECRET_LIMITATIONS)

  y = sectionTitle(doc, y + 2, 'Disclaimer')
  y = para(doc, y, DISCLAIMER, { size: 8 })

  drawFooters(doc, meta.reportId)

  const bytes = new Uint8Array(doc.output('arraybuffer'))
  return {
    bytes,
    filename: reportFilename('secret-scan', scan.name, meta.reportId),
    reportId: meta.reportId,
    generatedAt: meta.generatedAt,
  }
}

// ----------------------------------------------------- website report --

export async function buildWebsiteScanPdf(
  meta: PdfMeta,
  scan: WebsiteReportScanMeta,
  view: ReportView,
): Promise<PdfBuildResult> {
  const { Doc, autoTable } = await loadTools()
  const doc = new Doc({ unit: 'mm', format: 'a4' }) as Doc

  drawCover(doc, {
    title: 'Website Security Report',
    subtitle: scan.domain,
    rows: [
      ['Report ID', meta.reportId],
      ['Generated', fmtDate(meta.generatedAt)],
      ['Scan date', fmtDate(scan.createdAt)],
      ['Source module', 'Website Security'],
      ['Target', scan.url],
      ['Scan mode', scan.mode === 'server' ? 'Server-side scanner' : 'Browser-limited fallback'],
      [
        'Posture score',
        view.posture ? `${view.posture.total} / 100` : 'Not scored (browser-limited mode)',
      ],
    ],
  })

  let y = 24
  y = sectionTitle(doc, y, 'Summary')
  y = para(
    doc,
    y,
    `Checks — ${view.summary.total} total: ${view.summary.passed} passed, ${view.summary.warnings} warnings, ${view.summary.failed} failed, ` +
      `${view.summary.info} informational, ${view.summary.notTested} not tested. Open issues on this scan: ${view.summary.warnings + view.summary.failed}.`,
    { color: INK },
  )

  if (view.posture) {
    y = sectionTitle(doc, y + 3, 'Security posture score')
    y = para(doc, y, `${view.posture.total} / 100`, { size: 20, bold: true, color: BRAND })
    y = para(doc, y, `Methodology: ${SCORE_METHODOLOGY}`, { size: 8 })
    y = sectionTitle(doc, y + 2, 'Category scores')
    y = runTable(doc, autoTable, {
      head: ['Category', 'Score', 'Pass', 'Warn', 'Fail', 'Not tested'],
      body: view.posture.categories.map((c) => [
        c.label,
        c.score === null ? 'n/a' : `${c.score}`,
        String(c.passed),
        String(c.warned),
        String(c.failed),
        String(c.notTested),
      ]),
      startY: y,
      colWidths: [52, 20, 18, 18, 18, 32],
    })
  } else {
    y = para(
      doc,
      y,
      'No posture score: this scan ran in browser-limited mode, which covers only transport and DNS checks. A score over that subset would be misleading.',
    )
  }

  y = sectionTitle(doc, y + 3, 'Severity distribution')
  y = runTable(doc, autoTable, {
    head: ['Severity', 'Count'],
    body: severityTableBody(
      view.findings
        .filter((f) => f.status === 'fail' || f.status === 'warn')
        .map((f) => ({ severity: (f.severity ?? (f.status === 'fail' ? 'medium' : 'low')) as UnifiedSeverity })),
    ),
    startY: y,
    severityCol: 0,
    colWidths: [60, 40],
  })

  y = sectionTitle(doc, y, 'All checks')
  const shown = view.findings.slice(0, MAX_TABLE_ROWS)
  y = runTable(doc, autoTable, {
    head: ['#', 'Check', 'Status', 'Severity', 'Evidence'],
    body: shown.map((f, i) => [
      String(i + 1),
      f.title,
      f.status === 'not_tested' ? 'not tested' : f.status,
      f.severity ? SEV_LABEL[f.severity] : '—',
      trunc(f.evidence, 90),
    ]),
    startY: y,
    severityCol: 3,
    colWidths: [8, 40, 20, 22, 88],
  })
  if (view.findings.length > shown.length) {
    y = para(doc, y, `…and ${view.findings.length - shown.length} more checks (not listed individually).`, {
      size: 8,
    })
  }

  const issues = view.findings.filter((f) => f.status === 'fail' || f.status === 'warn')
  y = sectionTitle(doc, y + 4, 'Detailed findings & remediation')
  if (issues.length === 0) {
    y = para(doc, y, 'No failed or warning checks on this scan.', { color: INK })
  }
  let detailCount = 0
  for (const f of issues) {
    if (detailCount >= MAX_DETAIL_BLOCKS) break
    detailCount += 1
    y = ensureSpace(doc, y, 34)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9.5)
    doc.setTextColor(...INK)
    doc.text(
      sanitizePdfText(
        `${f.title}${f.severity ? ` — ${SEV_LABEL[f.severity]}` : ''}${f.kind ? ` (${f.kind})` : ''}`,
      ),
      MARGIN,
      y,
    )
    y += 5.5
    y = bullet(doc, y, `Evidence: ${f.evidence || '—'}`, { size: 8.5 })
    if (f.why) y = bullet(doc, y, `Why it matters: ${f.why}`, { size: 8.5 })
    if (f.remediation) y = bullet(doc, y, `Remediation: ${f.remediation}`, { size: 8.5 })
    y += 3
  }
  if (issues.length > detailCount) {
    y = para(doc, y, `…and ${issues.length - detailCount} more issues — see the checks table above.`, {
      size: 8,
    })
  }

  if (view.notTested.length > 0) {
    y = sectionTitle(doc, y + 3, 'Not tested')
    for (const item of view.notTested.slice(0, 20)) y = bullet(doc, y, item, { size: 8.5 })
    if (view.notTested.length > 20) {
      y = para(doc, y, `…and ${view.notTested.length - 20} more items not tested on this scan.`, { size: 8 })
    }
  }

  y = sectionTitle(doc, y + 3, 'Scan limitations')
  y = para(doc, y, WEBSITE_LIMITATIONS)

  y = sectionTitle(doc, y + 2, 'Disclaimer')
  y = para(doc, y, DISCLAIMER, { size: 8 })

  drawFooters(doc, meta.reportId)

  const bytes = new Uint8Array(doc.output('arraybuffer'))
  return {
    bytes,
    filename: reportFilename('website-security', scan.domain, meta.reportId),
    reportId: meta.reportId,
    generatedAt: meta.generatedAt,
  }
}

// ---------------------------------------------------- overview report --

export async function buildOverviewPdf(
  meta: PdfMeta,
  overview: SecurityOverview,
): Promise<PdfBuildResult> {
  const { Doc, autoTable } = await loadTools()
  const doc = new Doc({ unit: 'mm', format: 'a4' }) as Doc
  const { stats, score, trends } = overview

  drawCover(doc, {
    title: 'Security Overview Report',
    subtitle: 'Combined posture across both LeakLens scanners',
    rows: [
      ['Report ID', meta.reportId],
      ['Generated', fmtDate(meta.generatedAt)],
      ['Source module', 'Combined overview'],
      ['Security score', score.value === null ? 'Unavailable (no scan data)' : `${score.value} / 100`],
      ['Verified websites', String(stats.verifiedSites)],
      ['Secret scans', String(stats.secretScans)],
      ['Website scans', String(stats.websiteScans)],
      ['Open findings', String(stats.openFindings)],
      ['Resolved findings', String(stats.resolvedFindings)],
    ],
  })

  let y = 24
  y = sectionTitle(doc, y, 'Security score')
  if (score.value === null) {
    y = para(
      doc,
      y,
      'Unavailable — no scans have been recorded yet, so no score can be calculated. This is deliberately different from a score of 0.',
      { color: INK },
    )
  } else {
    y = para(doc, y, `${score.value} / 100`, { size: 20, bold: true, color: BRAND })
    const parts: string[] = []
    if (score.websiteComponent !== null) parts.push(`website checks ${score.websiteComponent}`)
    if (score.secretComponent !== null) parts.push(`secret exposure ${score.secretComponent}`)
    if (parts.length > 0) y = para(doc, y, `Components: ${parts.join(' · ')}.`, { color: INK })
    if (score.uncoveredSites > 0) {
      y = para(
        doc,
        y,
        `${score.uncoveredSites} verified site${score.uncoveredSites === 1 ? '' : 's'} had no applicable checks on the latest scan and contribute nothing to the score — run a server-side scan to cover ${score.uncoveredSites === 1 ? 'it' : 'them'}.`,
      )
    }
  }
  y = para(doc, y, `Methodology: ${SECURITY_SCORE_METHODOLOGY}`, { size: 8 })

  y = sectionTitle(doc, y + 4, 'Findings summary')
  y = runTable(doc, autoTable, {
    head: ['Metric', 'Value'],
    body: [
      ['Verified websites', String(stats.verifiedSites)],
      ['Total secret scans', String(stats.secretScans)],
      ['Total website scans', String(stats.websiteScans)],
      ['Open findings', String(stats.openFindings)],
      ['Critical open findings', String(stats.criticalFindings)],
      ['Resolved findings', String(stats.resolvedFindings)],
    ],
    startY: y,
    colWidths: [90, 40],
  })

  y = sectionTitle(doc, y, 'Severity distribution (open findings)')
  const open = overview.findings.filter((f) => f.status === 'open')
  y = runTable(doc, autoTable, {
    head: ['Severity', 'Count'],
    body: severityTableBody(open),
    startY: y,
    severityCol: 0,
    colWidths: [60, 40],
  })

  y = sectionTitle(doc, y, 'Open findings')
  if (open.length === 0) {
    y = para(doc, y, 'No open findings — nothing requires remediation right now.', { color: INK })
  } else {
    const rows = open.slice(0, MAX_TABLE_ROWS)
    y = runTable(doc, autoTable, {
      head: ['#', 'Finding', 'Source', 'Severity', 'Resource', 'Discovered'],
      body: rows.map((f, i) => [
        String(i + 1),
        trunc(f.title, 40),
        f.source === 'secret' ? 'Secret Scanner' : 'Website Security',
        SEV_LABEL[f.severity],
        trunc(f.resource, 28),
        fmtDate(f.discoveredAt),
      ]),
      startY: y,
      severityCol: 3,
      colWidths: [8, 46, 30, 22, 34, 38],
    })
    if (open.length > rows.length) {
      y = para(doc, y, `…and ${open.length - rows.length} more open findings (not listed individually).`, {
        size: 8,
      })
    }
  }

  y = sectionTitle(doc, y + 4, 'Remediation highlights')
  let highlights = 0
  for (const f of open) {
    if (highlights >= MAX_DETAIL_BLOCKS) break
    const remediation =
      f.source === 'secret' ? (ruleTextFor(f.title)?.remediation ?? null) : f.remediation
    if (!remediation) continue
    highlights += 1
    y = ensureSpace(doc, y, 20)
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9)
    doc.setTextColor(...INK)
    doc.text(sanitizePdfText(`${f.title} (${f.resource})`), MARGIN, y)
    y += 5
    y = bullet(doc, y, remediation, { size: 8.5 })
  }
  if (highlights === 0) {
    y = para(doc, y, 'No open findings with recorded remediation guidance.', { color: INK })
  }

  y = sectionTitle(doc, y + 3, 'Trends observed')
  const totalDiscovered = trends.discovered.reduce((s, d) => s + d.count, 0)
  const totalResolved = trends.resolved.reduce((s, d) => s + d.count, 0)
  y = para(
    doc,
    y,
    `Over the last ${trends.discovered.length} days: ${totalDiscovered} finding${totalDiscovered === 1 ? '' : 's'} first discovered, ${totalResolved} resolution event${totalResolved === 1 ? '' : 's'} recorded. ` +
      `Website posture scores recorded: ${trends.score.length}.`,
    { color: INK },
  )

  y = sectionTitle(doc, y + 3, 'Scan limitations')
  y = para(doc, y, OVERVIEW_LIMITATIONS)

  y = sectionTitle(doc, y + 2, 'Disclaimer')
  y = para(doc, y, DISCLAIMER, { size: 8 })

  drawFooters(doc, meta.reportId)

  const bytes = new Uint8Array(doc.output('arraybuffer'))
  return {
    bytes,
    filename: reportFilename('security-overview', new Date(meta.generatedAt).toISOString().slice(0, 10), meta.reportId),
    reportId: meta.reportId,
    generatedAt: meta.generatedAt,
  }
}

// ------------------------------------------------------------ download --

function reportFilename(kind: string, label: string, reportId: string): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return `leaklens-${kind}${slug ? `-${slug}` : ''}-${reportId}.pdf`
}

/**
 * Trigger a browser download of the generated PDF. THROWS when the
 * environment cannot produce a download (callers must not report success
 * unless this returns).
 */
export function downloadPdf(bytes: Uint8Array, filename: string): void {
  if (typeof document === 'undefined') {
    throw new Error('Downloads are not available outside a browser.')
  }
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('This browser cannot create PDF download links.')
  }
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  try {
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.rel = 'noopener'
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    a.remove()
  } catch (e) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      /* ignore */
    }
    throw e instanceof Error ? e : new Error('PDF download failed.')
  }
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url)
    } catch {
      /* ignore */
    }
  }, 5_000)
}

/** Report type labels used by the UI. */
export const REPORT_TYPE_LABEL: Record<ReportType, string> = {
  secret: 'Secret Scan Report',
  website: 'Website Security Report',
  overview: 'Combined Security Overview',
}
