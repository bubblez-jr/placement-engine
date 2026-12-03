import { OccupancyConflictError } from '../src/engine/occupancy'
import { PermissionError } from '../src/engine/permissions'
import { RefusedError, ValidationError } from '../src/engine/validate'
import { FactsChangedError } from '../src/engine/referenceImport'
import type { Issue } from '../src/engine/types'
import { AuthError } from './auth'
import { MisconfiguredError } from './db'
import { StaffAdminError } from './staff'
import { StateError } from './state'

// One place that turns what went wrong into a status, a code and plain words.
// The browser rebuilds the same error classes from the code, so screens
// behave exactly as they do in the demo. Internal errors never reach the
// browser in detail, and nothing here is logged except the code.

export type ErrorCode =
  | 'not_configured'
  | 'misconfigured'
  | 'unknown_route'
  | 'method_not_allowed'
  | 'bad_request'
  | 'too_large'
  | 'rate_limited'
  | AuthError['code']
  | 'forbidden'
  | 'invalid'
  | 'taken'
  | 'refused'
  | 'conflict'
  | 'stale'
  | 'not_found'
  | 'unavailable'
  | 'server_error'

export interface ErrorBody {
  ok: false
  code: ErrorCode
  message: string
  issues?: Issue[]
  conflicts?: unknown[]
  /** True when the council's data changed after the screen that sent this was loaded */
  stale?: boolean
}

/** An error the API raises on purpose, with its status and code. */
export class ApiError extends Error {
  readonly status: number
  readonly code: ErrorCode
  constructor(status: number, code: ErrorCode, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

const AUTH_STATUS: Record<AuthError['code'], number> = { no_token: 401, invalid_token: 401, expired: 401, mfa_required: 401, not_member: 403 }

export function toErrorBody(e: unknown): { status: number; body: ErrorBody } {
  if (e instanceof ApiError) return { status: e.status, body: { ok: false, code: e.code, message: e.message } }
  if (e instanceof AuthError) return { status: AUTH_STATUS[e.code], body: { ok: false, code: e.code, message: e.message } }
  if (e instanceof PermissionError) return { status: 403, body: { ok: false, code: 'forbidden', message: e.message } }
  if (e instanceof ValidationError) return { status: 422, body: { ok: false, code: 'invalid', message: e.message, issues: e.issues } }
  if (e instanceof FactsChangedError) return { status: 409, body: { ok: false, code: 'stale', message: e.message, stale: true } }
  if (e instanceof OccupancyConflictError) return { status: 409, body: { ok: false, code: 'taken', message: e.message, conflicts: e.conflicts } }
  if (e instanceof MisconfiguredError)
    return { status: 503, body: { ok: false, code: 'misconfigured', message: 'The service is not set up correctly. Tell the administrator.' } }
  if (e instanceof StaffAdminError) return { status: 502, body: { ok: false, code: 'unavailable', message: e.message } }
  if (e instanceof StateError)
    return { status: 500, body: { ok: false, code: 'server_error', message: 'Something went wrong on the server. Nothing was saved.' } }
  const pgMessage = typeof (e as { message?: unknown })?.message === 'string' ? (e as Error).message : ''
  if ((e as { code?: string })?.code === 'P0001' && pgMessage.startsWith('chain_conflict'))
    return {
      status: 409,
      body: { ok: false, code: 'conflict', message: 'Someone else saved a change at the same moment. Nothing of yours was saved: try again.' },
    }
  // A command's refusal carries a message written for the officer ("This task is already done.").
  if (e instanceof RefusedError) return { status: 400, body: { ok: false, code: 'refused', message: e.message } }
  // Anything else (a database or network failure, a bug) says nothing about what went wrong: its message could name internals.
  return { status: 500, body: { ok: false, code: 'server_error', message: 'Something went wrong on the server. Nothing was saved.' } }
}
