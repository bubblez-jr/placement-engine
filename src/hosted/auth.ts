import { AuthClient, type Session } from '@supabase/auth-js'
import { SUPABASE_ANON_KEY, SUPABASE_URL } from './config'

// Sign-in through Supabase Auth: email and password, then a TOTP code from an
// authenticator app. The session lives in this tab only (sessionStorage).
// The server checks every token itself; nothing here decides who someone is.

/** Read before the client starts: an invitation or password-reset link lands with its type in the URL. */
export const ARRIVED_BY = ((): 'invite' | 'recovery' | null => {
  try {
    const h = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    const t = h.get('type')
    return t === 'invite' || t === 'recovery' ? t : null
  } catch {
    return null
  }
})()

export const auth = new AuthClient({
  url: `${SUPABASE_URL}/auth/v1`,
  headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
  storageKey: 'placement-engine/hosted-auth',
  storage: window.sessionStorage,
  persistSession: true,
  autoRefreshToken: true,
  detectSessionInUrl: true,
  flowType: 'implicit',
})

export async function accessToken(): Promise<string | null> {
  const { data } = await auth.getSession()
  return data.session?.access_token ?? null
}

export type Stage =
  | { kind: 'signed_out'; notice?: string }
  | { kind: 'set_password'; reason: 'invite' | 'recovery' }
  | { kind: 'enrol' }
  | { kind: 'challenge'; factorId: string }
  | { kind: 'ready'; session: Session }

/** Where a session stands: signed out, needs a password, needs a second step, or done. */
export async function stageOf(arrivedBy: 'invite' | 'recovery' | null): Promise<Stage> {
  const { data } = await auth.getSession()
  if (!data.session) return { kind: 'signed_out' }
  if (arrivedBy) return { kind: 'set_password', reason: arrivedBy }
  const aal = await auth.mfa.getAuthenticatorAssuranceLevel()
  if (aal.error) return { kind: 'signed_out', notice: 'Your sign-in could not be checked. Sign in again.' }
  if (aal.data.currentLevel === 'aal2') return { kind: 'ready', session: data.session }
  const factors = await auth.mfa.listFactors()
  const totp = factors.data?.totp?.[0]
  if (totp) return { kind: 'challenge', factorId: totp.id }
  return { kind: 'enrol' }
}
