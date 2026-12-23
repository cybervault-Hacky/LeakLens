import { describe, expect, it } from 'vitest'
import { computeSecurityScore, SECURITY_SCORE_METHODOLOGY } from './securityOverview'

describe('computeSecurityScore', () => {
  it('is unavailable (null — not 0) when there is no data at all', () => {
    const result = computeSecurityScore({
      hasSecretScans: false,
      openSecretSeverities: [],
      sites: [],
      verifiedSiteCount: 0,
    })
    expect(result.value).toBeNull()
    expect(result.websiteComponent).toBeNull()
    expect(result.secretComponent).toBeNull()
    expect(result.included).toEqual([])
  })

  it('averages both components when both have data', () => {
    // Website: one site, 8 pass + 2 fail → 80. Secret: one high open (−5) → 95.
    const result = computeSecurityScore({
      hasSecretScans: true,
      openSecretSeverities: ['high'],
      sites: [{ domain: 'a.test', passed: 8, warnings: 0, failed: 2, resolvedWarn: 0, resolvedFail: 0 }],
      verifiedSiteCount: 1,
    })
    expect(result.websiteComponent).toBe(80)
    expect(result.secretComponent).toBe(95)
    expect(result.value).toBe(88) // round((80 + 95) / 2)
    expect(result.included).toEqual(['website', 'secret'])
  })

  it('uses only the available component and renormalises', () => {
    const websiteOnly = computeSecurityScore({
      hasSecretScans: false,
      openSecretSeverities: [],
      sites: [{ domain: 'a.test', passed: 3, warnings: 1, failed: 0, resolvedWarn: 0, resolvedFail: 0 }],
      verifiedSiteCount: 1,
    })
    // 100 × (3 + 0.5) / 4 = 87.5 → 88
    expect(websiteOnly.value).toBe(88)
    expect(websiteOnly.included).toEqual(['website'])

    const secretOnly = computeSecurityScore({
      hasSecretScans: true,
      openSecretSeverities: [],
      sites: [],
      verifiedSiteCount: 0,
    })
    expect(secretOnly.value).toBe(100)
    expect(secretOnly.included).toEqual(['secret'])
  })

  it('never counts not-tested or informational checks as passing', () => {
    // passed=1, failed=1, with1 warn the user resolved: warnings excluded
    // entirely (resolved) AND not-tested/info never enter the formula.
    const result = computeSecurityScore({
      hasSecretScans: false,
      openSecretSeverities: [],
      sites: [
        {
          domain: 'a.test',
          passed: 1,
          warnings: 2, // one resolved → only 1 counts
          failed: 1,
          resolvedWarn: 1,
          resolvedFail: 0,
        },
      ],
      verifiedSiteCount: 1,
    })
    // applicable = 1 pass + 1 warn + 1 fail = 3 → (1 + 0.5) / 3 = 50
    expect(result.websiteComponent).toBe(50)
  })

  it('excludes explicitly resolved failures from the deduction base', () => {
    const before = computeSecurityScore({
      hasSecretScans: false,
      openSecretSeverities: [],
      sites: [{ domain: 'a.test', passed: 0, warnings: 0, failed: 2, resolvedWarn: 0, resolvedFail: 0 }],
      verifiedSiteCount: 1,
    })
    expect(before.websiteComponent).toBe(0)

    const after = computeSecurityScore({
      hasSecretScans: false,
      openSecretSeverities: [],
      sites: [{ domain: 'a.test', passed: 0, warnings: 0, failed: 2, resolvedWarn: 0, resolvedFail: 2 }],
      verifiedSiteCount: 1,
    })
    // Both failures resolved → no applicable checks → component unavailable,
    // not a silently inflated 100.
    expect(after.websiteComponent).toBeNull()
    expect(after.value).toBeNull()
  })

  it('deducts open secret findings with per-severity caps', () => {
    const oneCritical = computeSecurityScore({
      hasSecretScans: true,
      openSecretSeverities: ['critical'],
      sites: [],
      verifiedSiteCount: 0,
    })
    expect(oneCritical.secretComponent).toBe(92)

    // 10 criticals would be −80 without the cap; cap is 40 → 60.
    const manyCriticals = computeSecurityScore({
      hasSecretScans: true,
      openSecretSeverities: Array(10).fill('critical') as Array<'critical'>,
      sites: [],
      verifiedSiteCount: 0,
    })
    expect(manyCriticals.secretComponent).toBe(60)

    // Mixed severities: 1 critical (8) + 1 high (5) + 2 low (2) = 15 → 85.
    const mixed = computeSecurityScore({
      hasSecretScans: true,
      openSecretSeverities: ['critical', 'high', 'low', 'low'],
      sites: [],
      verifiedSiteCount: 0,
    })
    expect(mixed.secretComponent).toBe(85)
  })

  it('floors at 0 and never goes negative', () => {
    const result = computeSecurityScore({
      hasSecretScans: true,
      openSecretSeverities: [
        ...Array(50).fill('critical'),
        ...Array(50).fill('high'),
        ...Array(50).fill('medium'),
        ...Array(50).fill('low'),
      ] as Array<'critical' | 'high' | 'medium' | 'low'>,
      sites: [],
      verifiedSiteCount: 0,
    })
    // caps: critical 40 + high 30 + medium 20 + low 10 = 100 max deduction
    expect(result.secretComponent).toBe(0)
    expect(result.value).toBe(0)
  })

  it('counts verified sites without a usable latest scan as uncovered', () => {
    const result = computeSecurityScore({
      hasSecretScans: false,
      openSecretSeverities: [],
      sites: [
        { domain: 'covered.test', passed: 10, warnings: 0, failed: 0, resolvedWarn: 0, resolvedFail: 0 },
        { domain: 'empty.test', passed: 0, warnings: 0, failed: 0, resolvedWarn: 0, resolvedFail: 0 },
      ],
      verifiedSiteCount: 5, // 3 more verified domains have no scans at all
    })
    expect(result.websiteComponent).toBe(100)
    expect(result.uncoveredSites).toBe(4) // 1 empty + 3 without scans
  })

  it('exposes a methodology that forbids treating untested as passing', () => {
    expect(SECURITY_SCORE_METHODOLOGY).toContain('not-tested')
    expect(SECURITY_SCORE_METHODOLOGY).toContain('never counted as passing')
    expect(SECURITY_SCORE_METHODOLOGY).toContain('UNAVAILABLE')
    expect(SECURITY_SCORE_METHODOLOGY).toContain('never 0')
    expect(SECURITY_SCORE_METHODOLOGY).toContain('recalculates')
  })
})
