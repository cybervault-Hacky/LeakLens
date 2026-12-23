// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearCountryCache, detectCountry, parseCountryCode } from './detect'
import type { SeasonalStorage } from './detect'

function memoryStorage(initial: Record<string, string> = {}): SeasonalStorage & {
  data: Map<string, string>
} {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  }
}

function jsonResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  } as Response
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('parseCountryCode', () => {
  it('accepts only ISO alpha-2 shaped strings', () => {
    expect(parseCountryCode('in')).toBe('IN')
    expect(parseCountryCode('  us ')).toBe('US')
    expect(parseCountryCode('USA')).toBeNull()
    expect(parseCountryCode('')).toBeNull()
    expect(parseCountryCode(null)).toBeNull()
    expect(parseCountryCode({ country_code: 'IN' })).toBeNull()
    expect(parseCountryCode('I')).toBeNull()
  })
})

describe('detectCountry', () => {
  it('uses a fresh cache without touching the network', async () => {
    const now = Date.now()
    const storage = memoryStorage({
      'leaklens.seasonal.country': JSON.stringify({ cc: 'JP', at: now }),
    })
    const fetchImpl = vi.fn()
    const cc = await detectCountry({ storage, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(cc).toBe('JP')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('ignores a stale cache (> 7 days) and refetches', async () => {
    const staleAt = Date.now() - 8 * 24 * 60 * 60 * 1000
    const storage = memoryStorage({
      'leaklens.seasonal.country': JSON.stringify({ cc: 'JP', at: staleAt }),
    })
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ country_code: 'FR' }))
    const cc = await detectCountry({ storage, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(cc).toBe('FR')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    // Fresh value cached for next time.
    expect(JSON.parse(storage.data.get('leaklens.seasonal.country')!).cc).toBe('FR')
  })

  it('validates, normalizes and caches a successful lookup', async () => {
    const storage = memoryStorage()
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ country_code: 'in' }))
    const cc = await detectCountry({ storage, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(cc).toBe('IN')
    const cached = JSON.parse(storage.data.get('leaklens.seasonal.country')!)
    expect(cached.cc).toBe('IN')
    expect(typeof cached.at).toBe('number')
  })

  it('falls through to the second approved endpoint when the first fails', async () => {
    const storage = memoryStorage()
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) } as Response)
      .mockResolvedValueOnce(jsonResponse({ country_code: 'DE' }))
    const cc = await detectCountry({ storage, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(cc).toBe('DE')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('rejects invalid payloads and returns null without caching garbage', async () => {
    const storage = memoryStorage()
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ country_code: 'USA' }))
      .mockResolvedValueOnce(jsonResponse({ country_code: 123 }))
    const cc = await detectCountry({ storage, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(cc).toBeNull()
    expect(storage.data.has('leaklens.seasonal.country')).toBe(false)
  })

  it('returns null (never throws) when every source errors', async () => {
    const storage = memoryStorage()
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'))
    const cc = await detectCountry({
      storage,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 50,
    })
    expect(cc).toBeNull()
  })

  it('NEVER calls navigator.geolocation — no precise location, ever', async () => {
    const getCurrentPosition = vi.fn()
    Object.defineProperty(window.navigator, 'geolocation', {
      value: { getCurrentPosition },
      configurable: true,
      writable: true,
    })
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ country_code: 'IN' }))
    await detectCountry({ storage: memoryStorage(), fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(getCurrentPosition).not.toHaveBeenCalled()
    // The only network calls are the approved country-level endpoints.
    const url = String(fetchImpl.mock.calls[0][0])
    expect(url).toMatch(/^https:\/\//)
    expect(url).not.toMatch(/latitude|longitude|geoloc/i)
  })

  it('survives broken storage (private mode) and still resolves', async () => {
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
      removeItem: () => {
        throw new Error('denied')
      },
    } satisfies SeasonalStorage
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ country_code: 'CA' }))
    const cc = await detectCountry({ storage: broken, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(cc).toBe('CA')
    expect(() => clearCountryCache(broken)).not.toThrow()
  })

  it('treats a corrupt cache as a miss', async () => {
    const storage = memoryStorage({ 'leaklens.seasonal.country': 'not-json{{' })
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ country_code: 'IT' }))
    const cc = await detectCountry({ storage, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(cc).toBe('IT')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})
