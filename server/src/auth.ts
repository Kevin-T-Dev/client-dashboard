import { createClient } from '@supabase/supabase-js'
import { env } from './env.ts'

export type AuthResult =
  | { ok: true; userId: string }
  | { ok: false; status: 401 | 403; error: 'signed-out' | 'not-approved' }

/** Cache successful checks briefly so each chat message doesn't cost two Supabase round trips. */
const cache = new Map<string, { userId: string; until: number }>()
const CACHE_MS = 5 * 60 * 1000

/**
 * Only signed-in users whose profile is approved may use the assistant: the same rule
 * the dashboard applies before it opens. The token is the user's Supabase access token.
 */
export async function authenticate(header: string | undefined): Promise<AuthResult> {
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : ''
  if (!token) return { ok: false, status: 401, error: 'signed-out' }

  const hit = cache.get(token)
  if (hit && hit.until > Date.now()) return { ok: true, userId: hit.userId }

  // A client acting as this user, so Row Level Security applies to the profile read.
  const supabase = createClient(env.supabaseUrl, env.supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  })

  const { data, error } = await supabase.auth.getUser(token)
  if (error || !data.user) return { ok: false, status: 401, error: 'signed-out' }

  const { data: profile } = await supabase
    .from('profiles')
    .select('approved')
    .eq('id', data.user.id)
    .maybeSingle()
  if (!(profile as { approved?: boolean } | null)?.approved) {
    return { ok: false, status: 403, error: 'not-approved' }
  }

  if (cache.size > 500) cache.clear()
  cache.set(token, { userId: data.user.id, until: Date.now() + CACHE_MS })
  return { ok: true, userId: data.user.id }
}
