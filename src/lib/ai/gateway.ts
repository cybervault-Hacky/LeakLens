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

const UNAVAILABLE_DETAIL =
  'AI provider status is unavailable right now. Rule-based analysis and the deterministic assistant remain available.'

const UNAVAILABLE: AiProviderStatus = {
  configured: false,
  provider: 'none',
  detail: UNAVAILABLE_DETAIL,
  reachable: false,
}

const STATUS_TIMEOUT_MS = 10_000
const CHAT_TIMEOUT_MS = 20_000

type InvokeResult = {
  data: unknown
  error: unknown
  response?: Response
}

function invokeWithTimeout(
  functionName: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<InvokeResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return supabase!.functions
    .invoke(functionName, { body, signal: controller.signal })
    .then((result) => ({ ...result, timedOut: controller.signal.aborted }))
    .catch((error) => ({ data: null, error, timedOut: controller.signal.aborted }))
    .finally(() => clearTimeout(timer)) as Promise<InvokeResult & { timedOut: boolean }>
}

/** Best-effort read of the gateway's JSON error body on non-2xx responses. */
async function readErrorBody(result: InvokeResult): Promise<{ code?: string; error?: string } | null> {
  const response =
    result.response ?? ((result.error as { context?: unknown } | null)?.context as Response | undefined)
  if (!response || typeof response.json !== 'function') return null
  try {
    const parsed = await response.clone().json()
    if (parsed && typeof parsed === 'object') return parsed as { code?: string; error?: string }
  } catch {
    // Body already consumed or not JSON — fall through to generic handling.
  }
  return null
}

type AiGatewayErrorCode = 'not_configured' | 'rate_limited' | 'invalid' | 'unavailable' | 'auth'

function mapGatewayCode(code: string | undefined): AiGatewayErrorCode {
  if (code === 'not_configured' || code === 'rate_limited' || code === 'invalid' || code === 'unavailable' || code === 'auth') {
    return code
  }
  return 'unavailable'
}

export async function getAiProviderStatus(): Promise<AiProviderStatus> {
  if (!supabase) return UNAVAILABLE
  try {
    const result = (await invokeWithTimeout('ai-gateway', { action: 'status' }, STATUS_TIMEOUT_MS)) as InvokeResult
    if (result.error || !result.data) {
      // The gateway answered with an error status (e.g. 401) or the
      // request failed outright — report "unknown", never "unconfigured".
      const body = await readErrorBody(result)
      if (result.response?.status === 401 || body?.code === 'auth') {
        return { ...UNAVAILABLE, detail: 'Sign in to check the AI provider status.' }
      }
      return UNAVAILABLE
    }
    const payload = result.data as { configured?: boolean; provider?: string; detail?: string }
    if (!payload.configured) {
      return {
        configured: false,
        provider: 'none',
        detail: payload.detail ?? 'No AI provider is configured yet.',
        reachable: true,
      }
    }
    return {
      configured: true,
      provider: payload.provider === 'groq' ? 'groq' : 'gemini',
      detail: payload.detail ?? 'AI provider configured.',
      reachable: true,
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
    const result = (await invokeWithTimeout(
      'ai-gateway',
      { action: 'chat', feature: input.feature, prompt, sessionId: input.sessionId },
      CHAT_TIMEOUT_MS,
    )) as InvokeResult & { timedOut?: boolean }
    if (result.timedOut) {
      return { ok: false, code: 'unavailable', error: 'The AI gateway timed out. The deterministic assistant remains available.' }
    }
    if (result.error) {
      // The edge function answered with a non-2xx status: recover its
      // honest error payload instead of guessing.
      const body = await readErrorBody(result)
      if (body?.code) {
        return {
          ok: false,
          code: mapGatewayCode(body.code),
          error: body.error ?? 'The AI gateway returned an error.',
        }
      }
      if (result.response?.status === 401) {
        return { ok: false, code: 'auth', error: 'Your session could not be verified. Sign in again to use the AI assistant.' }
      }
      return { ok: false, code: 'unavailable', error: 'The AI gateway is not reachable yet. The deterministic assistant remains available.' }
    }
    const payload = result.data as {
      ok?: boolean
      code?: string
      error?: string
      provider?: string
      model?: string
      text?: string
    } | null
    if (!payload?.ok) {
      return {
        ok: false,
        code: mapGatewayCode(payload?.code),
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
