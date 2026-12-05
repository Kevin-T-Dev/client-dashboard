/**
 * Settings for the assistant function. Supabase provides SUPABASE_URL and the project keys to every
 * Edge Function automatically; GEMINI_API_KEY is set once under Edge Functions → Secrets.
 */
function get(...names: string[]): string | undefined {
  for (const name of names) {
    const value = Deno.env.get(name)?.trim()
    if (value) return value
  }
  return undefined
}

/**
 * Supabase now provides public keys as SUPABASE_PUBLISHABLE_KEYS, a JSON dictionary such as
 * {"default":"sb_publishable_…"}. Fall back to the legacy SUPABASE_ANON_KEY, or a PUBLISHABLE_KEY secret.
 */
function publishableKey(): string | undefined {
  const raw = get('SUPABASE_PUBLISHABLE_KEYS')
  if (raw) {
    try {
      const keys = JSON.parse(raw) as Record<string, unknown>
      const key = typeof keys.default === 'string' ? keys.default : Object.values(keys).find((v) => typeof v === 'string')
      if (typeof key === 'string' && key) return key
    } catch {
      // Not JSON: fall through to the other names.
    }
  }
  return get('SUPABASE_ANON_KEY', 'PUBLISHABLE_KEY')
}

export const config = {
  geminiKey: get('GEMINI_API_KEY') ?? '',
  /** Tried first: the smarter model, but the free tier allows only about 20 requests a day. */
  geminiModel: get('GEMINI_MODEL') ?? 'gemini-flash-latest',
  /**
   * Tried in order when the model before runs out of free quota. Google counts the free daily quota per
   * model, so each extra model adds headroom at no cost. Override with a comma-separated
   * GEMINI_FALLBACK_MODELS secret. A model Google has retired is skipped automatically.
   */
  geminiFallbackModels: (
    get('GEMINI_FALLBACK_MODELS', 'GEMINI_FALLBACK_MODEL') ?? 'gemini-flash-lite-latest,gemini-2.5-flash,gemini-2.5-flash-lite'
  )
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean),
  supabaseUrl: get('SUPABASE_URL') ?? '',
  /** Public key used to act as the signed-in user, so Row Level Security still applies. */
  supabaseKey: publishableKey() ?? '',
  allowedOrigins: (get('ALLOWED_ORIGINS') ?? 'https://kelly-dashboard.onrender.com,http://localhost:5173')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean),
  /** Messages each user may send per hour. Protects the free Gemini quota. */
  hourlyLimit: Number(get('HOURLY_LIMIT') ?? 30),
}

/** Names of settings that are missing, so a misconfigured deploy fails with a clear log line. */
export function missingConfig(): string[] {
  const missing: string[] = []
  if (!config.geminiKey) missing.push('GEMINI_API_KEY')
  if (!config.supabaseUrl) missing.push('SUPABASE_URL')
  if (!config.supabaseKey) missing.push('SUPABASE_PUBLISHABLE_KEYS (or a PUBLISHABLE_KEY secret)')
  return missing
}
