import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose'

// Session tokens are verified here, by the API itself: the signature against
// the project's published keys (asymmetric only), expiry, issuer, audience,
// the `authenticated` role and a user id. Two-step verification (`aal2`) is
// checked by the caller, because a member may be exempt in local development.
// Nothing in the token decides a council or a role: those come from the
// membership table.

export type AuthCode = 'no_token' | 'invalid_token' | 'expired' | 'mfa_required' | 'not_member'

export class AuthError extends Error {
  readonly code: AuthCode
  constructor(code: AuthCode, message: string) {
    super(message)
    this.name = 'AuthError'
    this.code = code
  }
}

export interface Verified {
  userId: string
  aal: string
  claims: JWTPayload & Record<string, unknown>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const keySets = new Map<string, JWTVerifyGetKey>()
/** The project's published signing keys, fetched and cached by jose. */
export function remoteKeys(jwksUrl: string): JWTVerifyGetKey {
  let k = keySets.get(jwksUrl)
  if (!k) {
    k = createRemoteJWKSet(new URL(jwksUrl), { cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 })
    keySets.set(jwksUrl, k)
  }
  return k
}

export function bearer(req: Request): string | null {
  const h = req.headers.get('authorization') ?? ''
  const m = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(h.trim())
  return m ? m[1] : null
}

export async function verifyAccessToken(
  token: string | null,
  opts: { keys: JWTVerifyGetKey; issuer: string; audience: string; currentDate?: Date },
): Promise<Verified> {
  if (!token) throw new AuthError('no_token', 'Sign in first.')
  let payload: JWTPayload
  try {
    ;({ payload } = await jwtVerify(token, opts.keys, {
      issuer: opts.issuer,
      audience: opts.audience,
      algorithms: ['ES256', 'RS256'],
      requiredClaims: ['exp', 'sub', 'iat'],
      currentDate: opts.currentDate,
    }))
  } catch (e) {
    if (e instanceof errors.JWTExpired) throw new AuthError('expired', 'Your session has ended. Sign in again.')
    throw new AuthError('invalid_token', 'Your sign-in could not be checked. Sign in again.')
  }
  const p = payload as JWTPayload & Record<string, unknown>
  if (p.role !== 'authenticated' || typeof p.sub !== 'string' || !UUID.test(p.sub))
    throw new AuthError('invalid_token', 'Your sign-in could not be checked. Sign in again.')
  return { userId: p.sub.toLowerCase(), aal: typeof p.aal === 'string' ? p.aal : '', claims: p }
}
