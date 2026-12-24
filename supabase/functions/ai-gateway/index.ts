/**
 * ai-gateway — the only path from the browser to AI providers.
 *
 * Zero-budget honesty: with no GEMINI_API_KEY / GROQ_API_KEY set, this
 * returns { configured: false, provider: 'none' } and refuses chat. Keys
 * live only in Supabase Edge Function secrets and are never sent to the
 * browser. When keys are added later, the same endpoints start working —
 * the client code does not change.
 */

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

/**
 * Dependency-free Supabase access.
 *
 * The Edge Runtime boots with --no-remote, so a `jsr:` (or `npm:`) import
 * of @supabase/supabase-js fails before any request is served (503). The
 * gateway only needs two calls, both plain REST:
 *   GET  {SUPABASE_URL}/auth/v1/user            (validate the caller JWT)
 *   POST {SUPABASE_URL}/rest/v1/rpc/consume_rate_limit
 * Both use the caller's own Authorization header, so the server-side
 * `<feature>:<auth.uid()>` binding in migration 0011 is preserved exactly.
 */
async function getAuthenticatedUserId(authHeader: string): Promise<string | null> {
  const url = Deno.env.get('SUPABASE_URL')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  if (!url || !anonKey) return null
  try {
    const res = await fetch(`${url}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: authHeader },
    })
    if (!res.ok) return null
    const user = await res.json() as { id?: unknown }
    return typeof user.id === 'string' && user.id.length > 0 ? user.id : null
  } catch {
    return null
  }
}

async function consumeRateLimit(authHeader: string, bucketKey: string): Promise<boolean | null> {
  const url = Deno.env.get('SUPABASE_URL')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  if (!url || !anonKey) return null
  try {
    const res = await fetch(`${url}/rest/v1/rpc/consume_rate_limit`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_bucket_key: bucketKey,
        p_limit: RATE_LIMIT,
        p_window_seconds: RATE_WINDOW_SECONDS,
      }),
    })
    if (!res.ok) return null
    const allowed = await res.json()
    return typeof allowed === 'boolean' ? allowed : null
  } catch {
    return null
  }
}

interface GatewayRequest {
  action?: 'status' | 'chat' | 'seasonal-config'
  feature?: Feature
  prompt?: string
  messages?: Array<{ role: 'user' | 'assistant'; content: string }>
  eventId?: string
  country?: string | null
  themeMode?: string
}

/**
 * Seasonal Event AI — server-side allowlist mirroring EVENT_CALENDAR ids.
 * The client never supplies prompt text, colors, or assets; the prompt is
 * built here from this list only, and the returned JSON is re-validated
 * against a strict schema in the browser before anything renders.
 */
const SEASONAL_EVENT_IDS: Record<string, string> = {
  'new-year-global': 'New Year',
  'jpn-new-year': 'Japanese New Year',
  'republic-day-in': 'Republic Day (India)',
  'chinese-new-year': 'Chinese New Year',
  sakura: 'Sakura season',
  holi: 'Holi',
  'us-independence': 'Independence Day (US)',
  'india-independence': 'Independence Day (India)',
  halloween: 'Halloween',
  diwali: 'Diwali',
  'us-thanksgiving': 'Thanksgiving',
  christmas: 'Christmas',
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST required' }, 405)

  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) return json({ ok: false, error: 'Authentication required.' }, 401)
  const userId = await getAuthenticatedUserId(authHeader)
  if (!userId) return json({ ok: false, error: 'Authentication required.' }, 401)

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

  // Seasonal Event AI: structured configuration only. The prompt is built
  // server-side from the allowlist; the client supplies no free text.
  if (body.action === 'seasonal-config') {
    const eventName = typeof body.eventId === 'string' ? SEASONAL_EVENT_IDS[body.eventId] : undefined
    if (!eventName) return json({ ok: false, error: 'Unknown seasonal event.' }, 400)
    if (body.themeMode !== undefined && !['light', 'dark', 'system'].includes(body.themeMode)) {
      return json({ ok: false, error: 'Invalid theme mode.' }, 400)
    }
    if (body.country !== null && body.country !== undefined && (typeof body.country !== 'string' || !/^[A-Z]{2}$/.test(body.country))) {
      return json({ ok: false, error: 'Invalid country.' }, 400)
    }
    if (!geminiKey && !groqKey) {
      return json({ ok: false, code: 'not_configured', error: 'No AI provider is configured yet. The deterministic seasonal appearance is in use.' })
    }
    const allowed = await consumeRateLimit(authHeader, `ai-gateway:${userId}`)
    if (allowed === null) return json({ ok: false, code: 'unavailable', error: 'Rate limiter unavailable. Try again shortly.' }, 503)
    if (!allowed) {
      return json({ ok: false, code: 'rate_limited', error: `Too many AI requests. Limit: ${RATE_LIMIT} per ${RATE_WINDOW_SECONDS} seconds.` }, 429, { 'Retry-After': String(RATE_WINDOW_SECONDS) })
    }
    const seasonalPrompt =
      'You design subtle seasonal decorations for a minimal SaaS dashboard. ' +
      'Return ONLY a JSON object, no markdown fences, with exactly these fields: ' +
      `eventId (must be "${body.eventId}"), accentLight and accentDark (hex colors from this list only: ` +
      '#f59e0b, #fbbf24, #d97706, #ea580c, #dc2626, #f87171, #b91c1c, #7c3aed, #a16207, #b45309, #93c5fd, #dbeafe, #1d4ed8, #60a5fa, #f9a8d4, #fbcfe8, #f472b6, #34d399, #138808, #ff9933), ' +
      'stickers (1-4 items from: wreath, pine-branch, holly, bell, ornament, star, diya, lantern, petal-branch, color-dot, pumpkin, leaf, flag, spark, snowflake), ' +
      'placement (corners | top-left | top-right | bottom-left | bottom-right), density (subtle | standard), ' +
      'and optional greeting (short plain-text seasonal greeting, max 60 characters, no markup). ' +
      `Event: ${eventName} (${body.eventId}). Country: ${body.country ?? 'unknown'}. Theme mode: ${body.themeMode ?? 'system'}. ` +
      'Keep decorations tasteful and minimal; never suggest animations, snow, or full-screen effects.'
    const seasonalText = await callProviders(seasonalPrompt, geminiKey, groqKey)
    if (!seasonalText) {
      return json({ ok: false, code: 'unavailable', error: 'The AI provider is currently unavailable. The deterministic seasonal appearance is in use.' }, 502)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(seasonalText.text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim())
    } catch {
      return json({ ok: false, code: 'unavailable', error: 'The provider returned an unusable seasonal configuration.' }, 502)
    }
    if (
      typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) ||
      (parsed as Record<string, unknown>).eventId !== body.eventId ||
      !Array.isArray((parsed as Record<string, unknown>).stickers)
    ) {
      return json({ ok: false, code: 'unavailable', error: 'The provider returned an unusable seasonal configuration.' }, 502)
    }
    // Client-side strict validation is the hard boundary; pass through.
    return json({ ok: true, provider: seasonalText.provider, config: parsed })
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
  const allowed = await consumeRateLimit(authHeader, `ai-gateway:${userId}`)
  if (allowed === null) return json({ ok: false, code: 'unavailable', error: 'Rate limiter unavailable. Try again shortly.' }, 503)
  if (!allowed) {
    return json({ ok: false, code: 'rate_limited', error: `Too many AI requests. Limit: ${RATE_LIMIT} per ${RATE_WINDOW_SECONDS} seconds.` }, 429, { 'Retry-After': String(RATE_WINDOW_SECONDS) })
  }

  const result = await callProviders(fullPrompt, geminiKey, groqKey, system, transcript)
  if (!result) {
    return json({ ok: false, code: 'unavailable', error: 'The AI provider is currently unavailable. Deterministic answers remain available.' }, 502)
  }
  return json({ ok: true, provider: result.provider, text: result.text })
})

/**
 * Gemini (primary) → Groq (fallback). Returns the first non-empty text
 * from a configured provider, or null. Keys are only ever used here,
 * server-side; Gemini uses the x-goog-api-key header so the secret never
 * appears in a URL.
 */
async function callProviders(
  prompt: string,
  geminiKey: string,
  groqKey: string,
  system?: string,
  transcript?: string,
): Promise<{ provider: string; text: string } | null> {
  const providers: Array<{ name: string; call: () => Promise<Response> }> = []
  if (geminiKey) {
    providers.push({
      name: 'gemini',
      call: () =>
        fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.3, maxOutputTokens: 600 } }),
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
          body: JSON.stringify({
            model: 'llama-3.1-8b-instant',
            temperature: 0.3,
            max_tokens: 600,
            messages: [
              { role: 'system', content: system ?? 'Return only what was asked for.' },
              { role: 'user', content: transcript ?? prompt },
            ],
          }),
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
        return { provider: providerEntry.name, text: text.trim() }
      }
    } catch {
      // Try the next provider.
    }
  }
  return null
}
