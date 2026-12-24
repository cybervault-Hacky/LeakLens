/**
 * ai-gateway — the only path from the browser to AI providers.
 *
 * Zero-budget honesty: with no GEMINI_API_KEY / GROQ_API_KEY set, this
 * returns { configured: false, provider: 'none' } and refuses chat. Keys
 * live only in Supabase Edge Function secrets and are never sent to the
 * browser. When keys are added later, the same endpoints start working —
 * the client code does not change.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
}

type Feature = 'assistant' | 'guardian-summary' | 'scam-explain' | 'footprint-summary' | 'report-insights'

const ALLOWED: Feature[] = ['assistant', 'guardian-summary', 'scam-explain', 'footprint-summary', 'report-insights']
const MAX_PROMPT = 2000
const MAX_BODY_BYTES = 16 * 1024
const RATE_LIMIT = Number(Deno.env.get('AI_RATE_LIMIT') ?? '12')
const RATE_WINDOW_SECONDS = Number(Deno.env.get('AI_RATE_WINDOW_SECONDS') ?? '60')

function json(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, ...extraHeaders } })
}

/** Secrets that leaked into the payload are redacted server-side too. */
function redact(text: string): string {
  return text
    .replace(/(password|passwd|pwd|secret|token|api[_-]?key|authorization)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
    .replace(/\b(?:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, '[EMAIL REDACTED]')
    .replace(/\b(?:Bearer|bearer)\s+\S+/g, 'Bearer [REDACTED]')
}

interface GatewayRequest {
  action?: 'status' | 'chat'
  feature?: Feature
  prompt?: string
  messages?: Array<{ role: 'user' | 'assistant'; content: string }>
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST required' }, 405)

  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) return json({ ok: false, error: 'Authentication required.' }, 401)
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return json({ ok: false, error: 'Authentication required.' }, 401)

  const contentType = req.headers.get('Content-Type') ?? ''
  if (!contentType.toLowerCase().includes('application/json')) {
    return json({ ok: false, error: 'Content-Type must be application/json.' }, 415)
  }
  const declaredLength = Number(req.headers.get('Content-Length') ?? '0')
  if (declaredLength > MAX_BODY_BYTES) {
    return json({ ok: false, error: 'Request body too large.' }, 413)
  }
  let rawBody: string
  try {
    rawBody = await req.text()
  } catch {
    return json({ ok: false, error: 'Invalid request body.' }, 400)
  }
  if (new TextEncoder().encode(rawBody).length > MAX_BODY_BYTES) {
    return json({ ok: false, error: 'Request body too large.' }, 413)
  }
  let body: GatewayRequest
  try {
    body = JSON.parse(rawBody) as GatewayRequest
  } catch {
    return json({ ok: false, error: 'Invalid request body.' }, 400)
  }

  const geminiKey = Deno.env.get('GEMINI_API_KEY') ?? ''
  const groqKey = Deno.env.get('GROQ_API_KEY') ?? ''
  const provider = geminiKey ? 'gemini' : groqKey ? 'groq' : 'none'

  if (body.action === 'status') {
    return json({
      configured: provider !== 'none',
      provider,
      detail:
        provider === 'none'
          ? 'No AI provider is configured yet. The deterministic assistant and rule-based features keep working.'
          : `AI provider connected: ${provider}.`,
    })
  }

  if (body.action !== 'chat' || !body.feature || !ALLOWED.includes(body.feature)) {
    return json({ ok: false, error: 'Unknown feature.' }, 400)
  }

  const prompt = typeof body.prompt === 'string' ? redact(body.prompt).slice(0, MAX_PROMPT) : ''
  const messages = (Array.isArray(body.messages) ? body.messages : [])
    .slice(-6)
    .map((m) => ({ role: m.role === 'assistant' ? 'assistant' as const : 'user' as const, content: redact(String(m.content ?? '')).slice(0, MAX_PROMPT) }))
  const system = 'You are LeakLens Assistant. Explain findings in plain language. Never invent scan results, never claim something is safe, and never request passwords or secrets. If unsure, say so.'
  const transcript = messages.length ? messages.map((m) => `${m.role}: ${m.content}`).join('\n') : `user: ${prompt}`
  const fullPrompt = `${system}\n\n${transcript}`

  if (!geminiKey && !groqKey) {
    return json({ ok: false, code: 'not_configured', error: 'No AI provider is configured yet. Use the deterministic assistant instead — it is labelled as such.' })
  }

  // Persistent, shared rate limiting via consume_rate_limit() (migration
  // 0010). This replaces the old per-isolate in-memory counter, which
  // reset on cold starts and differed between isolates. Fail closed.
  const { data: allowed, error: rateError } = await supabase.rpc('consume_rate_limit', {
    p_bucket_key: `ai-gateway:${user.id}`,
    p_limit: RATE_LIMIT,
    p_window_seconds: RATE_WINDOW_SECONDS,
  })
  if (rateError) return json({ ok: false, code: 'unavailable', error: 'Rate limiter unavailable. Try again shortly.' }, 503)
  if (!allowed) {
    return json({ ok: false, code: 'rate_limited', error: `Too many AI requests. Limit: ${RATE_LIMIT} per ${RATE_WINDOW_SECONDS} seconds.` }, 429, { 'Retry-After': String(RATE_WINDOW_SECONDS) })
  }

  // Gemini (primary) → Groq (fallback) provider slots. Kept deliberately
  // small: the gateway only forwards a guarded prompt and returns text.
  const providers: Array<{ name: string; call: () => Promise<Response> }> = []
  if (geminiKey) {
    providers.push({
      name: 'gemini',
      call: () =>
        fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent', {
          method: 'POST',
          // Header-based key (x-goog-api-key) so the secret never appears
          // in a URL, where it could be captured by logs.
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
          body: JSON.stringify({ contents: [{ parts: [{ text: fullPrompt }] }], generationConfig: { temperature: 0.3, maxOutputTokens: 600 } }),
        }),
    })
  }
  if (groqKey) {
    providers.push({
      name: 'groq',
      call: () =>
        fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groqKey}` },
          body: JSON.stringify({ model: 'llama-3.1-8b-instant', temperature: 0.3, max_tokens: 600, messages: [{ role: 'system', content: system }, { role: 'user', content: transcript }] }),
        }),
    })
  }

  for (const providerEntry of providers) {
    try {
      const res = await providerEntry.call()
      if (!res.ok) continue
      const data = await res.json()
      const text =
        providerEntry.name === 'gemini'
          ? data?.candidates?.[0]?.content?.parts?.[0]?.text
          : data?.choices?.[0]?.message?.content
      if (typeof text === 'string' && text.trim()) {
        return json({ ok: true, provider: providerEntry.name, text: text.trim() })
      }
    } catch {
      // Try the next provider.
    }
  }
  return json({ ok: false, code: 'unavailable', error: 'The AI provider is currently unavailable. Deterministic answers remain available.' }, 502)
})
