import { timingSafeEqual } from 'node:crypto'
import type { JWTVerifyGetKey } from 'jose'
import { ukDate } from '../src/engine/dates'
import { assertCan } from '../src/engine/permissions'
import type { CommandCtx } from '../src/store/commands'
import type { AppData } from '../src/store/data'
import { AuthError, bearer, remoteKeys, verifyAccessToken } from './auth'
import { readConfig, type Env, type HostedConfig } from './config'
import { asCaller, createDb, type Db } from './db'
import { ApiError, toErrorBody, type ErrorBody } from './errors'
import { CRON_OPS, routeFor, type RouteCtx } from './routes'
import { clientAddress, failedAuthCounter, retryAfter, takeRequest, type FailedAuthCounter } from './limits'
import { anchorLine, mailAnchors, takeAnchors } from './anchor'
import { supabaseStaffAdmin, type StaffAdmin } from './staff'
import { councilRow, loadCouncil, memberRow, persistChange, staffUser } from './state'
import { cursorFromQuery, jsonBytes, pageFor, parseCursor } from './sync'
import { serverTravel, type ServerTravel } from './travel'
import { resendSender, type EmailSender } from './email'
import { runReminders, sendUrgentAfterCommit } from './reminders'

// The hosted API as one function of a Request. api/v1.ts wires it to Vercel;
// the tests and the local stack call it directly. Order of checks: is hosted
// mode configured; is the route known; is the token genuine; is the caller an
// active member who completed two-step verification; may their role do this.
// Only then is anything read, under the caller's identity.
//
// Logging: the route, the status, an outcome code and timings. Never a body,
// a token, a name or a case detail.

export interface Deps {
  config: HostedConfig
  db: Db
  keys: JWTVerifyGetKey
  travel: ServerTravel
  staffAdmin: StaffAdmin
  now: () => Date
  log: (event: string, fields: Record<string, string | number | boolean>) => void
  newSearchId?: () => string
  /** Email for reminders: Resend, or a stand-in in tests and local runs */
  sender: EmailSender
  /** How long a command may spend sending urgent reminders after it has committed */
  urgentBudgetMs?: number
  /** Failed sign-ins per address, counted in this instance's memory before any database work */
  failedAuth?: FailedAuthCounter
}

export const MAX_BODY_BYTES = 4_000_000

let live: { env: string; deps: Deps } | null = null
/** Dependencies from the environment, built once per function instance. Null when hosted mode is not configured. */
export function liveDeps(env: Env): Deps | { missing: string[] } {
  const r = readConfig(env)
  if (!r.ok) return { missing: r.missing }
  const key = JSON.stringify(r.config)
  if (live?.env === key) return live.deps
  const deps: Deps = {
    config: r.config,
    db: createDb(r.config.databaseUrl),
    keys: remoteKeys(r.config.jwksUrl),
    travel: serverTravel(env),
    staffAdmin: supabaseStaffAdmin({ supabaseUrl: r.config.supabaseUrl, serviceRoleKey: r.config.serviceRoleKey }),
    sender: resendSender({ apiKey: r.config.resendApiKey, from: r.config.emailFrom, url: r.config.resendUrl }),
    failedAuth: failedAuthCounter(r.config.rateLimits.failedAuthPerMinute),
    now: () => new Date(),
    log: (event, fields) => console.log(JSON.stringify({ event, ...fields })),
  }
  live = { env: key, deps }
  return deps
}

/** Compare a presented secret without leaking how much of it matched. */
function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Every API answer: JSON, never cached or sniffed as anything else, never framed, and nothing else loaded by it. */
export const API_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
}
const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...API_HEADERS, ...extra } })

/** Raised when a request goes over a limit: answered 429 with Retry-After. */
class LimitError extends ApiError {
  readonly retryAfter: number
  constructor(retryAfter: number) {
    super(429, 'rate_limited', 'Too many requests in a short time. Wait a minute, then try again. Nothing was saved.')
    this.retryAfter = retryAfter
  }
}

function searchIdFactory(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  return `S-${Date.now().toString(36).toUpperCase()}-${[...bytes]
    .map(b => b.toString(36).padStart(2, '0'))
    .join('')
    .slice(0, 8)
    .toUpperCase()}`
}

/**
 * The request body as text, read a piece at a time and abandoned as soon as it
 * passes `max` bytes, whatever Content-Length said (a client can leave it out
 * or lie). Null if it is too large.
 */
async function readCapped(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get('content-length') ?? '0') > max) return null
  if (!req.body) return ''
  const reader = req.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    parts.push(value)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const p of parts) {
    all.set(p, at)
    at += p.byteLength
  }
  return new TextDecoder().decode(all)
}

async function readBody(req: Request): Promise<Record<string, unknown>> {
  const text = await readCapped(req, MAX_BODY_BYTES)
  if (text === null) throw new ApiError(413, 'too_large', 'That is too large to send in one go.')
  if (!text) return {}
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    throw new ApiError(400, 'bad_request', 'The request was not valid JSON.')
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ApiError(400, 'bad_request', 'The request must be a JSON object.')
  return v as Record<string, unknown>
}

/** Handle one API request. `deps` is null when hosted mode is not configured. */
export async function handleApi(req: Request, deps: Deps | { missing: string[] }): Promise<Response> {
  const started = Date.now()
  const url = new URL(req.url, 'http://local')
  const op = url.searchParams.get('op')
  const knownOp = op && (routeFor(op) || (CRON_OPS as readonly string[]).includes(op)) ? op : 'unknown'
  const done = (status: number, body: unknown, code: string, extra: Record<string, string> = {}) => {
    // Only a known operation's name is logged: anything else a caller puts in the query string is not.
    if ('log' in deps) deps.log('api', { op: knownOp, status, code, ms: Date.now() - started })
    return json(status, body, extra)
  }
  if (!('config' in deps))
    return done(503, { ok: false, code: 'not_configured', message: 'Hosted mode is not set up on this deployment.' } satisfies ErrorBody, 'not_configured')

  // The scheduled jobs (Vercel cron): authenticated by their own secret, never a member's token; GET only, as Vercel sends.
  // A cron secret is not a session: it opens these two jobs and nothing else (bearer() refuses it as a token).
  if (op && (CRON_OPS as readonly string[]).includes(op)) {
    const secret = deps.config.cronSecret
    if (!secret || !sameText(req.headers.get('authorization') ?? '', `Bearer ${secret}`))
      return done(401, { ok: false, code: 'invalid_token', message: 'Not allowed.' } satisfies ErrorBody, 'invalid_token')
    if (req.method !== 'GET') return done(405, { ok: false, code: 'method_not_allowed', message: 'Use GET.' } satisfies ErrorBody, 'method_not_allowed')
  }

  // The scheduled reminder run: as placement_reminder, which can only call its four functions.
  if (op === 'reminders') {
    try {
      const counts = await runReminders(deps.db, { sender: deps.sender, appUrl: deps.config.appUrl, log: deps.log }, deps.now().toISOString())
      return done(200, { ok: true, emailConfigured: deps.sender.configured, ...counts }, 'ok')
    } catch (e) {
      const { status, body } = toErrorBody(e)
      return done(status, body, body.code)
    }
  }

  // The daily anchor, as placement_anchor; then its copies outside the database: this answer, the log, and email.
  if (op === 'anchor') {
    try {
      const anchors = await takeAnchors(deps.db)
      // One log line per council: the council id, record number and hash, so the platform's log holds a copy too.
      for (const a of anchors) deps.log('anchor', { line: anchorLine(a) })
      const mailed = await mailAnchors(anchors, deps.config.anchorEmailTo, deps.sender, ukDate(deps.now().toISOString()))
      deps.log('anchor-email', { sent: mailed.sent, failed: mailed.failed, codes: mailed.codes.join(',') })
      return done(
        200,
        {
          ok: true,
          anchored: anchors.length,
          anchors: anchors.map(a => ({ councilId: a.councilId, seq: a.seq, rowHash: a.rowHash, anchoredAt: a.anchoredAt, line: anchorLine(a) })),
          emailed: mailed,
        },
        'ok',
      )
    } catch (e) {
      const { status, body } = toErrorBody(e)
      return done(status, body, body.code)
    }
  }

  const route = routeFor(op)
  if (!route) return done(404, { ok: false, code: 'unknown_route', message: 'No such operation.' } satisfies ErrorBody, 'unknown_route')
  if (req.method !== route.method)
    return done(405, { ok: false, code: 'method_not_allowed', message: `Use ${route.method}.` } satisfies ErrorBody, 'method_not_allowed')

  let revisionSeen: number | null = null
  let after: { councilId: string; name: string; data: AppData; now: string } | null = null
  let claimsSeen: Record<string, unknown> | null = null
  let basis: number | null = null
  const address = clientAddress(req)
  try {
    // An address that keeps failing to sign in is turned away before any work (this instance's count, no database).
    if (deps.failedAuth?.blocked(address, Date.now())) throw new LimitError(retryAfter(Date.now()))
    // Who is asking, before anything else is read.
    let verified: Awaited<ReturnType<typeof verifyAccessToken>>
    try {
      verified = await verifyAccessToken(bearer(req), {
        keys: deps.keys,
        issuer: deps.config.issuer,
        audience: deps.config.audience,
        currentDate: deps.now(),
      })
    } catch (e) {
      deps.failedAuth?.fail(address, Date.now())
      throw e
    }
    if (verified.aal !== 'aal2' && !deps.config.allowNoMfa) throw new AuthError('mfa_required', 'Finish signing in with your authenticator app code.')
    claimsSeen = verified.claims

    // Count the request (its own small transaction, so a refused command still counts): per member, per address, and the
    // expensive routes per member. Only for an active member with two-step verification; anyone else is refused below.
    const at = deps.now()
    const hit = await asCaller(deps.db, { claims: verified.claims, write: true }, tx =>
      takeRequest(tx, { userId: verified.userId, address, heavy: !!route.heavy }, deps.config.rateLimits, at),
    )
    if (hit) {
      deps.log('limit', { op: knownOp, limit: hit })
      throw new LimitError(retryAfter(at.getTime()))
    }

    const body = route.method === 'POST' ? await readBody(req) : {}
    basis = Number.isInteger(body.basis) ? (body.basis as number) : null
    const input = route.method === 'POST' ? ((body.input && typeof body.input === 'object' ? body.input : {}) as Record<string, unknown>) : {}
    // What the browser already holds (a hint, checked against the council's own chain): a write answers with what it lacks.
    const have = route.write ? parseCursor(body.have) : op === 'state' ? cursorFromQuery(url.searchParams) : null

    const out = await asCaller(deps.db, { claims: verified.claims, write: route.write }, async tx => {
      // Council and role come from the membership table, as row-level security lets the caller see it.
      const me = await memberRow(tx, verified.userId)
      if (!me && verified.aal !== 'aal2') throw new AuthError('mfa_required', 'Finish signing in with your authenticator app code.')
      if (!me)
        throw new AuthError('not_member', 'Your account does not give you access to a council here, or it has been switched off. Ask your administrator.')
      if (verified.aal !== 'aal2' && !me.mfaExempt) throw new AuthError('mfa_required', 'Finish signing in with your authenticator app code.')
      const user = staffUser(me)
      if (route.permission) assertCan(user, route.permission)
      if (route.write) {
        const locked = await tx.query<{ c: string }>('select placement.lock_council() as c')
        if (locked.rows[0]?.c !== me.councilId) throw new AuthError('not_member', 'Your account does not give you access to this council.')
      }
      const council = await councilRow(tx, me.councilId)
      if (!council) throw new AuthError('not_member', 'Your account does not give you access to a council here.')
      revisionSeen = council.revision

      if (op === 'session')
        return {
          status: 200,
          payload: {
            ok: true,
            ...((await route.run({ tx, council, me } as RouteCtx, input)).result as object),
            idleMinutes: deps.config.idleMinutes,
            emailReminders: { configured: deps.sender.configured },
          },
        }
      if (op === 'state') {
        const known = Number(url.searchParams.get('known') ?? '-1')
        if (known === council.revision) return { status: 200, payload: { ok: true, unchanged: true, revision: council.revision } }
        return { status: 200, payload: { ok: true, sync: await pageFor(tx, council, have, { budget: deps.config.pageBytes }) } }
      }

      const now = deps.now().toISOString()
      const ctx: CommandCtx = { user, now, today: ukDate(now), liveData: !council.synthetic || undefined, hosted: true }
      const data = route.light ? ({} as AppData) : await loadCouncil(tx, council, { searchIds: route.searchIds?.(input) })
      const rc: RouteCtx = {
        tx,
        council,
        me,
        ctx,
        data,
        travel: deps.travel,
        staffAdmin: deps.staffAdmin,
        newSearchId: deps.newSearchId ?? searchIdFactory,
        emailConfigured: deps.sender.configured,
      }
      const result = await route.run(rc, input)
      if (!route.write || !result.data) return { status: 200, payload: { ok: true, result: result.result ?? null } }
      after = { councilId: council.id, name: council.name, data: result.data, now }
      await persistChange(tx, council.id, me.userId, data, result.data, { staffChange: route.staffChange, supplierChange: route.supplierChange })
      // The answer: the command's result and what the browser lacks, read back inside this transaction (it sees its own writes).
      const changed = (await councilRow(tx, council.id))!
      const out = result.result ?? null
      const sync = await pageFor(tx, changed, have, { budget: deps.config.pageBytes, reserved: jsonBytes(out) })
      return { status: 200, payload: { ok: true, result: out, sync } }
    })
    // After the commit: urgent reminders for this council. It cannot change or undo the officer's action, and it never throws.
    const committed = after as { councilId: string; name: string; data: AppData; now: string } | null
    // The answer waits for it at most the budget (a slow email service must not hold the officer's screen, or run the
    // function past its time limit); anything still in flight is claimed and is picked up by the next scheduled run.
    if (committed) {
      const budget = deps.urgentBudgetMs ?? 4_000
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        sendUrgentAfterCommit(
          fn => asCaller(deps.db, { claims: claimsSeen!, write: true }, fn),
          committed.councilId,
          { name: committed.name },
          committed.data,
          committed.now,
          { sender: deps.sender, appUrl: deps.config.appUrl, log: deps.log },
          { budgetMs: budget },
        ),
        new Promise(resolve => (timer = setTimeout(resolve, budget + 500))),
      ])
      clearTimeout(timer)
    }
    return done(out.status, out.payload, 'ok')
  } catch (e) {
    const { status, body } = toErrorBody(e)
    // Refused because the facts changed since the screen was loaded: say so, so the screen reloads.
    if (basis !== null && revisionSeen !== null && revisionSeen > basis && ['invalid', 'taken', 'refused', 'conflict', 'stale'].includes(body.code))
      body.stale = true
    return done(status, body, body.code, e instanceof LimitError ? { 'Retry-After': String(e.retryAfter) } : {})
  }
}
