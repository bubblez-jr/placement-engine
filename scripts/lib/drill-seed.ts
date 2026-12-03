import { randomUUID } from 'node:crypto'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import pg from 'pg'
import { SCENARIOS } from '../../src/data/households'
import { ukDate } from '../../src/engine/dates'
import { estimateProvider } from '../../src/travel/estimate'
import { addMember, createCouncil } from '../../server/admin'
import { createDb } from '../../server/db'
import { handleApi, type Deps } from '../../server/handler'
import type { StaffRole } from '../../src/engine/types'

// For the restore drill: put realistic synthetic activity into a database
// through the real API (two councils, decisions, placement steps, an export,
// a staff change, an anchor), and call the API against a restored copy.

const ISSUER = 'http://127.0.0.1:1/auth/v1'

export async function drillApi(apiUrl: string) {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true })
  const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid: 'drill', alg: 'ES256' }] }
  const deps: Deps = {
    config: {
      databaseUrl: apiUrl,
      supabaseUrl: 'http://127.0.0.1:1',
      issuer: ISSUER,
      audience: 'authenticated',
      jwksUrl: '',
      serviceRoleKey: null,
      allowNoMfa: false,
      cronSecret: 'drill-cron',
      idleMinutes: 30,
    },
    db: createDb(apiUrl, 4),
    keys: createLocalJWKSet(jwks),
    travel: estimateProvider,
    staffAdmin: { invite: async () => randomUUID() },
    now: () => new Date(),
    log: () => undefined,
  }
  const token = (sub: string) =>
    new SignJWT({ role: 'authenticated', aal: 'aal2' })
      .setProtectedHeader({ alg: 'ES256', kid: 'drill' })
      .setIssuer(ISSUER)
      .setAudience('authenticated')
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(privateKey)
  const call = async (op: string, sub: string | null, input: unknown = {}, method: 'GET' | 'POST' = 'POST', headers: Record<string, string> = {}) => {
    const res = await handleApi(
      new Request(`http://local/api/v1?op=${op}`, {
        method,
        headers: { ...headers, ...(sub ? { authorization: `Bearer ${await token(sub)}` } : {}), 'content-type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({ input }) : undefined,
      }),
      deps,
    )
    const body = await res.json()
    if (!res.ok) throw new Error(`${op}: ${res.status} ${JSON.stringify(body).slice(0, 300)}`)
    return body
  }
  return { call, close: () => deps.db.end() }
}

export async function seedDrill(ownerUrl: string, apiUrl: string) {
  const owner = new pg.Client({ connectionString: ownerUrl })
  await owner.connect()
  const api = await drillApi(apiUrl)
  const people: Record<string, { council: string; officer: string; admin: string; auditor: string }> = {}
  try {
    for (const name of ['Drill Borough A (synthetic)', 'Drill Borough B (synthetic)']) {
      const { id } = await createCouncil(owner, { name, syntheticInventory: true })
      const p = { council: id, officer: randomUUID(), admin: randomUUID(), auditor: randomUUID() }
      for (const [role, userId] of [
        ['ta_officer', p.officer],
        ['admin', p.admin],
        ['auditor', p.auditor],
      ] as [StaffRole, string][])
        await addMember(owner, { userId, councilId: id, email: `${userId}@drill.example`, name: `${role} ${name}`, role })
      people[name] = p
      const today = ukDate(new Date().toISOString())
      for (const [i, sc] of ['dialysis', 'outofhours', 'dialysis'].entries()) {
        const h = { ...SCENARIOS.find(s => s.id === sc)!.household(today), caseRef: `DRILL-${i}` }
        const s = await api.call('search', p.officer, { household: h })
        const search = s.state.data.searches.find((x: { id: string }) => x.id === s.result.searchId)
        if (sc !== 'dialysis') continue
        const d = await api.call('decide', p.officer, {
          searchId: search.id,
          input: {
            outcome: 'accepted',
            chosenPropertyId: search.recommendedId,
            reasonText: '',
            startDate: search.household.needFrom,
            confirmedFullListReviewed: true,
          },
          review: { resultsOpenedAt: new Date().toISOString(), propertiesOpened: [], comparisonOpened: false },
        })
        await api.call('transition', p.officer, {
          seq: d.result.seq,
          input: { action: 'confirm_provider', contactName: 'Front desk', providerReference: `DRILL-REF-${i}` },
        })
      }
      await api.call('export', p.auditor, { req: { format: 'placements_csv', delivery: 'clipboard' } })
      await api.call('staff-update', p.admin, { userId: p.auditor, role: 'team_manager' })
    }
    await api.call('anchor', null, {}, 'GET', { authorization: 'Bearer drill-cron' })
  } finally {
    await owner.end()
    await api.close()
  }
  return people
}
