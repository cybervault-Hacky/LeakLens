// @vitest-environment jsdom
/**
 * PDF report generation tests: real jsPDF documents built from provided
 * data, secret masking, sanitisation, download semantics (success only
 * when the browser can actually produce the file).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildOverviewPdf,
  buildSecretScanPdf,
  buildWebsiteScanPdf,
  createReportMeta,
  downloadPdf,
  sanitizePdfText,
  REPORT_TYPE_LABEL,
} from './pdfReport'
import type { SecurityOverview } from './securityOverview'
import type { ReportView } from './websiteReport'

/** Decode bytes as latin1 without Node's Buffer (typecheck-safe). */
function asText(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i])
  return out
}

/**
 * Extract every literal string from the PDF content streams, unescape PDF
 * escapes, and drop whitespace so assertions survive line wrapping and
 * escaped parentheses.
 */
function extracted(bytes: Uint8Array): string {
  const raw = asText(bytes)
  const parts: string[] = []
  const re = /\((?:\\.|[^\\()])*\)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw)) !== null) {
    parts.push(m[0].slice(1, -1).replace(/\\([()\\])/g, '$1'))
  }
  return parts.join('')
}

/** True when the PDF contains `needle`, tolerant of wrapping/escapes. */
function has(bytes: Uint8Array, needle: string): boolean {
  const flat = (s: string) => s.replace(/\s+/g, '')
  return flat(extracted(bytes)).includes(flat(needle))
}

const META = { reportId: 'LL-20261222-TEST', generatedAt: '2026-12-22T10:00:00.000Z' }

describe('createReportMeta', () => {
  it('formats report IDs as LL-YYYYMMDD-XXXX', () => {
    const meta = createReportMeta(new Date('2026-03-04T12:00:00Z'))
    expect(meta.reportId).toMatch(/^LL-20260304-[0-9A-F]{4}$/)
    expect(meta.generatedAt).toBe('2026-03-04T12:00:00.000Z')
    expect(createReportMeta().reportId).not.toBe(createReportMeta().reportId)
  })
})

describe('sanitizePdfText', () => {
  it('maps arrows/dashes and strips control characters', () => {
    expect(sanitizePdfText('a → b')).toBe('a -> b')
    expect(sanitizePdfText('x — y')).toBe('x - y')
    expect(sanitizePdfText('“quoted” ’tis')).toBe('"quoted" \'tis')
    expect(sanitizePdfText('bell\u0007end')).toBe('bellend')
  })
})

describe('buildSecretScanPdf', () => {
  const scan = {
    name: 'api-gateway-service',
    createdAt: '2026-12-20T09:00:00.000Z',
    filesScanned: 48,
    findingsCount: 2,
    severity: 'high' as const,
  }
  const findings = [
    {
      type: 'AWS Access Key ID',
      maskedValue: 'AKIA••••••••3F2',
      fileName: 'config/aws.ts',
      lineNumber: 42,
      severity: 'high' as const,
    },
    {
      type: 'Slack Token',
      maskedValue: 'xoxb-••••••••',
      fileName: null,
      lineNumber: null,
      severity: 'medium' as const,
    },
  ]

  it('produces a real PDF containing the report identity and masked data', async () => {
    const built = await buildSecretScanPdf(META, scan, findings)
    expect(built.bytes.slice(0, 5)).toEqual(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])) // %PDF-
    expect(has(built.bytes, 'Secret Scan Report')).toBe(true)
    expect(has(built.bytes, 'LL-20261222-TEST')).toBe(true)
    expect(has(built.bytes, 'api-gateway-service')).toBe(true)
    expect(has(built.bytes, 'AWS Access Key ID')).toBe(true)
    // Masked values are exported verbatim; raw values never are.
    expect(has(built.bytes, 'AKIA')).toBe(true)
    expect(asText(built.bytes)).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(built.filename).toContain('leaklens-secret-scan')
    expect(built.filename.endsWith('.pdf')).toBe(true)
    expect(built.reportId).toBe(META.reportId)
  })

  it('includes remediation guidance, limitations, disclaimer, and page numbers', async () => {
    const built = await buildSecretScanPdf(META, scan, findings)
    expect(has(built.bytes, 'Remediation recommendations')).toBe(true)
    expect(has(built.bytes, 'Rotate the key immediately')).toBe(true)
    expect(has(built.bytes, 'Disclaimer')).toBe(true)
    expect(has(built.bytes, 'does not constitute a complete security audit')).toBe(true)
    expect(has(built.bytes, 'Scan limitations')).toBe(true)
    expect(has(built.bytes, 'Page 1 of')).toBe(true)
  })

  it('handles a clean scan honestly (no findings)', async () => {
    const built = await buildSecretScanPdf(
      META,
      { ...scan, findingsCount: 0, severity: null },
      [],
    )
    expect(has(built.bytes, 'No potential secrets were detected')).toBe(true)
    expect(has(built.bytes, 'None')).toBe(true)
  })
})

describe('buildWebsiteScanPdf', () => {
  const scan = {
    domain: 'example.test',
    url: 'https://example.test/',
    createdAt: '2026-12-21T09:00:00.000Z',
    score: 75,
    mode: 'server',
    passed: 4,
    warnings: 2,
    failed: 1,
  }
  const view: ReportView = {
    url: 'https://example.test/',
    domain: 'example.test',
    scannedAt: '2026-12-21T09:00:00.000Z',
    durationMs: 1200,
    mode: 'server',
    posture: {
      total: 75,
      categories: [
        {
          category: 'ssl',
          label: 'SSL/TLS',
          score: 100,
          applicable: 2,
          passed: 2,
          warned: 0,
          failed: 0,
          info: 0,
          notTested: 0,
        },
      ],
    },
    summary: { passed: 4, warnings: 2, failed: 1, info: 1, notTested: 1, total: 9 },
    findings: [
      {
        id: 'csp',
        category: 'headers',
        title: 'Content-Security-Policy',
        status: 'fail',
        severity: 'medium',
        kind: 'confirmed',
        evidence: 'Header "content-security-policy" absent from the response (HTTP 200).',
        why: 'A CSP limits which resources can load.',
        remediation: "Start with a restrictive policy, e.g. default-src 'self'.",
        docUrl: null,
        affected: 'https://example.test/',
      },
      {
        id: 'dkim',
        category: 'dns',
        title: 'DKIM records',
        status: 'not_tested',
        severity: null,
        kind: 'informational',
        evidence: 'No DKIM selectors were provided for this scan.',
        why: null,
        remediation: null,
        docUrl: null,
        affected: 'example.test',
      },
    ],
    notTested: ['DKIM (no selectors provided)'],
  }

  it('includes the score, methodology, evidence, and not-tested list', async () => {
    const built = await buildWebsiteScanPdf(META, scan, view)
    expect(has(built.bytes, 'Website Security Report')).toBe(true)
    expect(has(built.bytes, 'example.test')).toBe(true)
    expect(has(built.bytes, '75 / 100')).toBe(true)
    expect(has(built.bytes, 'Methodology:')).toBe(true)
    expect(has(built.bytes, 'weighted average')).toBe(true)
    expect(has(built.bytes, 'Content-Security-Policy')).toBe(true)
    expect(has(built.bytes, 'Not tested')).toBe(true)
    expect(has(built.bytes, 'DKIM (no selectors provided)')).toBe(true)
    expect(built.filename).toContain('website-security')
  })

  it('is honest about unscored browser-mode scans', async () => {
    const built = await buildWebsiteScanPdf(
      META,
      { ...scan, score: null, mode: 'browser' },
      { ...view, posture: null },
    )
    expect(has(built.bytes, 'Not scored (browser-limited mode)')).toBe(true)
    expect(has(built.bytes, 'Browser-limited fallback')).toBe(true)
  })
})

describe('buildOverviewPdf', () => {
  const overview: SecurityOverview = {
    stats: {
      verifiedSites: 2,
      secretScans: 5,
      websiteScans: 7,
      openFindings: 4,
      criticalFindings: 1,
      resolvedFindings: 3,
    },
    score: {
      value: 84,
      websiteComponent: 80,
      secretComponent: 88,
      included: ['website', 'secret'],
      uncoveredSites: 1,
    },
    trends: {
      score: [{ at: '2026-12-20T09:00:00.000Z', score: 80 }],
      discovered: [{ date: '2026-12-22', count: 2 }],
      resolved: [{ date: '2026-12-22', count: 1 }],
      severity: { critical: 1, high: 1, medium: 1, low: 1, informational: 0 },
    },
    activity: {
      secretScans: [],
      websiteScans: [],
      newFindings: [],
      resolvedFindings: [],
    },
    findings: [
      {
        key: 'k',
        id: 'k',
        source: 'website',
        title: 'Content-Security-Policy',
        severity: 'medium',
        resource: 'example.test',
        status: 'open',
        notes: null,
        history: [],
        discoveredAt: '2026-12-20T09:00:00.000Z',
        lastSeenAt: '2026-12-21T09:00:00.000Z',
        occurrences: 2,
        scanId: 'w1',
        scanLabel: 'https://example.test/',
        evidence: 'Header absent.',
        maskedValue: null,
        file: null,
        lineNumber: null,
        domain: 'example.test',
        url: 'https://example.test/',
        checkStatus: 'fail',
        kind: 'confirmed',
        explanation: 'A CSP limits which resources can load.',
        remediation: 'Add a CSP.',
        docUrl: null,
        updatedAt: null,
      },
    ],
  }

  it('contains statistics, score methodology, findings, and disclaimer', async () => {
    const built = await buildOverviewPdf(META, overview)
    expect(has(built.bytes, 'Security Overview Report')).toBe(true)
    expect(has(built.bytes, 'LL-20261222-TEST')).toBe(true)
    expect(has(built.bytes, '84 / 100')).toBe(true)
    expect(has(built.bytes, 'Methodology:')).toBe(true)
    expect(has(built.bytes, 'Score is a weighted average')).toBe(true)
    expect(has(built.bytes, 'Open findings')).toBe(true)
    expect(has(built.bytes, 'Content-Security-Policy')).toBe(true)
    expect(has(built.bytes, 'example.test')).toBe(true)
    expect(has(built.bytes, 'Disclaimer')).toBe(true)
    expect(has(built.bytes, 'Page 1 of')).toBe(true)
    expect(built.filename).toContain('security-overview')
  })

  it('reports an unavailable score as unavailable, never as zero', async () => {
    const empty: SecurityOverview = {
      ...overview,
      stats: {
        verifiedSites: 0,
        secretScans: 0,
        websiteScans: 0,
        openFindings: 0,
        criticalFindings: 0,
        resolvedFindings: 0,
      },
      score: {
        value: null,
        websiteComponent: null,
        secretComponent: null,
        included: [],
        uncoveredSites: 0,
      },
      findings: [],
    }
    const built = await buildOverviewPdf(META, empty)
    expect(has(built.bytes, 'Unavailable (no scan data)')).toBe(true)
    expect(has(built.bytes, 'deliberately different from a score of 0')).toBe(true)
  })
})

describe('downloadPdf', () => {
  let createObjectURL: ReturnType<typeof vi.fn>
  let revokeObjectURL: ReturnType<typeof vi.fn>

  beforeEach(() => {
    createObjectURL = vi.fn(() => 'blob:mock-url')
    revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(Object.create(URL), { createObjectURL, revokeObjectURL }))
    // jsdom anchors must not attempt real navigation.
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('creates an object URL and clicks a download anchor', () => {
    downloadPdf(new Uint8Array([0x25, 0x50, 0x44, 0x46]), 'leaklens-test.pdf')
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    // The anchor cleans up after itself — nothing left in the DOM.
    expect(document.body.querySelector('a')).toBeNull()
  })

  it('throws when the browser cannot create download links (no fake success)', () => {
    vi.stubGlobal(
      'URL',
      Object.assign(Object.create(URL), { createObjectURL: undefined, revokeObjectURL }),
    )
    expect(() => downloadPdf(new Uint8Array([1]), 'x.pdf')).toThrow(
      /cannot create PDF download links/,
    )
  })

  it('propagates anchor failures instead of reporting success', () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('blocked by policy')
    })
    expect(() => downloadPdf(new Uint8Array([1]), 'x.pdf')).toThrow(/blocked by policy/)
  })
})

describe('REPORT_TYPE_LABEL', () => {
  it('labels all three report types', () => {
    expect(REPORT_TYPE_LABEL.secret).toBe('Secret Scan Report')
    expect(REPORT_TYPE_LABEL.website).toBe('Website Security Report')
    expect(REPORT_TYPE_LABEL.overview).toBe('Combined Security Overview')
  })
})
