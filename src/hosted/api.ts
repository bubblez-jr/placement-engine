import { OccupancyConflictError, type OccupiedPeriod } from '../engine/occupancy'
import { PermissionError, type Action } from '../engine/permissions'
import type { Issue } from '../engine/types'
import { ValidationError } from '../engine/validate'
import { API_BASE } from './config'

// The browser's side of the hosted API. Each call names an operation from the
// server's route table and sends the session token; refusals come back as the
// same error classes the demo's commands throw, so screens behave the same.

export type AuthCode = 'no_token' | 'invalid_token' | 'expired' | 'mfa_required' | 'not_member'

/** The session is no longer good: the app signs out and says why. */
export class SignedOutError extends Error {
  readonly code: AuthCode
  constructor(code: AuthCode, message: string) {
    super(message)
    this.name = 'SignedOutError'
    this.code = code
  }
}

/** The server refused because the council's data moved on since this screen was loaded. */
export interface StaleFlag {
  stale?: boolean
  /** Too many requests: seconds the server asked us to wait (429 with Retry-After) */
  retryAfter?: number
}

interface ErrorBody {
  ok: false
  code: string
  message: string
  issues?: Issue[]
  conflicts?: OccupiedPeriod[]
  stale?: boolean
}

const AUTH_CODES = new Set(['no_token', 'invalid_token', 'expired', 'mfa_required', 'not_member'])

export function errorFrom(op: string, body: ErrorBody | null, status: number, permission?: Action): Error & StaleFlag {
  const message = body?.message ?? `The server did not answer properly (${status}). Nothing was saved.`
  let e: Error & StaleFlag
  if (body && AUTH_CODES.has(body.code)) e = new SignedOutError(body.code as AuthCode, message)
  else if (body?.code === 'invalid' && body.issues) e = new ValidationError(body.issues)
  else if (body?.code === 'taken') e = new OccupancyConflictError(message, body.conflicts ?? [])
  else if (body?.code === 'forbidden') e = new PermissionError(permission ?? 'view_audit_log', message)
  else e = new Error(message)
  e.stale = body?.stale === true
  void op
  return e
}

export interface ApiClient {
  call<T>(op: string, opts?: CallOpts): Promise<T>
}

export interface CallOpts {
  input?: unknown
  method?: 'GET' | 'POST'
  query?: Record<string, string>
  basis?: number
  permission?: Action
  /** What the browser holds of the council's state (src/hosted/sync.ts): a command answers with what it lacks */
  have?: unknown
}

export function apiClient(getToken: () => Promise<string | null>, f: typeof fetch = (...a) => window.fetch(...a)): ApiClient {
  return {
    async call<T>(op: string, opts: CallOpts = {}) {
      const token = await getToken()
      if (!token) throw new SignedOutError('no_token', 'Sign in first.')
      const method = opts.method ?? 'POST'
      const q = new URLSearchParams({ op, ...(opts.query ?? {}) })
      let res: Response
      try {
        res = await f(`${API_BASE}/api/v1?${q}`, {
          method,
          headers: { Authorization: `Bearer ${token}`, ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
          body:
            method === 'POST'
              ? JSON.stringify({
                  input: opts.input ?? {},
                  ...(opts.basis !== undefined ? { basis: opts.basis } : {}),
                  ...(opts.have ? { have: opts.have } : {}),
                })
              : undefined,
          cache: 'no-store',
        })
      } catch {
        throw new Error('The service could not be reached. Check your connection; nothing was saved.')
      }
      let body: unknown = null
      try {
        body = await res.json()
      } catch {
        body = null
      }
      if (!res.ok || !(body as { ok?: boolean } | null)?.ok) {
        const e = errorFrom(op, body as ErrorBody | null, res.status, opts.permission)
        if (res.status === 429) e.retryAfter = Math.min(60, Math.max(1, Number(res.headers.get('retry-after')) || 5))
        throw e
      }
      return body as T
    },
  }
}
