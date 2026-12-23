import { describe, expect, it } from 'vitest'
import {
  buildUnifiedFindings,
  secretFindingKey,
  websiteFindingKey,
  type FindingStateRow,
  type SecretFindingRow,
  type SecretScanRow,
  type UnifiedFinding,
  type WebsiteFindingRow,
  type WebsiteScanRef,
} from './findings'

const scan = (id: string, name: string, created_at: string): SecretScanRow => ({ id, name, created_at })
const wscan = (id: string, domain: string, created_at: string): WebsiteScanRef => ({
  id,
  domain,
  url: `https://${domain}/`,
  created_at,
})

function secretRow(partial: Partial<SecretFindingRow>): SecretFindingRow {
  return {
    id: 'sf-1',
    scan_id: 's1',
    type: 'AWS Access Key ID',
    masked_value: 'AKIA••••••••3F2',
    file_name: 'config/aws.ts',
    line_number: 42,
    severity: 'high',
    created_at: '2026-12-01T10:00:00.000Z',
    ...partial,
  }
}

function websiteRow(partial: Partial<WebsiteFindingRow>): WebsiteFindingRow {
  return {
    id: 'wf-1',
    website_scan_id: 'w1',
    check_id: 'csp',
    title: 'Content-Security-Policy',
    status: 'fail',
    severity: 'medium',
    detail: 'Header absent',
    remediation: 'Add a CSP',
    created_at: '2026-12-01T10:00:00.000Z',
    category: 'headers',
    kind: 'confirmed',
    evidence: 'Header "content-security-policy" absent.',
    why_it_matters: 'A CSP limits which resources can load.',
    doc_url: null,
    affected: 'https://a.test/',
    ...partial,
  }
}

const baseInput = {
  secretScans: [] as SecretScanRow[],
  secretRows: [] as SecretFindingRow[],
  websiteScans: [] as WebsiteScanRef[],
  websiteRows: [] as WebsiteFindingRow[],
  states: [] as FindingStateRow[],
}

function state(partial: Partial<FindingStateRow>): FindingStateRow {
  return {
    id: 'st-1',
    source: 'secret',
    finding_key: 'k',
    status: 'resolved',
    notes: null,
    history: [{ at: '2026-12-02T10:00:00.000Z', action: 'resolved' }],
    created_at: '2026-12-02T10:00:00.000Z',
    updated_at: '2026-12-02T10:00:00.000Z',
    ...partial,
  }
}

describe('finding keys', () => {
  it('are stable and collision-free', () => {
    expect(secretFindingKey('T', 'v', 'f')).toBe(secretFindingKey('T', 'v', 'f'))
    expect(secretFindingKey('T', 'v', 'f')).not.toBe(secretFindingKey('T', 'v', null))
    expect(websiteFindingKey('a.test', 'csp')).not.toBe(websiteFindingKey('b.test', 'csp'))
    expect(secretFindingKey('T', 'a|b', 'f')).not.toBe(secretFindingKey('T|a', 'b', 'f'))
  })
})

describe('buildUnifiedFindings', () => {
  it('groups duplicate secret findings across scans into one issue', () => {
    const out = buildUnifiedFindings({
      ...baseInput,
      secretScans: [
        scan('s1', 'first-scan', '2026-12-01T10:00:00.000Z'),
        scan('s2', 'second-scan', '2026-12-05T10:00:00.000Z'),
      ],
      secretRows: [
        secretRow({ scan_id: 's1', created_at: '2026-12-01T10:00:00.000Z' }),
        secretRow({ id: 'sf-2', scan_id: 's2', created_at: '2026-12-05T10:00:00.000Z' }),
        secretRow({ id: 'sf-3', scan_id: 's2', type: 'Slack Token', created_at: '2026-12-05T10:01:00.000Z' }),
      ],
    })
    expect(out).toHaveLength(2)
    const grouped = out.find((f) => f.title === 'AWS Access Key ID')!
    expect(grouped.occurrences).toBe(2)
    expect(grouped.discoveredAt).toBe('2026-12-01T10:00:00.000Z') // first seen
    expect(grouped.lastSeenAt).toBe('2026-12-05T10:00:00.000Z') // latest
    expect(grouped.scanId).toBe('s2') // report reference = latest scan
    expect(grouped.scanLabel).toBe('second-scan')
    expect(grouped.source).toBe('secret')
    expect(grouped.status).toBe('open')
  })

  it('includes website fail/warn/info rows but never pass or not_tested', () => {
    const out = buildUnifiedFindings({
      ...baseInput,
      websiteScans: [wscan('w1', 'a.test', '2026-12-01T10:00:00.000Z')],
      websiteRows: [
        websiteRow({ check_id: 'csp', status: 'fail' }),
        websiteRow({ id: 'wf-2', check_id: 'hsts', status: 'warn', severity: 'low' }),
        websiteRow({ id: 'wf-3', check_id: 'server', status: 'info', severity: null }),
        websiteRow({ id: 'wf-4', check_id: 'spf', status: 'pass', severity: null }),
        websiteRow({ id: 'wf-5', check_id: 'dkim', status: 'not_tested', severity: null }),
      ],
    })
    expect(out.map((f) => f.key)).toHaveLength(3)
    expect(out.map((f) => f.title)).toContain('Content-Security-Policy')
    expect(out.find((f) => f.title === 'server' || f.checkStatus === 'info')?.severity).toBe(
      'informational',
    )
    expect(out.some((f) => f.title === 'SPF configuration')).toBe(false)
  })

  it('keeps the same check on different domains as separate findings', () => {
    const out = buildUnifiedFindings({
      ...baseInput,
      websiteScans: [
        wscan('w1', 'a.test', '2026-12-01T10:00:00.000Z'),
        wscan('w2', 'b.test', '2026-12-02T10:00:00.000Z'),
      ],
      websiteRows: [
        websiteRow({ website_scan_id: 'w1' }),
        websiteRow({ id: 'wf-2', website_scan_id: 'w2' }),
      ],
    })
    expect(out).toHaveLength(2)
    expect(new Set(out.map((f) => f.resource))).toEqual(new Set(['a.test', 'b.test']))
  })

  it('maps website severity defaults (fail→medium, warn→low, info→informational)', () => {
    const out = buildUnifiedFindings({
      ...baseInput,
      websiteScans: [wscan('w1', 'a.test', '2026-12-01T10:00:00.000Z')],
      websiteRows: [
        websiteRow({ check_id: 'x', status: 'fail', severity: null }),
        websiteRow({ id: 'wf-2', check_id: 'y', status: 'warn', severity: null }),
        websiteRow({ id: 'wf-3', check_id: 'z', status: 'info', severity: null }),
      ],
    })
    const byTitle = new Map(out.map((f) => [f.checkStatus, f.severity]))
    expect(byTitle.get('fail')).toBe('medium')
    expect(byTitle.get('warn')).toBe('low')
    expect(byTitle.get('info')).toBe('informational')
  })

  it('applies the status overlay without touching original rows', () => {
    const key = secretFindingKey('AWS Access Key ID', 'AKIA••••••••3F2', 'config/aws.ts')
    const out = buildUnifiedFindings({
      ...baseInput,
      secretScans: [scan('s1', 'scan', '2026-12-01T10:00:00.000Z')],
      secretRows: [secretRow({})],
      states: [
        state({ finding_key: key, source: 'secret', status: 'resolved', notes: 'rotated' }),
      ],
    })
    expect(out).toHaveLength(1)
    expect(out[0].status).toBe('resolved')
    expect(out[0].notes).toBe('rotated')
    expect(out[0].history).toHaveLength(1)
    expect(out[0].updatedAt).toBe('2026-12-02T10:00:00.000Z')
  })

  it('uses the latest occurrence severity for website issues', () => {
    const out = buildUnifiedFindings({
      ...baseInput,
      websiteScans: [
        wscan('w1', 'a.test', '2026-12-01T10:00:00.000Z'),
        wscan('w2', 'a.test', '2026-12-05T10:00:00.000Z'),
      ],
      websiteRows: [
        websiteRow({ website_scan_id: 'w1', created_at: '2026-12-01T10:00:00.000Z', severity: 'critical' }),
        websiteRow({
          id: 'wf-2',
          website_scan_id: 'w2',
          created_at: '2026-12-05T10:00:00.000Z',
          severity: 'low',
        }),
      ],
    })
    expect(out).toHaveLength(1)
    expect(out[0].severity).toBe('low')
    expect(out[0].discoveredAt).toBe('2026-12-01T10:00:00.000Z')
    expect(out[0].occurrences).toBe(2)
  })

  it('never fabricates evidence for rows without it', () => {
    const out = buildUnifiedFindings({
      ...baseInput,
      websiteScans: [wscan('w1', 'a.test', '2026-12-01T10:00:00.000Z')],
      websiteRows: [websiteRow({ evidence: null, detail: null, affected: null })],
    })
    expect(out[0].evidence).toBe('—')
    expect(out[0].url).toBe('https://a.test/')
  })

  it('sorts newest discoveries first', () => {
    const out = buildUnifiedFindings({
      ...baseInput,
      secretScans: [scan('s1', 's', '2026-12-01T10:00:00.000Z')],
      secretRows: [
        secretRow({ id: 'a', created_at: '2026-12-01T10:00:00.000Z', type: 'Older' }),
        secretRow({ id: 'b', created_at: '2026-12-06T10:00:00.000Z', type: 'Newer' }),
      ],
    })
    expect(out.map((f) => f.title)).toEqual(['Newer', 'Older'])
  })

  it('keeps website evidence, why, and remediation from the latest row', () => {
    const out = buildUnifiedFindings({
      ...baseInput,
      websiteScans: [
        wscan('w1', 'a.test', '2026-12-01T10:00:00.000Z'),
        wscan('w2', 'a.test', '2026-12-05T10:00:00.000Z'),
      ],
      websiteRows: [
        websiteRow({ website_scan_id: 'w1', evidence: 'old evidence' }),
        websiteRow({
          id: 'wf-2',
          website_scan_id: 'w2',
          evidence: 'fresh evidence',
          why_it_matters: 'why text',
          remediation: 'fix text',
        }),
      ],
    })
    expect(out[0].evidence).toBe('fresh evidence')
    expect(out[0].explanation).toBe('why text')
    expect(out[0].remediation).toBe('fix text')
  })

  it('ignores orphan rows whose parent scan is missing', () => {
    const out = buildUnifiedFindings({
      ...baseInput,
      secretRows: [secretRow({ scan_id: 'ghost' })],
      websiteRows: [websiteRow({ website_scan_id: 'ghost' })],
    })
    expect(out).toEqual([])
  })
})
