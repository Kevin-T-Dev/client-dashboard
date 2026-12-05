import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

/**
 * Local runs read server/.env, then the repo's root .env. Real environment variables
 * (Render's Environment page) always win, and a file never overwrites a value already set.
 */
for (const rel of ['../.env', '../../.env']) {
  const path = fileURLToPath(new URL(rel, import.meta.url))
  if (!existsSync(path)) continue
  for (const [key, value] of Object.entries(parseEnv(readFileSync(path, 'utf8')))) {
    if (process.env[key] === undefined && value !== undefined) process.env[key] = value
  }
}

function pick(...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = process.env[key]?.trim()
    if (value) return value
  }
  return undefined
}

function required(name: string, ...keys: string[]): string {
  const value = pick(...keys)
  if (!value) {
    console.error(`Missing ${name}. Set ${keys.join(' or ')} in server/.env or on Render.`)
    process.exit(1)
  }
  return value
}

export const env = {
  geminiKey: required('the Gemini API key', 'GEMINI_API_KEY'),
  geminiModel: pick('GEMINI_MODEL') ?? 'gemini-flash-latest',
  supabaseUrl: required('the Supabase URL', 'SUPABASE_URL', 'VITE_SUPABASE_URL'),
  supabaseKey: required(
    'the Supabase publishable key',
    'SUPABASE_PUBLISHABLE_KEY',
    'VITE_SUPABASE_PUBLISHABLE_KEY',
    'VITE_SUPABASE_ANON_KEY',
  ),
  allowedOrigins: (pick('ALLOWED_ORIGINS') ?? 'http://localhost:5173,https://kelly-dashboard.onrender.com')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean),
  port: Number(pick('PORT') ?? 3000),
  /** Messages each user may send per hour. Protects the free Gemini quota. */
  hourlyLimit: Number(pick('HOURLY_LIMIT') ?? 30),
}
