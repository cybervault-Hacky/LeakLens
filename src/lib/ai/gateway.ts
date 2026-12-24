import { supabase } from '../supabase'
import { redactSensitiveText } from './redaction'
import type { AiFeature, AiGatewayResult, AiProviderStatus } from './types'

/**
 * Client side of the AI gateway. The browser never holds provider keys;
 * every request goes through the `ai-gateway` edge function, which
 * authenticates the caller, validates, redacts, rate-limits and audits.
 * When no provider is configured the edge function answers
 * `not_configured` and callers show the honest unavailable state.
 */

const UNAVAILABLE: AiProviderStatus = {
  configured: false,
  provider: 'none',
  detail: 'No AI provider is configured yet. Rule-based analysis and the deterministic assistant remain available.',
}

export async function getAiProviderStatus(): Promise<AiProviderStatus> {
  if (!supabase) return UNAVAILABLE
  try {
    const { data, error } = await supabase.functions.invoke('ai-gateway', { body: { action: 'status' } })
    if (error || !data) return UNAVAILABLE
    const payload = data as { configured?: boolean; provider?: string; detail?: string }
    if (!payload.configured) return UNAVAILABLE
    return {
      configured: true,
      provider: payload.provider === 'groq' ? 'groq' : 'gemini',
      detail: payload.detail ?? 'AI provider configured.',
    }
  } catch {
    return UNAVAILABLE
  }
}

export async function sendAiRequest(input: {
  feature: AiFeature
  prompt: string
  sessionId?: string
}): Promise<AiGatewayResult> {
  if (!supabase) {
    return { ok: false, code: 'not_configured', error: 'AI is unavailable in demo mode — connect Supabase first.' }
  }
  const prompt = redactSensitiveText(input.prompt).slice(0, 4000)
  if (!prompt.trim()) {
    return { ok: false, code: 'invalid', error: 'Enter a message before sending.' }
  }
  try {
    const { data, error } = await supabase.functions.invoke('ai-gateway', {
      body: { action: 'chat', feature: input.feature, prompt, sessionId: input.sessionId },
    })
    if (error) {
      // The edge function may not be deployed yet — report honestly.
      return { ok: false, code: 'unavailable', error: 'The AI gateway is not reachable yet. The deterministic assistant remains available.' }
    }
    const payload = data as {
      ok?: boolean
      code?: string
      error?: string
      provider?: string
      model?: string
      text?: string
    } | null
    if (!payload?.ok) {
      const code = payload?.code === 'not_configured' || payload?.code === 'rate_limited' || payload?.code === 'invalid'
        ? payload.code
        : 'unavailable'
      return {
        ok: false,
        code,
        error: payload?.error ?? 'The AI gateway returned an error.',
      }
    }
    return {
      ok: true,
      provider: payload.provider === 'groq' ? 'groq' : 'gemini',
      model: payload.model ?? 'unknown',
      text: payload.text ?? '',
    }
  } catch {
    return { ok: false, code: 'unavailable', error: 'The AI gateway is not reachable yet. The deterministic assistant remains available.' }
  }
}
