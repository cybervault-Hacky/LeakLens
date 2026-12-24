// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'

const fake = vi.hoisted(() => ({
  invoke: vi.fn(),
  configured: true,
}))

vi.mock('../supabase', () => ({
  supabase: { functions: { invoke: fake.invoke } },
}))

import { getAiProviderStatus, sendAiRequest } from './gateway'
import { redactSensitiveText, looksLikeSecret } from './redaction'
import { answerQuestion, SUGGESTED_QUESTIONS } from './assistantEngine'
import { analyzePublicUrl, footprintExposureLevel } from '../footprint'

beforeEach(() => {
  fake.invoke.mockReset()
})

describe('AI gateway client — honest unavailable state', () => {
  it('reports not-configured when the edge function says so', async () => {
    fake.invoke.mockResolvedValue({ data: { configured: false, provider: 'none', detail: 'No AI provider is configured yet.' }, error: null })
    expect(await getAiProviderStatus()).toMatchObject({ configured: false, provider: 'none', reachable: true })
  })

  it('reports configured Gemini status from the gateway', async () => {
    fake.invoke.mockResolvedValue({ data: { configured: true, provider: 'gemini', detail: 'AI provider connected: gemini.' }, error: null })
    expect(await getAiProviderStatus()).toMatchObject({ configured: true, provider: 'gemini', reachable: true })
  })

  it('reports a failed status probe as unknown, not unconfigured', async () => {
    fake.invoke.mockResolvedValue({ data: null, error: new Error('Failed to fetch') })
    expect(await getAiProviderStatus()).toMatchObject({ configured: false, reachable: false })
  })

  it('identifies a genuine gateway reply as Gemini', async () => {
    fake.invoke.mockResolvedValue({ data: { ok: true, provider: 'gemini', model: 'gemini-1.5-flash', text: 'Hello from Gemini.' }, error: null })
    const result = await sendAiRequest({ feature: 'assistant', prompt: 'hello' })
    expect(result).toMatchObject({ ok: true, provider: 'gemini', text: 'Hello from Gemini.' })
  })

  it('maps a non-2xx rate_limited response body instead of guessing', async () => {
    fake.invoke.mockResolvedValue({
      data: null,
      error: new Error('FunctionsHttpError'),
      response: new Response(JSON.stringify({ ok: false, code: 'rate_limited', error: 'Too many AI requests.' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      }),
    })
    const result = await sendAiRequest({ feature: 'assistant', prompt: 'hello' })
    expect(result).toMatchObject({ ok: false, code: 'rate_limited', error: 'Too many AI requests.' })
  })

  it('maps a 401 response to an auth failure', async () => {
    fake.invoke.mockResolvedValue({
      data: null,
      error: new Error('FunctionsHttpError'),
      response: new Response(JSON.stringify({ ok: false, error: 'Authentication required.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    })
    expect(await sendAiRequest({ feature: 'assistant', prompt: 'hello' })).toMatchObject({ ok: false, code: 'auth' })
  })

  it('treats a 2xx provider failure as unavailable', async () => {
    fake.invoke.mockResolvedValue({ data: { ok: false, code: 'unavailable', error: 'The AI provider is currently unavailable.' }, error: null })
    expect(await sendAiRequest({ feature: 'assistant', prompt: 'hello' })).toMatchObject({ ok: false, code: 'unavailable' })
  })

  it('times out instead of hanging on a stuck gateway', async () => {
    vi.useFakeTimers()
    try {
      fake.invoke.mockImplementation((_name: string, opts: { signal?: AbortSignal }) =>
        new Promise((resolve) => {
          opts.signal?.addEventListener('abort', () =>
            resolve({ data: null, error: new Error('aborted'), response: undefined }),
          )
        }),
      )
      const pending = sendAiRequest({ feature: 'assistant', prompt: 'hello' })
      await vi.advanceTimersByTimeAsync(20_000)
      const result = await pending
      expect(result).toMatchObject({ ok: false, code: 'unavailable' })
      expect((result as { error: string }).error).toMatch(/timed out/i)
    } finally {
      vi.useRealTimers()
    }
  })

  it('maps a not_configured chat result instead of faking a reply', async () => {
    fake.invoke.mockResolvedValue({ data: { ok: false, code: 'not_configured', error: 'No AI provider is configured.' }, error: null })
    const result = await sendAiRequest({ feature: 'assistant', prompt: 'hello' })
    expect(result).toMatchObject({ ok: false, code: 'not_configured' })
  })

  it('treats an unreachable gateway as unavailable, not as an AI answer', async () => {
    fake.invoke.mockResolvedValue({ data: null, error: new Error('Failed to fetch') })
    expect(await sendAiRequest({ feature: 'assistant', prompt: 'hello' })).toMatchObject({ ok: false, code: 'unavailable' })
  })

  it('preserves rate_limited responses from the shared limiter', async () => {
    fake.invoke.mockResolvedValue({ data: { ok: false, code: 'rate_limited', error: 'Too many AI requests.' }, error: null })
    expect(await sendAiRequest({ feature: 'assistant', prompt: 'hello' })).toMatchObject({ ok: false, code: 'rate_limited' })
  })

  it('redacts secrets before the prompt leaves the client', async () => {
    fake.invoke.mockResolvedValue({ data: { ok: false, code: 'not_configured', error: 'No AI provider is configured.' }, error: null })
    await sendAiRequest({ feature: 'assistant', prompt: 'my password=hunter2 and token: eyJabc.def.ghi' })
    const sent = fake.invoke.mock.calls[0][1].body as { prompt: string }
    expect(sent.prompt).not.toContain('hunter2')
    expect(sent.prompt).not.toContain('eyJabc')
    expect(sent.prompt).toContain('[REDACTED]')
  })
})

describe('redaction', () => {
  it('redacts passwords, tokens and emails before any provider sees them', () => {
    const cleaned = redactSensitiveText('password: hunter2 Bearer abcdef123456 token: eyJabc.def.ghi contact me@x.com')
    expect(cleaned).not.toContain('hunter2')
    expect(cleaned).not.toContain('eyJabc')
    expect(cleaned).toContain('[EMAIL REDACTED]')
  })

  it('detects secrets that survive redaction', () => {
    expect(looksLikeSecret('password=hunter2')).toBe(true)
    expect(looksLikeSecret('password=[REDACTED]')).toBe(false)
  })
})

describe('deterministic assistant', () => {
  it('answers verified product questions', () => {
    expect(answerQuestion('How do I run a secret scan?').reply).toMatch(/Secret Scanner/)
    expect(answerQuestion('What does critical mean?').reply).toMatch(/Critical/)
  })

  it('falls back to a curated menu instead of hallucinating', () => {
    const answer = answerQuestion('quantum entanglement in bananas')
    expect(answer.suggestions).toEqual(SUGGESTED_QUESTIONS)
    expect(answer.reply).toMatch(/not a live AI model/i)
  })
})

describe('footprint analysis', () => {
  it('flags email/phone exposure in URLs and reports honest scope', () => {
    const result = analyzePublicUrl('https://example.com/profile?email=me@example.com&phone=9876543210')!
    expect(result.signals.map((s) => s.id)).toContain('email-in-url')
    expect(result.notChecked.join(' ')).toMatch(/dark-web/i)
    expect(footprintExposureLevel(result.signals)).toBe('high')
  })

  it('returns null for non-URL input', () => {
    expect(analyzePublicUrl('not a url')).toBeNull()
  })
})
