// Hosted mode's server configuration, read from environment variables.
// Anything missing means "not configured": every route answers 503 and
// nothing is read or written. Nothing here falls back to an open default.

import { DEFAULT_LIMITS, type RateLimits } from './limits'
import { DEFAULT_PAGE_BYTES, MIN_PAGE_BYTES } from './sync'

export interface HostedConfig {
  /** Postgres connection as the `placement_api` login role (never the owner or a superuser) */
  databaseUrl: string
  /** https://<ref>.supabase.co, no trailing slash */
  supabaseUrl: string
  /** Token issuer: <supabaseUrl>/auth/v1 */
  issuer: string
  /** Token audience: `authenticated` */
  audience: string
  /** Where the project publishes its token signing keys */
  jwksUrl: string
  /** Supabase service role key, for staff invitations only. Absent: invitations are refused. */
  serviceRoleKey: string | null
  /** Local development only: an aal1 token may pass for a member the database owner marked mfa_exempt */
  allowNoMfa: boolean
  /** Vercel cron's bearer secret for the daily anchor */
  cronSecret: string | null
  /** Minutes of inactivity before the browser signs someone out (also sent to the browser) */
  idleMinutes: number
  /** Email reminders through Resend: both set, or reminders are logged as not sent */
  resendApiKey: string | null
  /** The sending address, on a domain verified with Resend: "Placement Engine <reminders@book-flo.com>" */
  emailFrom: string | null
  /** The app's public address, for the link in a reminder ("https://pilot.book-flo.com") */
  appUrl: string
  /** Local runs only: a stand-in for Resend on this machine. Never honoured on Vercel. */
  resendUrl: string | null
  /** Request limits (server/limits.ts); each can be lowered or raised by an environment variable */
  rateLimits: RateLimits
  /** Where every council's daily anchor is also emailed (the operator's copy outside the database); empty: none */
  anchorEmailTo: string[]
  /**
   * The most an answer carries of the council's state, in bytes of JSON (server/sync.ts): about 1.5 MB. Lower only on a
   * local run (API_PAGE_BYTES, to exercise paging); never on Vercel, where a smaller page only means more requests.
   */
  pageBytes: number
}

export type ConfigResult = { ok: true; config: HostedConfig } | { ok: false; missing: string[] }

export type Env = Record<string, string | undefined>

/** The link in reminders: APP_URL if it is a plain https origin, else the Vercel production address, else a placeholder that says so. */
function appUrlOf(env: Env): string {
  const set = (env.APP_URL ?? '').trim().replace(/\/+$/, '')
  if (/^https:\/\/[^/\s]+$/.test(set) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(set)) return set
  const prod = (env.VERCEL_PROJECT_PRODUCTION_URL ?? '').trim()
  return prod ? `https://${prod}` : 'https://placement.example (APP_URL is not set)'
}

const EMAIL = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/

/** A whole number from the environment within bounds, else the default. */
function limit(env: Env, name: string, fallback: number, max: number): number {
  const v = Number((env[name] ?? '').trim() || NaN)
  return Number.isInteger(v) && v >= 1 && v <= max ? v : fallback
}

/** A local run's page budget: API_PAGE_BYTES within bounds, never above the default. */
function pageBytesOf(env: Env): number {
  const v = Number((env.API_PAGE_BYTES ?? '').trim() || NaN)
  return Number.isInteger(v) && v >= MIN_PAGE_BYTES && v <= DEFAULT_PAGE_BYTES ? v : DEFAULT_PAGE_BYTES
}

export function readConfig(env: Env): ConfigResult {
  const missing: string[] = []
  const databaseUrl = (env.DATABASE_URL ?? '').trim()
  const supabaseUrl = (env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
  if (!databaseUrl) missing.push('DATABASE_URL')
  if (!supabaseUrl) missing.push('SUPABASE_URL')
  if (supabaseUrl && !/^https?:\/\/[^/]+$/.test(supabaseUrl)) missing.push('SUPABASE_URL (not a plain https://… origin)')
  if (supabaseUrl.startsWith('http://') && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(supabaseUrl)) missing.push('SUPABASE_URL (must be https)')
  if (missing.length) return { ok: false, missing }
  const deployed = env.VERCEL_ENV === 'production' || env.VERCEL_ENV === 'preview'
  const idle = Number(env.HOSTED_IDLE_MINUTES ?? '30')
  return {
    ok: true,
    config: {
      databaseUrl,
      supabaseUrl,
      issuer: `${supabaseUrl}/auth/v1`,
      audience: (env.SUPABASE_JWT_AUDIENCE ?? 'authenticated').trim() || 'authenticated',
      jwksUrl: `${supabaseUrl}/auth/v1/.well-known/jwks.json`,
      serviceRoleKey: (env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim() || null,
      // Never honoured on a Vercel deployment, whatever the variable says.
      allowNoMfa: !deployed && env.AUTH_ALLOW_NO_MFA === '1',
      cronSecret: (env.CRON_SECRET ?? '').trim() || null,
      idleMinutes: Number.isFinite(idle) && idle >= 5 && idle <= 240 ? Math.round(idle) : 30,
      resendApiKey: (env.RESEND_API_KEY ?? '').trim() || null,
      emailFrom: (env.REMINDER_EMAIL_FROM ?? '').trim() || null,
      appUrl: appUrlOf(env),
      resendUrl: !deployed && /^http:\/\/127\.0\.0\.1:\d+\/[\w/-]*$/.test((env.RESEND_API_URL ?? '').trim()) ? env.RESEND_API_URL!.trim() : null,
      rateLimits: {
        memberPerMinute: limit(env, 'RATE_LIMIT_MEMBER_PER_MINUTE', DEFAULT_LIMITS.memberPerMinute, 100_000),
        addressPerMinute: limit(env, 'RATE_LIMIT_ADDRESS_PER_MINUTE', DEFAULT_LIMITS.addressPerMinute, 100_000),
        heavyPerMinute: limit(env, 'RATE_LIMIT_HEAVY_PER_MINUTE', DEFAULT_LIMITS.heavyPerMinute, 100_000),
        failedAuthPerMinute: limit(env, 'RATE_LIMIT_FAILED_SIGNIN_PER_MINUTE', DEFAULT_LIMITS.failedAuthPerMinute, 100_000),
      },
      anchorEmailTo: (env.ANCHOR_EMAIL_TO ?? '')
        .split(',')
        .map(x => x.trim())
        .filter(x => EMAIL.test(x) && x.length <= 320)
        .slice(0, 5),
      pageBytes: deployed ? DEFAULT_PAGE_BYTES : pageBytesOf(env),
    },
  }
}
