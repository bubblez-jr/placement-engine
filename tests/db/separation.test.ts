import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { propertiesToCsv } from '../../src/data/csv'
import type { StaffRole } from '../../src/engine/types'
import type { AppData } from '../../src/store/data'
import { ROUTES, type RouteName } from '../../server/routes'
import type { Cursor } from '../../src/hosted/sync'
import { harness, type ApiReply, type CallOptions, type Harness, type Member, type TestCouncil } from './harness'
import { decided, household, moveIn, search, stateOf, today } from './flows'

// B.3: council B's data must be out of reach of every member of council A,
// through every route: guessed ids, B's ids in request bodies, list routes,
// and no leak of B's data in any response. Afterwards B's rows are exactly
// as they were. The test fails if a route is added without an attack here.

let h: Harness
let A: TestCouncil
let B: TestCouncil
let bState: AppData
let bOnly: { searchId: string; seq: number; lastSeq: number; taskId: string; propertyId: string; userId: string }

const snapshotOf = async (councilId: string) => {
  const q = async (sql: string) => (await h.owner.query(sql, [councilId])).rows
  return {
    head: await q(`select seq, row_hash from placement.chain_heads where council_id = $1`),
    chain: await q(`select seq, row_hash, payload from placement.chain_records where council_id = $1 order by seq`),
    properties: await q(`select id, body::text from placement.properties where council_id = $1 order by id`),
    suppliers: await q(`select id, body::text from placement.suppliers where council_id = $1 order by id`),
    members: await q(`select user_id, role, active, name from placement.members where council_id = $1 order by user_id`),
    policies: await q(`select version, hash from placement.policy_versions where council_id = $1 order by ord`),
    searches: await q(`select id from placement.searches where council_id = $1 order by id`),
    council: await q(`select name, active_policy_version, properties_version, revision from placement.councils where id = $1`),
  }
}

beforeAll(async () => {
  h = await harness()
  A = await h.council('A')
  // B-ONLY-1 copies P05, whose gas certificate has expired, so B has a task whose id names a property A does not have.
  B = await h.council('B', { properties: ps => [...ps, { ...ps.find(p => p.id === 'P05')!, id: 'B-ONLY-1', label: `B only ${ps[0].label}` }] })
  // B has more history than A, so B's record numbers do not exist in A.
  const start = today()
  for (let i = 0; i < 4; i++) await h.call('export', B.by.auditor.token, { req: { format: 'placements_csv', delivery: 'clipboard' } })
  const first = await search(h, B.by.ta_officer, household({ needFrom: start, caseRef: `B-CASE-${B.marker}` }))
  const d1 = await decided(h, B.by.ta_officer, first.search, first.search.recommendedId, start)
  await moveIn(h, B.by.ta_officer, d1.seq, start)
  const open = await search(h, B.by.ta_officer, household({ caseRef: `B-OPEN-${B.marker}` }))
  bState = stateOf(await h.call('state', B.by.ta_officer.token))
  const { tasksFrom } = await import('../../src/audit/records')
  const { activeRulesetOf } = await import('../../src/store/data')
  const tasks = tasksFrom(bState.chain, bState.properties, activeRulesetOf(bState), new Date().toISOString()).filter(t => t.status === 'open')
  bOnly = {
    searchId: open.id,
    seq: d1.seq,
    lastSeq: bState.chain.length,
    taskId: tasks.find(t => t.id.includes('B-ONLY-1'))!.id,
    propertyId: 'B-ONLY-1',
    userId: B.by.ta_officer.userId,
  }
  // A has a little history of its own.
  const a = await search(h, A.by.ta_officer, household())
  await decided(h, A.by.ta_officer, a.search, a.search.recommendedId)
})
afterAll(() => h.close())

const importText = () =>
  propertiesToCsv([{ ...bState.properties.find(p => p.id === 'P01')!, label: 'Imported by A', address: 'Imported by A (synthetic)', nightlyCharge: 99 }])
// B-ONLY-1 is B's: the file uses another id that looks like it, so a leak of B's id would show.
const bOnlyText = () =>
  propertiesToCsv([{ ...bState.properties.find(p => p.id === 'P01')!, id: 'A-ONLY-1', label: 'Imported by A', address: 'Imported by A (synthetic)' }])
const supplierText = () => `id,name,approved\n${bState.suppliers[0].id},Renamed by A,yes`

/** Everything that would show B's data in a response. */
const leaks = (r: ApiReply) =>
  [B.marker, B.id, bOnly.searchId, bOnly.propertyId, bOnly.userId, B.by.admin.userId, `B-CASE-${B.marker}`, `B-OPEN-${B.marker}`].filter(x =>
    r.text.includes(x),
  )

type Attack = {
  as: StaffRole
  input: () => Record<string, unknown> | Promise<Record<string, unknown>>
  expect: (r: ApiReply) => void
  /** Call options: B's cursor sent as if A's browser held B's chain */
  opts?: () => CallOptions
}

/** What a browser holding B's state would send: B's last record and hash, a search order B has. A cursor is a hint; for A it must start again from nothing. */
const bCursor = (): Cursor => ({ seq: bOnly.lastSeq, hash: bState.chain[bState.chain.length - 1].rowHash, searches: 1, base: 'a'.repeat(64) })
const freshStart = (r: ApiReply) => {
  expect(r.status, r.text).toBe(200)
  expect(r.pages![0].sync!.reset).toBe(true)
}

const refused = (r: ApiReply) => expect([400, 403, 404, 409, 422], r.text).toContain(r.status)
const ownCouncilOnly = (r: ApiReply) => expect(r.status, r.text).toBe(200)

/** Each route, attacked with B's ids by the member of A most able to use it. */
const ATTACKS: Record<RouteName, Attack[]> = {
  session: [{ as: 'admin', input: () => ({}), expect: ownCouncilOnly }],
  state: [
    { as: 'auditor', input: () => ({}), expect: ownCouncilOnly },
    // B's cursor: the same answer as no cursor (a fresh start of A), so it reveals nothing about B's chain.
    { as: 'auditor', input: () => ({}), opts: () => ({ have: bCursor() }), expect: freshStart },
  ],
  travel: [{ as: 'ta_officer', input: () => ({}), expect: ownCouncilOnly }],
  'my-reminders': [{ as: 'team_manager', input: () => ({}), expect: ownCouncilOnly }],
  search: [
    { as: 'ta_officer', input: () => ({ household: household({ caseRef: `B-CASE-${B.marker}` }), transferFrom: bOnly.seq + 50 }), expect: refused },
    { as: 'ta_officer', input: () => ({ household: household(), follows: bOnly.lastSeq }), expect: refused },
  ],
  decide: [
    {
      as: 'ta_officer',
      input: () => ({
        searchId: bOnly.searchId,
        input: { outcome: 'accepted', chosenPropertyId: bOnly.propertyId, reasonText: '', startDate: today(), confirmedFullListReviewed: true },
        review: { resultsOpenedAt: new Date().toISOString(), propertiesOpened: [], comparisonOpened: false },
      }),
      expect: refused,
    },
  ],
  consent: [{ as: 'ta_officer', input: () => ({ seq: bOnly.lastSeq, input: { status: 'given', givenBy: 'Adult 1', method: 'phone' } }), expect: refused }],
  transition: [
    {
      as: 'ta_officer',
      input: () => ({ seq: bOnly.lastSeq, input: { action: 'move_out', movedOutOn: today(), reason: 'x', destination: 'other_ta' } }),
      expect: refused,
    },
  ],
  extend: [
    { as: 'ta_officer', input: () => ({ seq: bOnly.lastSeq, input: { newEnd: '2027-06-01', reason: 'Attack from another council.' } }), expect: refused },
  ],
  approval: [
    { as: 'team_manager', input: () => ({ seq: bOnly.lastSeq, input: { outcome: 'approved', reason: 'Attack from another council.' } }), expect: refused },
  ],
  'out-of-hours': [{ as: 'ta_officer', input: () => ({ seq: bOnly.lastSeq, input: { reason: 'Attack from another council.' } }), expect: refused }],
  'notice-address': [
    {
      as: 'ta_officer',
      input: () => ({ seq: bOnly.seq, input: { notice: 's208', reason: 'Attack from another council, guessing a record.' } }),
      expect: refused,
    },
    {
      as: 'ta_officer',
      input: () => ({ seq: bOnly.lastSeq, input: { notice: 's213aa', reason: 'Attack from another council, guessing a record.' } }),
      expect: refused,
    },
  ],
  'task-complete': [
    { as: 'team_manager', input: () => ({ taskId: bOnly.taskId, input: { evidence: 'Attack from another council.', reference: 'X-1' } }), expect: refused },
  ],
  'task-reassign': [
    { as: 'team_manager', input: () => ({ taskId: bOnly.taskId, input: { to: { kind: 'role', role: 'ta_officer' }, note: 'Attack.' } }), expect: refused },
  ],
  'task-cancel': [{ as: 'team_manager', input: () => ({ taskId: bOnly.taskId, input: { reason: 'Attack from another council.' } }), expect: refused }],
  'publish-policy': [
    {
      as: 'head_of_service',
      input: () => ({
        draft: { ...bState.rulesets[0], councilName: `Hijacked ${B.marker}`.replace(B.marker, 'B'), version: '1.0' },
        equalityNote: 'An equality note long enough to pass the check.',
      }),
      // A may publish its own policy; it lands in A only.
      expect: r => expect([200, 409, 422], r.text).toContain(r.status),
    },
  ],
  'publish-subsidy': [
    { as: 'head_of_service', input: () => ({ input: { csv: 'brma,1_bed\nX,1', citation: 'x', sourceDate: '2011-01-01' } }), expect: refused },
  ],
  'import-preview': [
    // A preview of an update to a property id both councils have: worked out on A's inventory only.
    { as: 'compliance_officer', input: () => ({ text: importText(), mode: 'add' }), expect: ownCouncilOnly },
    // A file naming B's own property: for A it is simply a new property; nothing of B's is shown.
    { as: 'compliance_officer', input: () => ({ text: bOnlyText(), mode: 'replace' }), expect: r => expect([200], r.text).toContain(r.status) },
  ],
  'import-properties': [
    // Without a preview: refused.
    { as: 'compliance_officer', input: () => ({ text: importText(), mode: 'add' }), expect: refused },
    {
      // An update to a property id both councils have, previewed then applied: it lands in A's inventory only (B's rows are checked unchanged below).
      as: 'compliance_officer',
      input: async () => {
        const p = await h.call('import-preview', A.by.compliance_officer.token, { text: importText(), mode: 'add' })
        return { text: importText(), mode: 'add', previewSha256: (p.body.result as { previewSha256: string }).previewSha256 }
      },
      expect: ownCouncilOnly,
    },
  ],
  'supplier-preview': [{ as: 'admin', input: () => ({ text: supplierText() }), expect: ownCouncilOnly }],
  'import-suppliers': [
    { as: 'admin', input: () => ({ text: supplierText() }), expect: refused },
    {
      as: 'admin',
      input: async () => {
        const p = await h.call('supplier-preview', A.by.admin.token, { text: supplierText() })
        return { text: supplierText(), previewSha256: (p.body.result as { previewSha256: string }).previewSha256 }
      },
      expect: ownCouncilOnly,
    },
  ],
  'confirm-availability': [
    { as: 'compliance_officer', input: () => ({ propertyId: bOnly.propertyId }), expect: refused },
    { as: 'compliance_officer', input: () => ({ propertyId: 'P01' }), expect: ownCouncilOnly },
    // A command carrying B's cursor: A's change, answered with a fresh start of A's own state.
    { as: 'compliance_officer', input: () => ({ propertyId: 'P01' }), opts: () => ({ have: bCursor() }), expect: freshStart },
  ],
  export: [
    { as: 'auditor', input: () => ({ req: { format: 'decision_json', seq: bOnly.lastSeq, delivery: 'clipboard' } }), expect: refused },
    { as: 'auditor', input: () => ({ req: { format: 'placements_csv', delivery: 'clipboard' } }), expect: ownCouncilOnly },
  ],
  'import-household': [
    {
      as: 'ta_officer',
      input: () => ({ text: JSON.stringify({ format: 'placement-household/1', household: { caseRef: `B-OPEN-x` } }) }),
      expect: r => expect(r.status).not.toBe(500),
    },
  ],
  verify: [{ as: 'auditor', input: () => ({}), expect: ownCouncilOnly }],
  staff: [{ as: 'admin', input: () => ({}), expect: ownCouncilOnly }],
  'staff-invite': [
    { as: 'admin', input: () => ({ email: `${bOnly.userId}@example.test`, name: 'Copied from B', role: 'admin', team: '' }), expect: ownCouncilOnly },
  ],
  'staff-update': [
    { as: 'admin', input: () => ({ userId: bOnly.userId, active: false }), expect: r => expect(r.status).toBe(404) },
    { as: 'admin', input: () => ({ userId: B.by.admin.userId, role: 'auditor' }), expect: r => expect(r.status).toBe(404) },
  ],
}

describe('B.3 separation of councils, route by route', () => {
  it('every route in the route table is attacked here', () => {
    expect(Object.keys(ATTACKS).sort()).toEqual(Object.keys(ROUTES).sort())
  })

  it('no route, used by any member of council A with council B’s ids, reads, changes or reveals council B’s data', async () => {
    const before = await snapshotOf(B.id)
    let calls = 0
    for (const [op, attacks] of Object.entries(ATTACKS) as [RouteName, Attack[]][]) {
      for (const a of attacks) {
        const member = A.by[a.as] as Member
        const r = await h.call(op, member.token, await a.input(), a.opts?.())
        calls++
        expect(leaks(r), `${op} as ${a.as}: ${r.text.slice(0, 400)}`).toEqual([])
        a.expect(r)
        expect(r.status, `${op}: ${r.text.slice(0, 300)}`).not.toBe(500)
      }
    }
    expect(await snapshotOf(B.id)).toEqual(before)
    expect(calls).toBeGreaterThanOrEqual(Object.keys(ROUTES).length)
  })

  it('list routes return only the caller’s council', async () => {
    const st = stateOf(await h.call('state', A.by.auditor.token))
    const B_IDS = new Set(bState.searches.map(s => s.id))
    expect(st.searches.some(s => B_IDS.has(s.id))).toBe(false)
    expect(st.staff!.every(s => !Object.values(B.by).some(m => m.userId === s.id))).toBe(true)
    expect(st.properties.some(p => p.id === bOnly.propertyId)).toBe(false)
    const staff = await h.call('staff', A.by.admin.token)
    expect((staff.body.result as { members: { userId: string }[] }).members.some(m => m.userId === bOnly.userId)).toBe(false)
    const v = await h.call('verify', A.by.auditor.token)
    expect((v.body.result as { checked: number }).checked).toBe(st.chain.length)
  })

  it('B’s own officers still see all of B, and nothing of A', async () => {
    const st = stateOf(await h.call('state', B.by.ta_officer.token))
    expect(st.chain.length).toBe((await snapshotOf(B.id)).chain.length)
    expect(JSON.stringify(st)).not.toContain(A.marker)
  })

  it('every route refuses no token, a token without two-step verification, and a deactivated member, and reveals nothing', async () => {
    const off = await h.member(A.id, 'admin', { active: false })
    const aal1 = await h.token(A.by.admin.userId, { aal: 'aal1' })
    for (const op of Object.keys(ROUTES) as RouteName[]) {
      for (const [who, token, status] of [
        ['no token', null, 401],
        ['aal1', aal1, 401],
        ['deactivated', off.token, 403],
      ] as const) {
        const r = await h.call(op, token, await ATTACKS[op][0].input())
        expect(r.status, `${op} with ${who}: ${r.text}`).toBe(status)
        expect(r.text).not.toContain(A.marker)
        expect(leaks(r)).toEqual([])
      }
    }
  })
})
