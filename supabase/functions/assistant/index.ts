import { createClient } from 'npm:@supabase/supabase-js@2'
import { GeminiBusyError, parseChatRequest, reply } from './chat.ts'
import { config, missingConfig } from './config.ts'

/**
 * Kelly's AI assistant as a Supabase Edge Function. It replaces the Render server: same requests and
 * replies, but it never sleeps. Routes: GET …/assistant/health, POST …/assistant/chat.
 * Deploy with JWT verification off (--no-verify-jwt): the function checks the login itself, so it
 * works with Supabase's newer signing keys too.
 */

const MAX_BODY = 64 * 1024

function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = origin && config.allowedOrigins.includes(origin.replace(/\/$/, ''))
  return allowed
    ? {
        'Access-Control-Allow-Origin': origin!,
        Vary: 'Origin',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
        'Access-Control-Max-Age': '86400',
      }
    : {}
}

function json(status: number, body: unknown, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  })
}

type Auth = { ok: true; userId: string; token: string } | { ok: false; status: 401 | 403; error: string }

/** Only signed-in users whose profile is approved may chat: the same rule the dashboard applies. */
async function authenticate(req: Request): Promise<Auth> {
  const header = req.headers.get('authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  if (!token) return { ok: false, status: 401, error: 'signed-out' }

  // Acting as this user, so Row Level Security applies to everything below.
  const supabase = userClient(token)
  const { data, error } = await supabase.auth.getUser(token)
  if (error || !data.user) return { ok: false, status: 401, error: 'signed-out' }

  const { data: profile } = await supabase.from('profiles').select('approved').eq('id', data.user.id).maybeSingle()
  if (!(profile as { approved?: boolean } | null)?.approved) return { ok: false, status: 403, error: 'not-approved' }
  return { ok: true, userId: data.user.id, token }
}

function userClient(token: string) {
  return createClient(config.supabaseUrl, config.supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  })
}

/**
 * One message used from this user's hourly allowance. Kept in the database (assistant_take_turn),
 * because function instances share no memory. If that check itself fails, let the message through
 * rather than block Kelly.
 */
async function takeTurn(token: string): Promise<boolean> {
  const { data, error } = await userClient(token).rpc('assistant_take_turn', { hourly_limit: config.hourlyLimit })
  if (error) {
    console.error('Rate limit check failed (is the assistant_usage migration applied?):', error.message)
    return true
  }
  return data === true
}

async function readJson(req: Request): Promise<unknown | 'too-large'> {
  const text = await req.text()
  if (text.length > MAX_BODY) return 'too-large'
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin')
  const cors = corsHeaders(origin)
  // Browsers from other websites are refused; requests without an Origin (curl, health checks) pass.
  if (origin && !cors['Access-Control-Allow-Origin']) return json(403, { error: 'origin-not-allowed' }, {})
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })

  const path = new URL(req.url).pathname.replace(/\/$/, '')
  if (req.method === 'GET' && path.endsWith('/health')) return json(200, { ok: true }, cors)
  if (req.method !== 'POST' || !path.endsWith('/chat')) return json(404, { error: 'not-found' }, cors)

  const missing = missingConfig()
  if (missing.length) {
    console.error(`Missing settings: ${missing.join(', ')}. Add them under Edge Functions → Secrets.`)
    return json(500, { error: 'server-error' }, cors)
  }

  try {
    const auth = await authenticate(req)
    if (!auth.ok) return json(auth.status, { error: auth.error }, cors)
    if (!(await takeTurn(auth.token))) return json(429, { error: 'rate-limited' }, cors)

    const body = await readJson(req)
    if (body === 'too-large') return json(413, { error: 'too-large' }, cors)
    const request = parseChatRequest(body)
    if (typeof request === 'string') return json(400, { error: 'bad-request', message: request }, cors)

    const answer = await reply(request)
    if (!answer.reply) return json(502, { error: 'ai-failed' }, cors)
    return json(200, answer, cors)
  } catch (err) {
    if (err instanceof GeminiBusyError) return json(503, { error: 'busy' }, cors)
    console.error('Assistant request failed:', err)
    return json(502, { error: 'ai-failed' }, cors)
  }
})
