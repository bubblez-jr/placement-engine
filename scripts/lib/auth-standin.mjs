// TEST ONLY. A local stand-in for the parts of Supabase Auth's HTTP API that
// hosted mode uses, so the hosted build can be driven end to end without a
// Supabase project. Written from @supabase/auth-js's own requests and
// response handling (node_modules/@supabase/auth-js); it is not Supabase and
// proves nothing about Supabase itself. Users and factors live in memory.
//
// Endpoints: password and refresh-token grants, the user (read, set password),
// sign-out, TOTP enrolment, challenge and verify (which upgrades to aal2), the
// invitation endpoint (service key), password recovery, and the published keys.
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
function base32(buf) {
  let bits = ''
  for (const b of buf) bits += b.toString(2).padStart(8, '0')
  let out = ''
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)]
  return out
}
function unbase32(s) {
  let bits = ''
  for (const c of s.replace(/=+$/, '')) bits += B32.indexOf(c).toString(2).padStart(5, '0')
  const bytes = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(bytes)
}
/** RFC 6238 TOTP, SHA-1, 6 digits, 30-second steps (what authenticator apps use). */
export function totp(secret, at = Date.now(), step = 0) {
  const counter = Math.floor(at / 30_000) + step
  const msg = Buffer.alloc(8)
  msg.writeBigUInt64BE(BigInt(counter))
  const h = createHmac('sha1', unbase32(secret)).update(msg).digest()
  const o = h[h.length - 1] & 0xf
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]
  return String(n % 1_000_000).padStart(6, '0')
}

export async function createAuthStandin({ base, serviceKey }) {
  const issuer = `${base}/auth/v1`
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true })
  const kid = `standin-${randomUUID().slice(0, 8)}`
  const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' }] }
  const users = new Map() // id -> { id, email, password, factors: [{ id, secret, status, friendly_name }] }
  const refresh = new Map() // token -> { userId, aal }
  const challenges = new Map()

  const userJson = u => ({
    id: u.id,
    aud: 'authenticated',
    role: 'authenticated',
    email: u.email,
    email_confirmed_at: u.createdAt,
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: {},
    factors: u.factors.map(f => ({
      id: f.id,
      friendly_name: f.friendly_name,
      factor_type: 'totp',
      status: f.status,
      created_at: u.createdAt,
      updated_at: u.createdAt,
    })),
    created_at: u.createdAt,
    updated_at: u.createdAt,
  })
  async function session(u, aal) {
    const now = Math.floor(Date.now() / 1000)
    const access = await new SignJWT({
      email: u.email,
      role: 'authenticated',
      aal,
      amr:
        aal === 'aal2'
          ? [
              { method: 'totp', timestamp: now },
              { method: 'password', timestamp: now },
            ]
          : [{ method: 'password', timestamp: now }],
      session_id: randomUUID(),
      is_anonymous: false,
    })
      .setProtectedHeader({ alg: 'ES256', kid, typ: 'JWT' })
      .setIssuer(issuer)
      .setAudience('authenticated')
      .setSubject(u.id)
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(privateKey)
    const rt = randomBytes(16).toString('hex')
    refresh.set(rt, { userId: u.id, aal })
    return { access_token: access, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: rt, user: userJson(u) }
  }
  async function bearerUser(req) {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')
    if (!m) return null
    const parts = m[1].split('.')
    if (parts.length !== 3) return null
    try {
      const { jwtVerify, createLocalJWKSet } = await import('jose')
      const { payload } = await jwtVerify(m[1], createLocalJWKSet(jwks), { issuer })
      return { user: users.get(payload.sub), aal: payload.aal }
    } catch {
      return null
    }
  }
  const send = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(body === undefined ? '' : JSON.stringify(body))
  }
  const err = (res, status, code, msg) => send(res, status, { code: status, error_code: code, msg })

  return {
    issuer,
    addUser(email, password) {
      const u = { id: randomUUID(), email: email.toLowerCase(), password, factors: [], createdAt: new Date().toISOString() }
      users.set(u.id, u)
      return u.id
    },
    /** The link an invitation email would carry: the app's address with a session for the invited person. */
    async inviteLink(appUrl, email) {
      const u = [...users.values()].find(x => x.email === email.toLowerCase())
      if (!u) throw new Error(`no invited user ${email}`)
      const s = await session(u, 'aal1')
      return `${appUrl}#access_token=${s.access_token}&expires_at=${s.expires_at}&expires_in=3600&refresh_token=${s.refresh_token}&token_type=bearer&type=invite`
    },
    secretOf(email) {
      const u = [...users.values()].find(x => x.email === email.toLowerCase())
      return u?.factors.find(f => f.status === 'verified')?.secret ?? u?.factors.at(-1)?.secret ?? null
    },
    async handle(req, res, url, body) {
      const path = url.pathname.replace(/^\/auth\/v1/, '')
      const json = body ? JSON.parse(body || '{}') : {}
      if (req.method === 'GET' && path === '/.well-known/jwks.json') return send(res, 200, jwks)
      if (req.method === 'POST' && path === '/token') {
        const grant = url.searchParams.get('grant_type')
        if (grant === 'password') {
          const u = [...users.values()].find(x => x.email === String(json.email ?? '').toLowerCase())
          if (!u || !u.password || u.password !== json.password) return err(res, 400, 'invalid_credentials', 'Invalid login credentials')
          return send(res, 200, await session(u, 'aal1'))
        }
        if (grant === 'refresh_token') {
          const r = refresh.get(json.refresh_token)
          if (!r) return err(res, 400, 'refresh_token_not_found', 'Invalid Refresh Token')
          refresh.delete(json.refresh_token)
          return send(res, 200, await session(users.get(r.userId), r.aal))
        }
        return err(res, 400, 'unsupported_grant_type', 'unsupported grant')
      }
      if (path === '/invite' && req.method === 'POST') {
        if (req.headers.apikey !== serviceKey) return err(res, 401, 'no_authorization', 'service key required')
        const email = String(json.email ?? '').toLowerCase()
        if ([...users.values()].some(x => x.email === email)) return err(res, 422, 'email_exists', 'A user with this email address has already been registered')
        const id = this.addUser(email, null)
        return send(res, 200, userJson(users.get(id)))
      }
      if (path === '/recover' && req.method === 'POST') return send(res, 200, {})
      const who = await bearerUser(req)
      if (path === '/logout') return send(res, 204)
      if (!who?.user) return err(res, 401, 'bad_jwt', 'invalid JWT')
      const u = who.user
      if (path === '/user' && req.method === 'GET') return send(res, 200, userJson(u))
      if (path === '/user' && req.method === 'PUT') {
        if (json.password) u.password = json.password
        return send(res, 200, userJson(u))
      }
      if (path === '/factors' && req.method === 'POST') {
        const secret = base32(randomBytes(20))
        const f = { id: randomUUID(), secret, status: 'unverified', friendly_name: json.friendly_name }
        u.factors.push(f)
        const uri = `otpauth://totp/Placement%20Engine:${encodeURIComponent(u.email)}?secret=${secret}&issuer=Placement%20Engine`
        // Not a real QR code: the stand-in draws a labelled square. Supabase returns a real one.
        const qr = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 180 180"><rect width="180" height="180" fill="#fff"/><rect x="10" y="10" width="160" height="160" fill="none" stroke="#000" stroke-width="6"/><text x="90" y="96" font-size="14" text-anchor="middle" font-family="sans-serif">QR (stand-in)</text></svg>`
        return send(res, 200, { id: f.id, type: 'totp', friendly_name: f.friendly_name, totp: { qr_code: qr, secret, uri } })
      }
      const m = /^\/factors\/([^/]+)\/(challenge|verify)$/.exec(path)
      if (m && req.method === 'POST') {
        const f = u.factors.find(x => x.id === m[1])
        if (!f) return err(res, 404, 'mfa_factor_not_found', 'Factor not found')
        if (m[2] === 'challenge') {
          const id = randomUUID()
          challenges.set(id, { factorId: f.id, at: Date.now() })
          return send(res, 200, { id, type: 'totp', expires_at: Math.floor(Date.now() / 1000) + 300 })
        }
        const c = challenges.get(json.challenge_id)
        if (!c || c.factorId !== f.id) return err(res, 422, 'mfa_challenge_expired', 'Challenge not found')
        const ok = [-1, 0, 1].some(s => totp(f.secret, Date.now(), s) === String(json.code))
        if (!ok) return err(res, 422, 'mfa_verification_failed', 'Invalid TOTP code entered')
        challenges.delete(json.challenge_id)
        f.status = 'verified'
        return send(res, 200, await session(u, 'aal2'))
      }
      return err(res, 404, 'not_found', `stand-in has no ${req.method} ${path}`)
    },
  }
}
