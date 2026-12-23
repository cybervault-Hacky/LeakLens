/**
 * Provider-independent AI architecture.
 *
 * No provider is configured today (₹0 budget, no API keys). The gateway
 * below is the ONLY path AI features may take: browser → Supabase Edge
 * Function `ai-gateway` → (future) Gemini primary / Groq fallback.
 * Provider credentials live only in edge-function secrets, never in the
 * browser or in database tables.
 */

export type AiProviderId = 'gemini' | 'groq' | 'none'

export type AiFeature = 'assistant' | 'scam-explain' | 'guardian-summary' | 'footprint-summary'

export interface AiRequest {
  feature: AiFeature
  /** Sanitized, redacted prompt built by the caller — never raw secrets. */
  prompt: string
  /** Stable conversation/session identifier (not a user id). */
  sessionId?: string
}

export interface AiProviderStatus {
  configured: boolean
  provider: AiProviderId
  /** Honest reason when unavailable, e.g. "No AI provider configured". */
  detail: string
}

export type AiGatewayResult =
  | { ok: true; provider: AiProviderId; model: string; text: string }
  | { ok: false; code: 'not_configured' | 'rate_limited' | 'invalid' | 'unavailable' | 'auth'; error: string }

export interface AiProvider {
  readonly id: AiProviderId
  isConfigured(): boolean
  /** Called only by the edge function. Never implemented in browser code. */
  complete(request: AiRequest): Promise<{ model: string; text: string }>
}
