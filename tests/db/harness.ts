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
import { catchUp, cursorQuery, type Cursor, type SyncPage } from '../../src/hosted/sync'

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
  /**
   * The answer. Unless `raw` was asked for, an answer carrying a page of the council's state (`sync`) is followed up as
   * the browser does (src/hosted/sync.ts: GET state with the cursor until complete) and `state` is the merged copy.
   */
  body: Record<string, unknown> & {
    ok?: boolean
    code?: string
    message?: string
    result?: unknown
    state?: { revision: number; data: unknown }
    sync?: SyncPage
  }
  text: string
  /** Every answer this call took, the first included: status, size in bytes, the page */
  pages?: { status: number; bytes: number; sync?: SyncPage }[]
}

export interface CallOptions {
  method?: 'GET' | 'POST'
  basis?: number
  query?: string
  headers?: Record<string, string>
  /** The answer as sent: no follow-up pages, no merged state */
  raw?: boolean
  /** The cursor to send (a command's `have`, or the state query) */
  have?: Cursor
  /** A smaller page budget for this call (as API_PAGE_BYTES does on a local run) */
  pageBytes?: number
}

export interface Harness {
  deps: Deps
  keys: Keys
  owner: pg.Pool
  superuser: pg.Pool
  invited: string[]
  call(op: string, token: string | null, input?: Record<string, unknown>, opts?: CallOptions): Promise<ApiReply>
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
  pageBytes: 1_500_000,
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
      const once = async (op: string, input: Record<string, unknown>, o: CallOptions): Promise<ApiReply> => {
        const method = o.method ?? (['session', 'state', 'verify', 'staff', 'travel', 'my-reminders'].includes(op) ? 'GET' : 'POST')
        const headers: Record<string, string> = { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(o.headers ?? {}) }
        const cursor = o.have && method === 'GET' ? `&${new URLSearchParams(cursorQuery(o.have))}` : ''
        const req = new Request(`http://local/api/v1?op=${encodeURIComponent(op)}${o.query ?? ''}${cursor}`, {
          method,
          headers: method === 'POST' ? { ...headers, 'content-type': 'application/json' } : headers,
          body:
            method === 'POST'
              ? JSON.stringify({ input, ...(o.basis !== undefined ? { basis: o.basis } : {}), ...(o.have ? { have: o.have } : {}) })
              : undefined,
        })
        const res = await handleApi(req, o.pageBytes ? { ...deps, config: { ...deps.config, pageBytes: o.pageBytes } } : deps)
        const text = await res.text()
        const body = JSON.parse(text)
        return { status: res.status, body, text, pages: [{ status: res.status, bytes: Buffer.byteLength(text), sync: body.sync }] }
      }
      const first = await once(op, input, o)
      if (o.raw || !first.body.sync) return first
      // As the browser does: ask until complete, then hand back the merged copy.
      const pages = first.pages!
      let texts = first.text
      const held = await catchUp(
        null,
        async c => {
          const r = await once('state', {}, { method: 'GET', have: c, pageBytes: o.pageBytes })
          if (r.status !== 200) throw new Error(`state page refused: ${r.text.slice(0, 300)}`)
          pages.push(...r.pages!)
          texts += r.text
          return r.body.sync!
        },
        { first: first.body.sync },
      )
      return { ...first, text: texts, pages, body: { ...first.body, state: { revision: held.revision, council: held.council, data: held.data } } }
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
