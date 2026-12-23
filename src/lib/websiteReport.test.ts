/**
 * Tests for website report logic: posture scoring (documented methodology,
 * deterministic) and the server-scan invocation contract (hard errors vs
 * fallback).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError } from '@supabase/supabase-js'
import type { Category, ServerFinding } from '../../supabase/functions/website-scanner/index'

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))
vi.mock('./supabase', () => ({ supabase: { functions: { invoke: invokeMock } } }))

import { CATEGORY_WEIGHTS, computePostureScore, runServerScan, SCORE_METHODOLOGY } from './websiteReport'

function finding(partial: Partial<ServerFinding> & { category: Category; status: ServerFinding['status'] }): ServerFinding {
  return {
    id: partial.id ?? `${partial.category}-x`,
    title: partial.title ?? partial.category,
    severity: partial.severity ?? null,
    kind: partial.kind ?? 'informational',
    evidence: 'evidence',
    why: 'why',
    remediation: null,
    docUrl: null,
    affected: 'https://example.test/',
    ...partial,
  } as ServerFinding
}

beforeEach(() => {
  invokeMock.mockReset()
})

describe('computePostureScore', () => {
  it('scores categories from pass/warn/fail only — info and not_tested excluded', () => {
    const findings: ServerFinding[] = [
      finding({ category: 'ssl', status: 'pass' }),
      finding({ category: 'ssl', status: 'pass' }),
      finding({ category: 'ssl', status: 'info' }),
      finding({ category: 'ssl', status: 'not_tested' }),
      finding({ category: 'headers', status: 'fail', severity: 'medium' }),
      finding({ category: 'headers', status: 'warn' }),
      finding({ category: 'cookies', status: 'pass' }),
    ]
    const { total, categories } = computePostureScore(findings)
    const ssl = categories.find((c) => c.category === 'ssl')!
    expect(ssl.applicable).toBe(2)
    expect(ssl.score).toBe(100)
    expect(ssl.info).toBe(1)
    expect(ssl.notTested).toBe(1)
    const headers = categories.find((c) => c.category === 'headers')!
    // (0 pass + 0.5 warn) / 2 = 25%
    expect(headers.score).toBe(25)
    const cookies = categories.find((c) => c.category === 'cookies')!
    expect(cookies.score).toBe(100)
    // dns/exposure/webapp had no findings → null → weight removed
    expect(categories.find((c) => c.category === 'dns')!.score).toBeNull()
    // Weighted: ssl 100×25 + headers 25×25 + cookies 100×10 = 4125 / 60 = 68.75 → 69
    expect(total).toBe(69)
  })

  it('rounds halves up', () => {
    const findings = [
      finding({ category: 'cookies', status: 'pass' }),
      finding({ category: 'cookies', status: 'pass' }),
      finding({ category: 'cookies', status: 'warn' }),
      finding({ category: 'cookies', status: 'fail' }),
    ]
    const score = computePostureScore(findings).categories.find((c) => c.category === 'cookies')!
    // (2 + 0.5) / 4 = 62.5 → 63
    expect(score.score).toBe(63)
  })

  it('renormalises weights when categories are empty and returns 0 when nothing applies', () => {
    const onlySsl = [finding({ category: 'ssl', status: 'pass' })]
    const { total } = computePostureScore(onlySsl)
    expect(total).toBe(100) // sole applicable category carries the whole score

    const nothing = computePostureScore([finding({ category: 'dns', status: 'info' })])
    expect(nothing.total).toBe(0)
    expect(nothing.categories.every((c) => c.score === null)).toBe(true)
  })

  it('weights sum to 100 and methodology text is present', () => {
    const sum = Object.values(CATEGORY_WEIGHTS).reduce((a, b) => a + b, 0)
    expect(sum).toBe(100)
    expect(SCORE_METHODOLOGY).toMatch(/not tested/i)
    expect(SCORE_METHODOLOGY).toMatch(/weighted average/i)
  })

  it('is deterministic for the same input', () => {
    const findings = [
      finding({ category: 'ssl', status: 'pass' }),
      finding({ category: 'headers', status: 'warn' }),
      finding({ category: 'exposure', status: 'fail', severity: 'critical' }),
    ]
    expect(computePostureScore(findings)).toEqual(computePostureScore(findings))
  })
})

describe('runServerScan', () => {
  const input = { url: 'https://example.test/', domain: 'example.test', nonce: 'a1b2c3d4e5f60718' }

  it('returns the server report on success', async () => {
    const report = { url: input.url, domain: input.domain, scannedAt: '2026-01-01T00:00:00Z', durationMs: 10, findings: [], notTested: [], tls: null }
    invokeMock.mockResolvedValue({ data: { ok: true, report }, error: null, response: new Response('{}') })
    const res = await runServerScan(input)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.mode).toBe('server')
      expect(res.report.domain).toBe('example.test')
    }
    expect(invokeMock).toHaveBeenCalledWith(
      'website-scanner',
      expect.objectContaining({ body: expect.objectContaining({ url: input.url, nonce: input.nonce }) }),
    )
  })

  it('maps authorization rejection to a HARD error (no fallback)', async () => {
    invokeMock.mockResolvedValue({
      data: null,
      error: new FunctionsHttpError({
        status: 403,
        json: async () => ({ ok: false, code: 'forbidden', error: 'Domain ownership could not be revalidated for this scan.' }),
      }),
    })
    const res = await runServerScan(input)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.fallback).toBe(false)
    if (!res.ok && !res.fallback) {
      expect(res.code).toBe('forbidden')
      expect(res.error).toMatch(/ownership/)
    }
  })

  it('maps rate limiting to a HARD error with the server message', async () => {
    invokeMock.mockResolvedValue({
      data: null,
      error: new FunctionsHttpError({
        status: 429,
        json: async () => ({ ok: false, code: 'rate_limited', error: 'Rate limit reached for this domain — try again later.' }),
      }),
    })
    const res = await runServerScan(input)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.fallback).toBe(false)
    if (!res.ok && !res.fallback) {
      expect(res.code).toBe('rate_limited')
    }
  })

  it('treats server-side unreachable as FALLBACK (browser scan may still work)', async () => {
    invokeMock.mockResolvedValue({
      data: null,
      error: new FunctionsHttpError({
        status: 502,
        json: async () => ({ ok: false, code: 'unreachable', error: 'could not connect to example.test' }),
      }),
    })
    const res = await runServerScan(input)
    expect(res.ok).toBe(false)
    if (!res.ok && res.fallback) {
      expect(res.note).toMatch(/could not connect/)
    }
  })

  it('falls back when the HTTP error body is not our JSON (gateway/404)', async () => {
    invokeMock.mockResolvedValue({
      data: null,
      error: new FunctionsHttpError({ status: 404, json: async () => { throw new Error('not json') } }),
    })
    const res = await runServerScan(input)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.fallback).toBe(true)
  })

  it('falls back on network errors', async () => {
    invokeMock.mockResolvedValue({ data: null, error: new FunctionsFetchError(new TypeError('fetch failed')) })
    const res = await runServerScan(input)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.fallback).toBe(true)
      expect(res.error).toMatch(/network/i)
    }
  })

  it('falls back on relay errors', async () => {
    invokeMock.mockResolvedValue({ data: null, error: new FunctionsRelayError({ status: 503 }) })
    const res = await runServerScan(input)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.fallback).toBe(true)
  })

  it('falls back when a 200 response is missing the report', async () => {
    invokeMock.mockResolvedValue({ data: { ok: true }, error: null })
    const res = await runServerScan(input)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.fallback).toBe(true)
  })

  it('never throws, even if invoke rejects', async () => {
    invokeMock.mockRejectedValue(new Error('boom'))
    const res = await runServerScan(input)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.fallback).toBe(true)
  })
})
