import { handleTravelMatrix, handleTravelStatus, liveDeps as travelDeps } from '../api/_lib/handlers'
import { createTravelTimeProvider } from '../src/travel/traveltime'
import type { TravelProvider } from '../src/travel/provider'
import type { Env } from './config'

// Journey times for searches run on the server. The same provider the browser
// build uses, but its two requests are answered in-process by the same
// handlers the public functions use, so TravelTime is called from here (when
// its keys are set) and falls back to the labelled estimate otherwise.
// Phase C adds a per-council daily cap and records the use.
export function serverTravelProvider(env: Env): TravelProvider {
  const deps = travelDeps({ TRAVELTIME_APP_ID: env.TRAVELTIME_APP_ID, TRAVELTIME_API_KEY: env.TRAVELTIME_API_KEY, VERCEL_REGION: env.VERCEL_REGION })
  const inProcess: typeof fetch = async (input, init) => {
    const req = new Request(new URL(String(input), 'http://in-process'), init)
    const path = new URL(req.url).pathname
    if (path === '/api/travel-status') return handleTravelStatus(req, deps)
    if (path === '/api/travel-matrix') return handleTravelMatrix(req, deps)
    return new Response(null, { status: 404 })
  }
  return createTravelTimeProvider({ fetch: inProcess })
}
