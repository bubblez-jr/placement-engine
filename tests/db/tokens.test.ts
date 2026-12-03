import { randomUUID } from 'node:crypto'
import { SignJWT, generateKeyPair, UnsecuredJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { handleApi } from '../../server/handler'
import { harness, ISSUER, makeKeys, signToken, type Harness, type TestCouncil } from './harness'

// Sign-in is real security in hosted mode: the API verifies every token
// itself and takes council and role from the membership table only.

let h: Harness
let A: TestCouncil
beforeAll(async () => {
  h = await harness()
  A = await h.council('A', { roles: ['ta_officer', 'admin'] })
})
afterAll(() => h.close())

const officer = () => A.by.ta_officer
const session = (token: string | null) => h.call('session', token)

describe('token verification', () => {
  it('a good token, with two-step verification, from an active member: signed in', async () => {
    const r = await session(officer().token)
    expect(r.status).toBe(200)
    expect((r.body.user as { role: string }).role).toBe('ta_officer')
  })

  const cases: [string, () => Promise<string | null>, number, string][] = [
    ['no token', async () => null, 401, 'no_token'],
    ['not a JWT', async () => 'not-a-token', 401, 'no_token'],
    ['expired', async () => signToken(h.keys, { sub: officer().userId }, { expiresIn: Math.floor(Date.now() / 1000) - 60 }), 401, 'expired'],
    ['another audience', async () => signToken(h.keys, { sub: officer().userId }, { audience: 'anon' }), 401, 'invalid_token'],
    ['another issuer', async () => signToken(h.keys, { sub: officer().userId }, { issuer: 'https://evil.example/auth/v1' }), 401, 'invalid_token'],
    ['no user id', async () => signToken(h.keys, {}), 401, 'invalid_token'],
    ['a user id that is not a user id', async () => signToken(h.keys, { sub: 'service_role' }), 401, 'invalid_token'],
    ['the anon or service role, not a signed-in user', async () => signToken(h.keys, { sub: officer().userId, role: 'service_role' }), 401, 'invalid_token'],
    [
      'signed with a different key that claims the same key id',
      async () => {
        const other = await makeKeys(h.keys.kid)
        return signToken(other, { sub: officer().userId })
      },
      401,
      'invalid_token',
    ],
    ['signed with an unknown key id', async () => signToken(await makeKeys('someone-else'), { sub: officer().userId }), 401, 'invalid_token'],
    ['wrong issuer', async () => signToken(h.keys, { sub: officer().userId }, { issuer: 'https://evil.example/auth/v1' }), 401, 'invalid_token'],
    ['wrong audience', async () => signToken(h.keys, { sub: officer().userId }, { audience: 'anon' }), 401, 'invalid_token'],
    ['the anon role', async () => signToken(h.keys, { sub: officer().userId, role: 'anon' }), 401, 'invalid_token'],
    ['a user id that is not a UUID', async () => signToken(h.keys, { sub: 'admin' }), 401, 'invalid_token'],
    ['no two-step verification (aal1)', async () => signToken(h.keys, { sub: officer().userId, aal: 'aal1' }), 401, 'mfa_required'],
    ['no aal claim at all', async () => signToken(h.keys, { sub: officer().userId, aal: undefined }), 401, 'mfa_required'],
    ['an unknown user', async () => signToken(h.keys, { sub: randomUUID() }), 403, 'not_member'],
    [
      'alg none',
      async () =>
        new UnsecuredJWT({ sub: officer().userId, role: 'authenticated', aal: 'aal2' })
          .setIssuer(ISSUER)
          .setAudience('authenticated')
          .setIssuedAt()
          .setExpirationTime('1h')
          .encode(),
      401,
      'no_token',
    ],
    [
      'HS256 signed with the public key as a secret (algorithm confusion)',
      async () => {
        const secret = new TextEncoder().encode(JSON.stringify(h.keys.jwks.keys[0]))
        return new SignJWT({ sub: officer().userId, role: 'authenticated', aal: 'aal2' })
          .setProtectedHeader({ alg: 'HS256', kid: h.keys.kid })
          .setIssuer(ISSUER)
          .setAudience('authenticated')
          .setIssuedAt()
          .setExpirationTime('1h')
          .sign(secret)
      },
      401,
      'invalid_token',
    ],
    [
      'an RSA key that is not the project’s',
      async () => {
        const { privateKey } = await generateKeyPair('RS256')
        return new SignJWT({ sub: officer().userId, role: 'authenticated', aal: 'aal2' })
          .setProtectedHeader({ alg: 'RS256', kid: h.keys.kid })
          .setIssuer(ISSUER)
          .setAudience('authenticated')
          .setIssuedAt()
          .setExpirationTime('1h')
          .sign(privateKey)
      },
      401,
      'invalid_token',
    ],
    [
      'a good token with a tampered payload',
      async () => {
        const [hd, , sig] = officer().token.split('.')
        const body = Buffer.from(
          JSON.stringify({ sub: A.by.admin.userId, role: 'authenticated', aal: 'aal2', iss: ISSUER, aud: 'authenticated', exp: 9e9, iat: 1 }),
        ).toString('base64url')
        return `${hd}.${body}.${sig}`
      },
      401,
      'invalid_token',
    ],
  ]
  for (const [name, make, status, code] of cases) {
    it(`refused: ${name}`, async () => {
      const r = await session(await make())
      expect(r.status, r.text).toBe(status)
      expect(r.body.code).toBe(code)
      expect(r.text).not.toContain(A.marker)
    })
  }

  it('a deactivated member is refused at once, with a token issued before', async () => {
    const m = await h.member(A.id, 'ta_officer')
    expect((await session(m.token)).status).toBe(200)
    await h.owner.query(`update placement.members set active = false where user_id = $1`, [m.userId])
    const r = await session(m.token)
    expect(r.status).toBe(403)
    expect(r.body.code).toBe('not_member')
    expect((await h.call('state', m.token)).status).toBe(403)
  })

  it('role and council come from the membership table, not from anything in the token', async () => {
    const forged = await signToken(h.keys, {
      sub: officer().userId,
      user_role: 'admin',
      app_metadata: { role: 'admin', council_id: randomUUID() },
      user_metadata: { role: 'admin' },
    })
    const r = await session(forged)
    expect((r.body.user as { role: string }).role).toBe('ta_officer')
    const staff = await h.call('staff', forged)
    expect(staff.status).toBe(403)
  })

  it('without two-step verification only a member the owner marked exempt passes, and only where the server allows it (local development)', async () => {
    const exempt = await h.member(A.id, 'ta_officer', { mfaExempt: true })
    const aal1 = await signToken(h.keys, { sub: exempt.userId, aal: 'aal1' })
    expect((await session(aal1)).body.code).toBe('mfa_required') // the server does not allow it
    const local = { ...h.deps, config: { ...h.deps.config, allowNoMfa: true } }
    const call = async (token: string) => {
      const res = await handleApi(new Request('http://local/api/v1?op=session', { headers: { authorization: `Bearer ${token}` } }), local)
      return { status: res.status, body: await res.json() }
    }
    expect((await call(aal1)).status).toBe(200)
    // A member who is not exempt is still refused, by the database, even when the server would allow it.
    const notExempt = await signToken(h.keys, { sub: officer().userId, aal: 'aal1' })
    expect((await call(notExempt)).body.code).toBe('mfa_required')
  })

  it('the setting that allows aal1 is never honoured on a Vercel deployment', async () => {
    const { readConfig } = await import('../../server/config')
    const base = { DATABASE_URL: 'postgres://x', SUPABASE_URL: 'https://abc.supabase.co', AUTH_ALLOW_NO_MFA: '1' }
    expect((readConfig(base) as { config: { allowNoMfa: boolean } }).config.allowNoMfa).toBe(true)
    for (const VERCEL_ENV of ['production', 'preview'])
      expect((readConfig({ ...base, VERCEL_ENV }) as { config: { allowNoMfa: boolean } }).config.allowNoMfa).toBe(false)
  })
})
