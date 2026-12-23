/**
 * scam-url-check — server-side redirect inspection only.
 *
 * The browser never fetches untrusted URLs. This function validates the
 * target with the shared SSRF guard, resolves DNS, and follows at most 3
 * HTTP(S) redirects using HEAD requests, reporting the chain. It never
 * loads page bodies, never logs in, and refuses private/internal hosts.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
}

const MAX_HOPS = 3
const TIMEOUT_MS = 6000

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: CORS })
}

function isPrivateIp(ip: string): boolean {
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
  }
  const lower = ip.toLowerCase()
  return lower === '::1' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd') || lower.includes(':ffff:')
}

function validateUrl(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'Enter a valid URL.'
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Only http:// and https:// links can be checked.'
  if (url.username || url.password) return 'URLs with embedded credentials are not checked.'
  const host = url.hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host === 'metadata.google.internal') return 'Local and internal addresses are not checked.'
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) && isPrivateIp(host)) return 'Private or internal IP addresses are not checked.'
  return null
}

async function resolveHost(hostname: string): Promise<string[]> {
  try {
    const ips: string[] = []
    for await (const record of Deno.resolveDns(hostname)) {
      ips.push(record.address)
    }
    return ips
  } catch {
    return []
  }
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

  let body: { url?: string }
  try {
    body = await req.json()
  } catch {
    return json({ ok: false, error: 'Invalid request body.' }, 400)
  }
  if (!body.url || typeof body.url !== 'string') return json({ ok: false, error: 'A url field is required.' }, 400)

  const hops: Array<{ from: string; to: string; status: number }> = []
  let current = body.url.trim()
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const problem = validateUrl(current)
    if (problem) return json({ ok: false, error: problem })
    const url = new URL(current)
    const resolved = await resolveHost(url.hostname)
    if (resolved.length === 0) return json({ ok: false, error: `Could not resolve ${url.hostname}.` })
    if (resolved.some(isPrivateIp)) return json({ ok: false, error: `The address for ${url.hostname} resolves to a private or internal IP.` })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    let res: Response
    try {
      res = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: controller.signal })
    } catch {
      return json({ ok: false, error: 'The server did not respond in time.' })
    } finally {
      clearTimeout(timer)
    }
    const location = res.headers.get('location')
    if (!location || res.status < 300 || res.status >= 400 || hop === MAX_HOPS) {
      if (location && hop === MAX_HOPS) return json({ ok: false, error: `Stopped after ${MAX_HOPS} redirects.` })
      break
    }
    let next: string
    try {
      next = new URL(location, url).toString()
    } catch {
      return json({ ok: false, error: 'The server returned an invalid redirect location.' })
    }
    hops.push({ from: url.toString(), to: next, status: res.status })
    current = next
  }

  // Record usage for transparency (best-effort; RLS allows owner insert).
  await supabase.from('ai_usage').insert({ user_id: user.id, feature: 'scam-url-check', model: 'rule-based', ok: true }).then(() => {}, () => {})

  return json({ ok: true, hops, finalUrl: current, note: 'This checks redirects only — it does not prove a site is safe.' })
})
