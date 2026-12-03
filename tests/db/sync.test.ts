import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { verifyChain } from '../../src/audit/chain'
import { tasksFrom } from '../../src/audit/records'
import { propertiesToCsv } from '../../src/data/csv'
import { SCENARIOS } from '../../src/data/households'
import { addDays } from '../../src/engine/dates'
import type { SearchResult } from '../../src/engine/types'
import { activeRulesetOf, type AppData } from '../../src/store/data'
import { catchUp, cursorOf, EMPTY_CURSOR, mergePage, SyncError, type Cursor, type Held, type SyncPage } from '../../src/hosted/sync'
import { asCaller } from '../../server/db'
import { ROUTES, type RouteName } from '../../server/routes'
import { councilRow, loadCouncil } from '../../server/state'
import { DEFAULT_PAGE_BYTES } from '../../server/sync'
import { harness, type ApiReply, type Harness, type Member, type TestCouncil } from './harness'
import { decideInput, household, review, today } from './flows'
import { seedHistory } from './history'

// The response-size fix: no answer grows with a council's history. A council
// with 60 real decisions (about 25 MB of sealed records and searches); every
// answer of a sign-in, a refresh and each kind of command stays under the
// page budget; the browser's merge of all the pages equals the server's own
// state; and the cursor is never trusted.

const BUDGET = DEFAULT_PAGE_BYTES
/** Vercel refuses a response body over 4.5 MB; nothing here may come near it. */
const HARD_CEILING = 4_000_000
const DECISIONS = 60

let h: Harness
let L: TestCouncil
const largest: Record<string, number> = {}
const note = (op: string, r: ApiReply) => {
  for (const p of r.pages ?? []) largest[op] = Math.max(largest[op] ?? 0, p.bytes)
}

/** A browser: holds a copy, sends its cursor, follows pages until complete, as src/hosted/store.tsx does. */
class Browser {
  held: Held | null = null
  answers: { op: string; status: number; bytes: number; sync?: SyncPage }[] = []
  constructor(
    readonly m: Member,
    readonly pageBytes?: number,
  ) {}
  private page = async (c: Cursor): Promise<SyncPage> => {
    const r = await h.call('state', this.m.token, {}, { method: 'GET', raw: true, have: c, pageBytes: this.pageBytes })
    expect(r.status, r.text.slice(0, 300)).toBe(200)
    this.answers.push({ op: 'state', status: r.status, bytes: Buffer.byteLength(r.text), sync: r.body.sync })
    return r.body.sync!
  }
  async load(): Promise<Held> {
    this.held = await catchUp(null, this.page)
    return this.held
  }
  async refresh(): Promise<'unchanged' | Held> {
    const c = cursorOf(this.held)
    const r = await h.call('state', this.m.token, {}, { method: 'GET', raw: true, have: c, query: `&known=${this.held!.revision}`, pageBytes: this.pageBytes })
    this.answers.push({ op: 'state', status: r.status, bytes: Buffer.byteLength(r.text), sync: r.body.sync })
    if (r.body.unchanged) return 'unchanged'
    this.held = await catchUp(this.held, this.page, { first: r.body.sync })
    return this.held
  }
  async send(op: RouteName, input: Record<string, unknown>): Promise<ApiReply> {
    const r = await h.call(op, this.m.token, input, { raw: true, have: this.held ? cursorOf(this.held) : undefined, pageBytes: this.pageBytes })
    this.answers.push({ op, status: r.status, bytes: Buffer.byteLength(r.text), sync: r.body.sync })
    if (r.body.sync) this.held = await catchUp(this.held, this.page, { first: r.body.sync })
    return r
  }
  get data(): AppData {
    return this.held!.data
  }
}

/** The server's own state, as the commands see it (loadCouncil), for comparison with a browser's merged copy. */
async function serverState(m: Member): Promise<{ data: AppData; revision: number }> {
  return asCaller(h.deps.db, { claims: { sub: m.userId, role: 'authenticated', aal: 'aal2' }, write: false }, async tx => {
    const c = (await councilRow(tx, (await tx.query('select placement.current_council() as c')).rows[0].c))!
    return { data: await loadCouncil(tx, c), revision: c.revision }
  })
}

async function expectSameAsServer(b: Browser) {
  const s = await serverState(b.m)
  expect(b.held!.complete).toBe(true)
  expect(b.held!.revision).toBe(s.revision)
  expect(b.data.chain.length).toBe(s.data.chain.length)
  expect(b.data.chain.map(r => r.rowHash)).toEqual(s.data.chain.map(r => r.rowHash))
  expect(b.data).toEqual({ ...s.data })
  expect((await verifyChain(b.data.chain)).ok).toBe(true)
}

const underBudget = (answers: Browser['answers'], label: string) => {
  for (const a of answers) {
    note(a.op, { status: a.status, body: {}, text: '', pages: [{ status: a.status, bytes: a.bytes }] })
    const items = (a.sync?.chain.length ?? 0) + (a.sync?.searches.length ?? 0)
    // Over the budget only when a single item is itself larger (none is, on this inventory).
    if (items > 1 || !a.sync) expect(a.bytes, `${label}: ${a.op}`).toBeLessThanOrEqual(BUDGET)
    expect(a.bytes, `${label}: ${a.op}`).toBeLessThanOrEqual(HARD_CEILING)
  }
}

beforeAll(async () => {
  h = await harness()
  L = await h.council('LONG')
  const t0 = Date.now()
  await seedHistory(h, L.by.ta_officer, DECISIONS)
  console.log(`seeded ${DECISIONS} decisions in ${Date.now() - t0} ms`)
}, 600_000)
afterAll(async () => {
  console.log(`largest answer per route (bytes): ${JSON.stringify(largest)}`)
  await h.close()
})

describe('a council with a long history: every answer stays under the budget', () => {
  it('the history is long: the whole state is many times the budget', async () => {
    const s = await serverState(L.by.auditor)
    expect(s.data.chain.filter(r => r.snapshot.schema !== 'placement-event/1').length).toBeGreaterThanOrEqual(DECISIONS)
    expect(Buffer.byteLength(JSON.stringify(s.data))).toBeGreaterThan(8 * BUDGET)
  })

  it('a first sign-in loads in pages, each under the budget, and the merged copy is the server’s state', async () => {
    const b = new Browser(L.by.auditor)
    const t0 = Date.now()
    await b.load()
    console.log(`sign-in load: ${b.answers.length} pages, ${Date.now() - t0} ms, largest ${Math.max(...b.answers.map(a => a.bytes))} bytes`)
    expect(b.answers.length).toBeGreaterThan(5)
    // Well inside the request limit (120 a minute per member): the load does not trip it.
    expect(b.answers.length).toBeLessThan(60)
    underBudget(b.answers, 'sign-in')
    await expectSameAsServer(b)
    expect(b.data.searches.length).toBe(40)
  })

  it('a refresh with nothing new is "unchanged"; after another officer’s change it carries only that change', async () => {
    const b = new Browser(L.by.ta_officer)
    await b.load()
    expect(await b.refresh()).toBe('unchanged')
    const other = new Browser(L.by.officer2)
    await other.load()
    const sr = await other.send('search', { household: household() })
    expect(sr.status, sr.text.slice(0, 300)).toBe(200)
    b.answers = []
    const t0 = Date.now()
    await b.refresh()
    console.log(`refresh after another officer's search: ${Date.now() - t0} ms, ${b.answers[0].bytes} bytes`)
    expect(b.answers).toHaveLength(1)
    expect(b.answers[0].sync!.chain).toHaveLength(0)
    expect(b.answers[0].sync!.searches).toHaveLength(1)
    expect(b.answers[0].sync!.base).toBeNull()
    expect(b.answers[0].bytes).toBeLessThan(250_000)
    await expectSameAsServer(b)
  })

  it('every kind of command answers with a delta under the budget, and the copy stays equal to the server’s', async () => {
    const off = new Browser(L.by.ooh_officer)
    const mgr = new Browser(L.by.team_manager)
    const hos = new Browser(L.by.head_of_service)
    const comp = new Browser(L.by.compliance_officer)
    const aud = new Browser(L.by.auditor)
    const adm = new Browser(L.by.admin)
    const all = [off, mgr, hos, comp, aud, adm]
    for (const b of all) await b.load()
    for (const b of all) b.answers = []
    const done = new Set<string>()
    const ok = async (b: Browser, op: RouteName, input: Record<string, unknown>) => {
      const t0 = Date.now()
      const r = await b.send(op, input)
      expect(r.status, `${op}: ${r.text.slice(0, 400)}`).toBe(200)
      if (!done.has(op)) console.log(`${op}: ${Date.now() - t0} ms, ${r.pages![0].bytes} bytes`)
      done.add(op)
      return r
    }
    const read = async (b: Browser, op: RouteName, input: Record<string, unknown> = {}) => {
      const r = await h.call(op, b.m.token, input, { raw: true })
      expect(r.status, `${op}: ${r.text.slice(0, 400)}`).toBe(200)
      b.answers.push({ op, status: r.status, bytes: Buffer.byteLength(r.text) })
      done.add(op)
      return r
    }

    // Tonight: a household with a safeguarding flag, placed out of hours in shared accommodation (needs an approval).
    const start = today()
    const hh = { ...SCENARIOS.find(s => s.id === 'outofhours')!.household(start), caseRef: `HN-SYNC-1`, flags: ['domestic_abuse' as const] }
    const sr = await ok(off, 'search', { household: hh })
    const search = off.data.searches.find(x => x.id === (sr.body.result as { searchId: string }).searchId) as SearchResult
    expect(search).toBeTruthy()
    const dr = await ok(off, 'decide', {
      searchId: search.id,
      input: {
        outcome: 'accepted',
        chosenPropertyId: search.recommendedId,
        reasonText: '',
        startDate: start,
        confirmedFullListReviewed: true,
        emergency: { reasonCode: 'out_of_hours', reasonText: 'Excluded at 23:40; nothing self-contained free tonight.' },
        moveOnPlan: { targetDate: addDays(start, 35), route: 'self_contained_ta', ownerUserId: L.by.ta_officer.userId },
      },
      review: review(),
    })
    const seq = (dr.body.result as { seq: number }).seq
    expect(off.data.chain.at(-1)!.seq).toBe(seq)
    await ok(off, 'out-of-hours', { seq, input: { reason: 'Pregnant, nowhere to stay tonight, no manager reachable.' } })
    await ok(mgr, 'approval', { seq, input: { outcome: 'approved', reason: 'Agreed: nothing self-contained was free that night.' } })
    for (const input of [
      { action: 'confirm_provider', contactName: 'Night desk', providerReference: 'NIGHT-1' },
      { action: 'offer', method: 'in_person' },
      { action: 'accept' },
      { action: 'check_in', checkedInOn: start },
    ])
      await ok(off, 'transition', { seq, input })
    await ok(off, 'extend', { seq, input: { newEnd: addDays(start, 40), reason: 'The household needs longer while the leased flat is prepared.' } })

    // A family with children and a safeguarding flag: the consent to tell their school and GP, then the address released to them.
    const fr = await ok(off, 'search', { household: household({ flags: ['domestic_abuse'] }, 'brief') })
    const family = off.data.searches.find(x => x.id === (fr.body.result as { searchId: string }).searchId)!
    const fd = await ok(off, 'decide', {
      searchId: family.id,
      input: {
        ...decideInput(family, family.recommendedId),
        consent: { status: 'not_asked', reason: 'The parent was too upset to be asked tonight; asking tomorrow.' },
      },
      review: review(),
    })
    const fseq = (fd.body.result as { seq: number }).seq
    await ok(off, 'consent', { seq: fseq, input: { status: 'given', givenBy: 'Adult 1', method: 'phone' } })
    await ok(off, 'notice-address', {
      seq: fseq,
      input: { notice: 's213aa', reason: 'The school needs the address for transport; the risk was checked with the safeguarding lead.' },
    })

    const now = new Date().toISOString()
    const open = () => tasksFrom(mgr.data.chain, mgr.data.properties, activeRulesetOf(mgr.data), now).filter(t => t.status === 'open')
    await mgr.refresh()
    const tasks = open()
    const cert = tasks.find(t => t.id.startsWith('cert:'))!
    await ok(comp, 'task-complete', { taskId: cert.id, input: { evidence: 'New certificate received from the supplier.', reference: 'GAS-2026-1' } })
    await mgr.refresh()
    const [t1, t2] = open().filter(t => t.id !== cert.id && !t.id.startsWith('approval'))
    await ok(mgr, 'task-reassign', { taskId: t1.id, input: { to: { kind: 'role', role: 'ta_officer' }, note: 'For the day team.' } })
    await ok(mgr, 'task-cancel', { taskId: t2.id, input: { reason: 'No longer needed: the household has moved on.' } })

    const draft = hos.data.rulesets.at(-1)!
    await ok(hos, 'publish-policy', {
      draft: { ...draft, costTieBreakBand: 4 },
      equalityNote: 'Weights reviewed with the equality lead; no group is disadvantaged by this change.',
    })
    // An official subsidy table needs a real file: a refused one answers small, with no state at all.
    const sub = await hos.send('publish-subsidy', { input: { csv: 'brma,1_bed\nX,1', citation: 'x', sourceDate: '2011-01-01' } })
    expect([400, 422]).toContain(sub.status)
    done.add('publish-subsidy')

    const text = propertiesToCsv([{ ...comp.data.properties.find(p => p.id === 'P01')!, nightlyCharge: 99 }])
    const prev = await read(comp, 'import-preview', { text, mode: 'add' })
    await ok(comp, 'import-properties', { text, mode: 'add', previewSha256: (prev.body.result as { previewSha256: string }).previewSha256 })
    const stext = `id,name,approved\n${comp.data.suppliers[0].id},Renamed in the sync test,yes`
    const sprev = await read(comp, 'supplier-preview', { text: stext })
    await ok(comp, 'import-suppliers', { text: stext, previewSha256: (sprev.body.result as { previewSha256: string }).previewSha256 })
    await ok(comp, 'confirm-availability', { propertyId: 'P01' })
    const csv = await ok(aud, 'export', { req: { format: 'placements_csv', delivery: 'clipboard' } })
    const csvText = (csv.body.result as { content: string }).content
    console.log(`placements CSV: ${Buffer.byteLength(csvText)} bytes for ${csvText.trim().split('\n').length - 1} placements`)
    await ok(aud, 'export', { req: { format: 'decision_json', seq, delivery: 'clipboard' } })
    await ok(aud, 'export', { req: { format: 'case_note', seq, delivery: 'clipboard' } })
    await read(off, 'import-household', { text: JSON.stringify({ format: 'placement-household/1', household: hh }) })
    const inv = await ok(adm, 'staff-invite', { email: 'sync.test@council.example', name: 'Sync Test', role: 'ta_officer', team: 'Placements' })
    await ok(adm, 'staff-update', { userId: (inv.body.result as { userId: string }).userId, role: 'team_manager' })
    for (const [b, op] of [
      [aud, 'session'],
      [aud, 'travel'],
      [mgr, 'my-reminders'],
      [aud, 'verify'],
      [adm, 'staff'],
    ] as const)
      await read(b, op)
    for (const b of all) await b.refresh()
    done.add('state')

    expect([...done].sort()).toEqual(Object.keys(ROUTES).sort())
    for (const b of all) underBudget(b.answers, b.m.role)
    // Every copy, merged from deltas only since sign-in, is the server's state.
    for (const b of all) await expectSameAsServer(b)
  })

  it('a command from a browser holding nothing answers with the first page of everything, under the budget', async () => {
    const r = await h.call('confirm-availability', L.by.compliance_officer.token, { propertyId: 'P02' })
    expect(r.status, r.text.slice(0, 300)).toBe(200)
    expect(r.pages!.length).toBeGreaterThan(5)
    for (const p of r.pages!) expect(p.bytes).toBeLessThanOrEqual(BUDGET)
    expect(r.pages![0].sync!.reset).toBe(true)
  })
})

describe('the cursor is a hint, never authority', () => {
  it('a single record larger than the page still gets through, one per page', async () => {
    const b = new Browser(L.by.auditor, 50_000)
    await b.load()
    const big = b.answers.filter(a => a.sync!.chain.some(r => r.snapshot.schema !== 'placement-event/1'))
    expect(big.length).toBeGreaterThanOrEqual(DECISIONS)
    for (const a of big) {
      expect(a.sync!.chain.length + a.sync!.searches.length).toBe(1)
      expect(a.bytes).toBeGreaterThan(50_000)
      expect(a.bytes).toBeLessThan(HARD_CEILING)
    }
    await expectSameAsServer(b)
  })

  it('a copy that does not match the server’s chain (hash mismatch) is thrown away and loaded again from the start', async () => {
    const b = new Browser(L.by.auditor)
    await b.load()
    // The browser's copy of record 5 differs from the server's: the cursor names record 5 with the wrong hash.
    const r = await h.call('state', L.by.auditor.token, {}, { method: 'GET', raw: true, have: { ...cursorOf(b.held), seq: 5, hash: 'f'.repeat(64) } })
    expect(r.status).toBe(200)
    expect(r.body.sync!.reset).toBe(true)
    expect(r.body.sync!.chain[0].seq).toBe(1)
    expect(r.body.sync!.base).not.toBeNull()
    // A copy whose last record was altered: its cursor fails, the server resets, the browser starts again and ends equal.
    const bad = structuredClone(b.held!)
    bad.data.chain[bad.data.chain.length - 1].rowHash = 'e'.repeat(64)
    b.held = bad
    b.answers = []
    b.held = await catchUp(bad, (b as unknown as { page: (c: Cursor) => Promise<SyncPage> }).page)
    expect(b.answers[0].sync!.reset).toBe(true)
    await expectSameAsServer(b)
  })

  it('a page with a gap, out of order, or not linking is refused; the browser starts again from nothing', async () => {
    const b = new Browser(L.by.auditor, 700_000)
    const first = (await h.call('state', L.by.auditor.token, {}, { method: 'GET', raw: true, have: EMPTY_CURSOR, pageBytes: 700_000 })).body.sync!
    const held = mergePage(null, first)
    const next = (await h.call('state', L.by.auditor.token, {}, { method: 'GET', raw: true, have: cursorOf(held), pageBytes: 700_000 })).body.sync!
    expect(next.chain.length).toBeGreaterThan(1)
    expect(() => mergePage(held, { ...next, chain: next.chain.slice(1) })).toThrow(SyncError)
    expect(() => mergePage(held, { ...next, chain: [...next.chain].reverse() })).toThrow(SyncError)
    expect(() => mergePage(held, { ...next, chain: [{ ...next.chain[0], prevHash: 'a'.repeat(64) }] })).toThrow(SyncError)
    expect(() => mergePage(held, { ...next, chain: [{ ...held.data.chain[0], rowHash: 'b'.repeat(64) }] })).toThrow(SyncError)
    // Overlap with the same records (a refresh and a command crossing) is accepted.
    expect(mergePage(mergePage(held, next), next).data.chain.length).toBe(held.data.chain.length + next.chain.length)
    // Through the loop: one gapped page, then the browser asks again from nothing and ends equal to the server.
    const asked: Cursor[] = []
    let gapped = false
    b.held = await catchUp(held, async c => {
      asked.push(c)
      const p = (await h.call('state', L.by.auditor.token, {}, { method: 'GET', raw: true, have: c, pageBytes: 700_000 })).body.sync!
      if (!gapped && c.seq > 0) {
        gapped = true
        return { ...p, chain: p.chain.slice(1) }
      }
      return p
    })
    expect(asked[1]).toEqual(EMPTY_CURSOR)
    await expectSameAsServer(b)
  })

  it('another officer’s write between two pages: the next page carries it, and the copy is consistent', async () => {
    const b = new Browser(L.by.auditor, 400_000)
    let wrote = false
    const writer = new Browser(L.by.officer2)
    await writer.load()
    const before = writer.held!.revision
    b.held = await catchUp(null, async c => {
      const r = await h.call('state', L.by.auditor.token, {}, { method: 'GET', raw: true, have: c, pageBytes: 400_000 })
      if (!wrote && c.seq > 0) {
        wrote = true
        const s = await writer.send('search', { household: household() })
        const id = (s.body.result as { searchId: string }).searchId
        const found = writer.data.searches.find(x => x.id === id)!
        expect((await writer.send('decide', { searchId: id, input: decideInput(found, found.recommendedId ?? null), review: review() })).status).toBeLessThan(
          500,
        )
      }
      return r.body.sync!
    })
    expect(wrote).toBe(true)
    expect(b.held.revision).toBeGreaterThan(before)
    await expectSameAsServer(b)
  })

  it('forged or absurd cursors are refused or start again; none reveals anything', async () => {
    const m = L.by.auditor
    const q = async (query: string) => h.call('state', m.token, {}, { method: 'GET', raw: true, query })
    for (const query of [
      '&seq=-1&hash=' + '0'.repeat(64),
      '&seq=abc&hash=' + '0'.repeat(64),
      '&seq=99999999999&hash=' + '0'.repeat(64),
      '&seq=3&hash=nothex',
      '&seq=3&hash=' + 'A'.repeat(64),
      '&seq=3&hash=' + '0'.repeat(64) + '&searches=-4',
      '&seq=3&hash=' + '0'.repeat(64) + '&base=zzz',
    ]) {
      const r = await q(query)
      expect(r.status, query).toBe(400)
      expect(r.body.code).toBe('bad_request')
    }
    for (const have of [[], 'x', { seq: 1.5, hash: '0'.repeat(64) }, { seq: 1 }]) {
      const r = await h.call('confirm-availability', L.by.compliance_officer.token, { propertyId: 'P01' }, { raw: true, have: have as unknown as Cursor })
      expect(r.status, JSON.stringify(have)).toBe(400)
    }
    // Well-formed but untrue: beyond the head, a search this council does not have, seq 0 with a hash. All start again.
    for (const have of [
      { seq: 2 ** 31 - 1, hash: 'c'.repeat(64), searches: 0, base: '' },
      { seq: 1, hash: 'c'.repeat(64), searches: 0, base: '' },
      { ...EMPTY_CURSOR, searches: 999_999 },
      { ...EMPTY_CURSOR, hash: 'd'.repeat(64) },
    ]) {
      const r = await h.call('state', m.token, {}, { method: 'GET', raw: true, have })
      expect(r.status).toBe(200)
      expect(r.body.sync!.reset).toBe(true)
      expect(r.body.sync!.chain[0]?.seq).toBe(1)
    }
  })

  it('another council’s cursor reveals nothing: the answer is a fresh start of the caller’s own council', async () => {
    const other = await h.council('OTHER')
    const ob = new Browser(other.by.ta_officer)
    const s = await ob.send('search', { household: household() })
    expect(s.status).toBe(200)
    await ob.load()
    const foreign = cursorOf(ob.held)
    const r = await h.call('state', L.by.auditor.token, {}, { method: 'GET', raw: true, have: foreign, pageBytes: 100_000 })
    const fresh = await h.call('state', L.by.auditor.token, {}, { method: 'GET', raw: true, have: EMPTY_CURSOR, pageBytes: 100_000 })
    expect(r.body.sync).toEqual(fresh.body.sync)
    expect(r.text).not.toContain(other.marker)
    expect(r.text).not.toContain(other.id)
  })
})

describe('what is still bounded by a ceiling rather than paged', () => {
  it('an inventory over the hosted limit is refused at preview and at import, and nothing changes', async () => {
    const { MAX_PROPERTIES } = await import('../../server/sync')
    const C = await h.council('INVENTORY')
    const b = new Browser(C.by.compliance_officer)
    await b.load()
    const one = b.data.properties[0]
    const many = Array.from({ length: MAX_PROPERTIES + 1 }, (_, i) => ({ ...one, id: `BIG-${i}`, label: `Big ${i}` }))
    const text = propertiesToCsv(many)
    const prev = await h.call('import-preview', C.by.compliance_officer.token, { text, mode: 'replace' }, { raw: true })
    expect(prev.status, prev.text.slice(0, 300)).toBe(400)
    expect(prev.body.message).toMatch(new RegExp(`${MAX_PROPERTIES + 1} properties.*up to ${MAX_PROPERTIES}`))
    const add = await h.call(
      'import-preview',
      C.by.compliance_officer.token,
      { text: propertiesToCsv(many.slice(0, MAX_PROPERTIES - 10)), mode: 'add' },
      { raw: true },
    )
    expect(add.status).toBe(400)
    const fits = propertiesToCsv(many.slice(0, MAX_PROPERTIES))
    const okPrev = await h.call('import-preview', C.by.compliance_officer.token, { text: fits, mode: 'replace' }, { raw: true })
    expect(okPrev.status, okPrev.text.slice(0, 300)).toBe(200)
    // A browser that skips the refused preview and works out the fingerprint itself is refused at the import too.
    const { cmdPreviewPropertyImport } = await import('../../src/store/commands')
    const now = new Date().toISOString()
    const user = { id: C.by.compliance_officer.userId, name: C.by.compliance_officer.name, role: 'compliance_officer' as const, team: 'Placements' }
    const own = await cmdPreviewPropertyImport(b.data, { user, now, today: today(), hosted: true }, { text, mode: 'replace' })
    const forced = await b.send('import-properties', { text, mode: 'replace', previewSha256: own.previewSha256 })
    expect(forced.status, forced.text.slice(0, 300)).toBe(400)
    expect(forced.body.code).toBe('refused')
    await b.refresh()
    expect(b.data.properties.length).toBe(26)
    const applied = await b.send('import-properties', {
      text: fits,
      mode: 'replace',
      previewSha256: (okPrev.body.result as { previewSha256: string }).previewSha256,
    })
    expect(applied.status, applied.text.slice(0, 300)).toBe(200)
    expect(b.data.properties.length).toBe(MAX_PROPERTIES)
    await expectSameAsServer(b)
  })
})

describe('a large result is not joined by a record that does not fit', () => {
  it('an export’s answer carries the content alone when it is large; the records it lacks follow page by page', async () => {
    const b = new Browser(L.by.auditor, 50_000)
    await b.load()
    const w = new Browser(L.by.officer2)
    await w.load()
    const s = await w.send('search', { household: household() })
    const found = w.data.searches.find(x => x.id === (s.body.result as { searchId: string }).searchId)!
    expect((await w.send('decide', { searchId: found.id, input: decideInput(found, found.recommendedId), review: review() })).status).toBe(200)
    const seq = b.data.chain.find(r => r.snapshot.schema === 'placement-decision/2')!.seq
    b.answers = []
    const r = await b.send('export', { req: { format: 'decision_json', seq, delivery: 'clipboard' } })
    expect(r.status).toBe(200)
    const first = b.answers[0]
    const content = Buffer.byteLength(JSON.stringify((r.body.result as { content: string }).content))
    expect(content).toBeGreaterThan(64_000)
    expect(first.sync!.chain).toHaveLength(0)
    expect(first.sync!.more).toBe(true)
    expect(first.bytes).toBeLessThan(content + 5_000)
    expect(b.answers.length).toBeGreaterThan(1)
    await expectSameAsServer(b)
  })
})

describe('request limits', () => {
  it('catch-up pages count against the member limit like any request (no way round it)', async () => {
    const lim = await harness({
      config: { rateLimits: { memberPerMinute: 4, addressPerMinute: 100_000, heavyPerMinute: 100_000, failedAuthPerMinute: 100_000 } },
    })
    try {
      const C = await lim.council('LIMIT')
      const token = C.by.auditor.token
      const statuses: number[] = []
      for (let i = 0; i < 6; i++) statuses.push((await lim.call('state', token, {}, { method: 'GET', raw: true, have: EMPTY_CURSOR })).status)
      expect(statuses.slice(0, 4)).toEqual([200, 200, 200, 200])
      expect(statuses.slice(4)).toEqual([429, 429])
    } finally {
      await lim.close()
    }
  })
})
