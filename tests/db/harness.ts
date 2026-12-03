import { randomUUID } from 'node:crypto'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet, type JWTPayload } from 'jose'
import pg from 'pg'
import { inject } from 'vitest'
import { seedProperties, SUPPLIERS } from '../../src/data/properties'
import { ukDate } from '../../src/engine/dates'
import type { Property, StaffRole } from '../../src/engine/types'
import { estimateProvider } from '../../src/travel/estimate'
import { fixedTravel } from '../../server/travel'
import { standInSender, type EmailSender } from '../../server/email'
import { addMember, createCouncil } from '../../server/admin'
import type { HostedConfig } from '../../server/config'
import { createDb } from '../../server/db'
import { handleApi, type Deps } from '../../server/handler'
import type { StaffAdmin } from '../../server/staff'

// Test harness for the database suite: a key set we sign tokens with (standing
// in for the project's published keys), the API handler wired to the real
// Postgres as placement_api, and councils with one member per role.

export const ISSUER = 'http://127.0.0.1:54321/auth/v1'
export const AUDIENCE = 'authenticated'

export interface Keys {
  sign: CryptoKey
  jwks: JSONWebKeySet
  kid: string
}

export async function makeKeys(kid = 'test-key-1'): Promise<Keys> {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true })
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' }
  return { sign: privateKey, jwks: { keys: [jwk] }, kid }
}

export async function signToken(
  keys: Keys,
  claims: JWTPayload & Record<string, unknown>,
  opts: { expiresIn?: string | number; issuer?: string; audience?: string } = {},
) {
  return new SignJWT({ role: 'authenticated', aal: 'aal2', ...claims })
    .setProtectedHeader({ alg: 'ES256', kid: keys.kid, typ: 'JWT' })
    .setIssuer(opts.issuer ?? ISSUER)
    .setAudience(opts.audience ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(opts.expiresIn ?? '1h')
    .sign(keys.sign)
}

export const ROLE_ORDER: StaffRole[] = ['ta_officer', 'ooh_officer', 'team_manager', 'head_of_service', 'compliance_officer', 'auditor', 'admin']

export interface Member {
  userId: string
  role: StaffRole
  name: string
  token: string
}

export interface TestCouncil {
  id: string
  name: string
  /** One member per role, plus a second officer */
  by: Record<StaffRole, Member> & { officer2: Member }
  /** A string that appears in this council's data and nowhere else */
  marker: string
}

export interface ApiReply {
  status: number
  body: Record<string, unknown> & { ok?: boolean; code?: string; message?: string; result?: unknown; state?: { revision: number; data: unknown } }
  text: string
}

export interface Harness {
  deps: Deps
  keys: Keys
  owner: pg.Pool
  superuser: pg.Pool
  invited: string[]
  call(
    op: string,
    token: string | null,
    input?: Record<string, unknown>,
    opts?: { method?: 'GET' | 'POST'; basis?: number; query?: string; headers?: Record<string, string> },
  ): Promise<ApiReply>
  council(label: string, opts?: { properties?: (p: Property[]) => Property[]; synthetic?: boolean; roles?: StaffRole[] }): Promise<TestCouncil>
  member(council: string, role: StaffRole, opts?: { active?: boolean; mfaExempt?: boolean; name?: string }): Promise<Member>
  token(userId: string, claims?: Record<string, unknown>, opts?: Parameters<typeof signToken>[2]): Promise<string>
  close(): Promise<void>
}

export const testConfig = (over: Partial<HostedConfig> = {}): HostedConfig => ({
  databaseUrl: inject('dbApiUrl'),
  supabaseUrl: 'http://127.0.0.1:54321',
  issuer: ISSUER,
  audience: AUDIENCE,
  jwksUrl: `${ISSUER}/.well-known/jwks.json`,
  serviceRoleKey: 'test-service-key',
  allowNoMfa: false,
  cronSecret: 'test-cron-secret',
  idleMinutes: 30,
  resendApiKey: null,
  emailFrom: null,
  appUrl: 'https://placement.example',
  resendUrl: null,
  // High enough for the races and the route matrices; the limits themselves are tested with low ones (tests/db/limits.test.ts).
  rateLimits: { memberPerMinute: 100_000, addressPerMinute: 100_000, heavyPerMinute: 100_000, failedAuthPerMinute: 100_000 },
  anchorEmailTo: [],
  ...over,
})

export async function harness(opts: { poolSize?: number; config?: Partial<HostedConfig>; sender?: EmailSender } = {}): Promise<Harness> {
  const keys = await makeKeys()
  const owner = new pg.Pool({ connectionString: inject('dbOwnerUrl'), max: 4 })
  const superuser = new pg.Pool({ connectionString: inject('dbSuperUrl'), max: 2 })
  const invited: string[] = []
  const staffAdmin: StaffAdmin = {
    async invite(email) {
      invited.push(email)
      return randomUUID()
    },
  }
  const deps: Deps = {
    config: testConfig(opts.config),
    db: createDb(inject('dbApiUrl'), opts.poolSize ?? 12),
    keys: createLocalJWKSet(keys.jwks),
    travel: fixedTravel(estimateProvider),
    staffAdmin,
    now: () => new Date(),
    log: () => undefined,
    // No email key by default: urgent reminders after a command are logged as not sent, as on a site without email.
    sender: opts.sender ?? standInSender({ configured: false }),
  }
  const token = (userId: string, claims: Record<string, unknown> = {}, o: Parameters<typeof signToken>[2] = {}) =>
    signToken(keys, { sub: userId, email: `${userId}@example.test`, ...claims }, o)

  async function member(councilId: string, role: StaffRole, o: { active?: boolean; mfaExempt?: boolean; name?: string } = {}): Promise<Member> {
    const userId = randomUUID()
    const name = o.name ?? `${role} ${userId.slice(0, 6)}`
    await addMember(owner as unknown as pg.ClientBase, {
      userId,
      councilId,
      email: `${userId}@example.test`,
      name,
      role,
      team: 'Placements',
      active: o.active,
      mfaExempt: o.mfaExempt,
    })
    return { userId, role, name, token: await token(userId) }
  }

  return {
    deps,
    keys,
    owner,
    superuser,
    invited,
    token,
    member,
    async call(op, tok, input = {}, o = {}) {
      const method = o.method ?? (['session', 'state', 'verify', 'staff', 'travel', 'my-reminders'].includes(op) ? 'GET' : 'POST')
      const headers: Record<string, string> = { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(o.headers ?? {}) }
      const req = new Request(`http://local/api/v1?op=${encodeURIComponent(op)}${o.query ?? ''}`, {
        method,
        headers: method === 'POST' ? { ...headers, 'content-type': 'application/json' } : headers,
        body: method === 'POST' ? JSON.stringify({ input, ...(o.basis !== undefined ? { basis: o.basis } : {}) }) : undefined,
      })
      const res = await handleApi(req, deps)
      const text = await res.text()
      return { status: res.status, body: JSON.parse(text), text }
    },
    async council(label, o = {}) {
      const now = new Date().toISOString()
      const marker = `MARKER-${label}-${randomUUID().slice(0, 8)}`
      // Every council has the same property ids (so a guessed id is a real id elsewhere) but its own labels.
      const base = marked(marker)(seedProperties(ukDate(now), now))
      const properties = (o.properties ?? (p => p))(base)
      const client = await owner.connect()
      let id: string
      try {
        ;({ id } = await createCouncil(client, { name: `Council ${label} ${marker}`, synthetic: o.synthetic, properties, suppliers: SUPPLIERS, now }))
      } finally {
        client.release()
      }
      const by = {} as TestCouncil['by']
      for (const role of o.roles ?? ROLE_ORDER) by[role] = await member(id, role, { name: `${role} of ${marker}` })
      by.officer2 = await member(id, 'ta_officer', { name: `second officer of ${marker}` })
      return { id, name: `Council ${label} ${marker}`, by, marker }
    },
    async close() {
      await deps.db.end()
      await owner.end()
      await superuser.end()
    },
  }
}

/** A council whose every property and case carries its marker, so a leak shows up in any response. */
export function marked(marker: string) {
  return (ps: Property[]): Property[] => ps.map(p => ({ ...p, label: `${p.label} ${marker}`, address: `${p.address} ${marker}` }))
}
