// Hosted mode's server configuration, read from environment variables.
// Anything missing means "not configured": every route answers 503 and
// nothing is read or written. Nothing here falls back to an open default.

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
    },
  }
}
