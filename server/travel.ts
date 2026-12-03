import { handleTravelMatrix, handleTravelStatus, liveDeps as travelDeps, type Deps as TravelDeps } from '../api/_lib/handlers'
import { MAX_SEARCHES_PER_REQUEST } from '../api/_lib/traveltime'
import { createTravelTimeProvider } from '../src/travel/traveltime'
import type { TravelProvider } from '../src/travel/provider'
import type { IsoDate } from '../src/engine/types'
import type { Env } from './config'
import type { Tx } from './db'

// Journey times for searches run on the server (hosted mode). TravelTime is
// called from here, behind sign-in: the same provider the browser build uses,
// with its two requests answered in-process by the same handlers the public
// functions use. Each council has a daily allowance of TravelTime requests,
// counted in `travel_usage` before each call; once it is used up, or when
// TravelTime is not configured or fails, the search uses the labelled
// estimate and says why, exactly as the demo does.
//
// The count is taken in the search's own transaction, under the council's
// lock, by an atomic "add n if the total stays within the cap". If counting
// fails for any reason the call is not made (the estimate is used): the cap
// fails closed. A search that fails after its journeys were fetched rolls the
// count back with it; a search refuses an invalid household before any
// journey is fetched, so in practice that does not happen.

export const DEFAULT_DAILY_CAP = 500

export interface ServerTravel {
  /** Whether TravelTime keys are set on the server */
  configured: boolean
  /** TravelTime requests each council may make per UK day */
  dailyCap: number
  /** The provider for one council's search, counted against that council's cap for `day` (UK date) */
  forCouncil(tx: Tx, councilId: string, day: IsoDate): TravelProvider
}

/** The cap from the environment: a whole number from 0 (TravelTime never called) to 100,000; anything else is the default. */
export function dailyCapFrom(env: Env): number {
  const raw = (env.TRAVELTIME_DAILY_CAP_PER_COUNCIL ?? '').trim()
  const n = Number(raw)
  return raw !== '' && Number.isInteger(n) && n >= 0 && n <= 100_000 ? n : DEFAULT_DAILY_CAP
}

/** Reserve `n` requests for a council's day, atomically, only if the total stays within the cap. */
export async function reserveTravel(tx: Tx, councilId: string, day: IsoDate, n: number, cap: number): Promise<'ok' | 'capped' | 'error'> {
  if (n <= 0) return 'ok'
  if (n > cap) return 'capped'
  await tx.query('savepoint travel_usage')
  try {
    const r = await tx.query<{ requests: number }>(
      `insert into placement.travel_usage (council_id, day, requests) values ($1, $2, $3)
       on conflict (council_id, day) do update set requests = placement.travel_usage.requests + excluded.requests
       where placement.travel_usage.requests + excluded.requests <= $4
       returning requests`,
      [councilId, day, n, cap],
    )
    await tx.query('release savepoint travel_usage')
    return (r.rowCount ?? 0) > 0 ? 'ok' : 'capped'
  } catch {
    // Fail closed: no count, no call. The savepoint keeps the search's transaction usable.
    await tx.query('rollback to savepoint travel_usage').catch(() => undefined)
    return 'error'
  }
}

/** How many TravelTime requests a matrix call to the function will make. */
function vendorRequests(body: string): number {
  try {
    const d = (JSON.parse(body) as { destinations?: unknown[] }).destinations
    return Array.isArray(d) ? Math.max(1, Math.ceil(d.length / MAX_SEARCHES_PER_REQUEST)) : 1
  } catch {
    return 1
  }
}

const refusal = (status: number, code: 'daily_cap' | 'status_unavailable', message: string) =>
  new Response(JSON.stringify({ ok: false, code, message }), { status, headers: { 'Content-Type': 'application/json' } })

export function serverTravel(env: Env, opts: { fetch?: typeof fetch } = {}): ServerTravel {
  const base: TravelDeps = travelDeps({
    TRAVELTIME_APP_ID: env.TRAVELTIME_APP_ID,
    TRAVELTIME_API_KEY: env.TRAVELTIME_API_KEY,
    VERCEL_REGION: env.VERCEL_REGION,
  })
  // In-process: no public limiter (the cap replaces it), and the vendor fetch can be a stand-in for tests.
  const deps: TravelDeps = { ...base, limiter: undefined, ...(opts.fetch ? { fetch: opts.fetch } : {}) }
  const dailyCap = dailyCapFrom(env)
  const configured = !!(env.TRAVELTIME_APP_ID ?? '').trim() && !!(env.TRAVELTIME_API_KEY ?? '').trim()
  return {
    configured,
    dailyCap,
    forCouncil(tx, councilId, day) {
      const inProcess: typeof fetch = async (input, init) => {
        const req = new Request(new URL(String(input), 'http://in-process'), init)
        const path = new URL(req.url).pathname
        if (path === '/api/travel-status') return handleTravelStatus(req, deps)
        if (path === '/api/travel-matrix') {
          const body = await req.text()
          // Only a configured server spends anything; otherwise the handler answers "not configured" without a call.
          if (configured) {
            const held = await reserveTravel(tx, councilId, day, vendorRequests(body), dailyCap)
            if (held === 'capped') return refusal(429, 'daily_cap', 'This council’s daily allowance of TravelTime requests is used up')
            if (held === 'error') return refusal(503, 'status_unavailable', 'The use of TravelTime could not be counted, so it was not called')
          }
          return handleTravelMatrix(new Request(req.url, { method: 'POST', headers: req.headers, body }), deps)
        }
        return new Response(null, { status: 404 })
      }
      return createTravelTimeProvider({ fetch: inProcess })
    },
  }
}

/** A fixed provider for every council (tests, and local runs without TravelTime): nothing is counted. */
export function fixedTravel(p: TravelProvider): ServerTravel {
  return { configured: false, dailyCap: 0, forCouncil: () => p }
}

/** Today's use for one council, for the hosted status route. */
export async function travelUsage(tx: Tx, councilId: string, day: IsoDate): Promise<number> {
  const r = await tx.query<{ requests: number }>(`select requests from placement.travel_usage where council_id = $1 and day = $2`, [councilId, day])
  return r.rows[0]?.requests ?? 0
}
