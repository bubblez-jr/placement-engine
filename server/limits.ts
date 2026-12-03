import type { Tx } from './db'

// Request limits for the hosted API (phase D). Two layers:
//
//  - Before sign-in is checked, a small in-memory count of failed sign-ins per
//    address, per function instance. It costs no database work, so a flood of
//    bad tokens cannot turn into database load. Like any in-memory limit on a
//    serverless function, parallel instances count separately.
//  - Once the token is genuine, a count in Postgres (placement.rate_limits,
//    row-level security) shared by every instance: per member, per address
//    within the council, and a tighter one per member for the expensive
//    routes. Counted in its own transaction before the request runs.
//
// The limits are generous for an officer's real use (the screen refreshes
// about four times a minute) and are there to stop a stolen session or a
// script, not people. If the count cannot be taken, the request is refused
// (fails closed): it is the same database the request would need anyway.

export interface RateLimits {
  /** Requests a member may make per minute, any route */
  memberPerMinute: number
  /** Requests per minute from one address within one council, all members together */
  addressPerMinute: number
  /** Requests per minute a member may make to the expensive routes (searches, imports, exports, invitations, publishing) */
  heavyPerMinute: number
  /** Failed sign-ins per minute from one address, per function instance, before any database work */
  failedAuthPerMinute: number
}

export const DEFAULT_LIMITS: RateLimits = { memberPerMinute: 120, addressPerMinute: 600, heavyPerMinute: 20, failedAuthPerMinute: 30 }

export const WINDOW_SECONDS = 60

export type LimitHit = 'member' | 'address' | 'heavy'

/** Who is calling, for the limits only: the first forwarded address (Vercel sets it). Never logged or stored as such. */
export function clientAddress(req: Request): string {
  return (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim().slice(0, 100) || req.headers.get('x-real-ip')?.slice(0, 100) || 'unknown'
}

/** Seconds until the current window ends, for Retry-After. */
export function retryAfter(nowMs: number): number {
  return Math.max(1, WINDOW_SECONDS - (Math.floor(nowMs / 1000) % WINDOW_SECONDS))
}

/**
 * Count this request for the caller (under row-level security: only their own
 * council's counts). Returns which limit it went over, or null.
 */
export async function takeRequest(tx: Tx, who: { userId: string; address: string; heavy: boolean }, limits: RateLimits, at: Date): Promise<LimitHit | null> {
  const buckets: [LimitHit, string, number][] = [
    ['member', `member:${who.userId}`, limits.memberPerMinute],
    ['address', `address:${who.address}`, limits.addressPerMinute],
  ]
  if (who.heavy) buckets.push(['heavy', `heavy:${who.userId}`, limits.heavyPerMinute])
  const r = await tx.query<{ over: number }>('select placement.rate_take($1::text[], $2::int[], $3, $4) as over', [
    buckets.map(b => b[1]),
    buckets.map(b => b[2]),
    WINDOW_SECONDS,
    at.toISOString(),
  ])
  const over = r.rows[0]?.over ?? 0
  return over > 0 ? buckets[over - 1][0] : null
}

/** The per-instance count of failed sign-ins per address (no database). */
export interface FailedAuthCounter {
  /** True if this address is already over the limit this minute */
  blocked(address: string, nowMs: number): boolean
  /** Count one failed sign-in */
  fail(address: string, nowMs: number): void
}

export function failedAuthCounter(perMinute: number): FailedAuthCounter {
  const seen = new Map<string, number[]>()
  const recent = (a: string, now: number) => (seen.get(a) ?? []).filter(t => t > now - 60_000)
  return {
    blocked: (a, now) => recent(a, now).length >= perMinute,
    fail(a, now) {
      const r = recent(a, now)
      r.push(now)
      seen.set(a, r)
      // Forget addresses that have gone quiet, so the map stays small.
      if (seen.size > 5_000) for (const [k, v] of seen) if (!v.some(t => t > now - 60_000)) seen.delete(k)
    },
  }
}
