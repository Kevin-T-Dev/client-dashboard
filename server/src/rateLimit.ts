import { env } from './env.ts'

const HOUR = 60 * 60 * 1000
const hits = new Map<string, number[]>()

/**
 * Sliding one-hour window per user, kept in memory. A restart (Render free instances
 * sleep when idle) resets it, which is fine for protecting a free quota.
 */
export function allow(userId: string): { ok: true } | { ok: false; retryAfterSec: number } {
  const now = Date.now()
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < HOUR)
  if (recent.length >= env.hourlyLimit) {
    hits.set(userId, recent)
    return { ok: false, retryAfterSec: Math.ceil((recent[0] + HOUR - now) / 1000) }
  }
  recent.push(now)
  hits.set(userId, recent)
  return { ok: true }
}
