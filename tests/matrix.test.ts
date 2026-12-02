import { describe, expect, it } from 'vitest'
import schema1 from './fixtures/schema1-localstorage.json'
import schema2 from './fixtures/schema2-localstorage.json'
import { verifyChain } from '../src/audit/chain'
import { decisionRecords, describeEvent, placementOf, placementsFrom, tasksFrom } from '../src/audit/records'
import { MAX_IMPORT_ROWS, parsePropertiesCsv, propertiesToCsv } from '../src/data/csv'
import { SCENARIOS } from '../src/data/households'
import { STAFF } from '../src/data/staff'
import type { DecisionInput } from '../src/engine/decision'
import { capacityFor, freeUnitsOn, occupancyOf, OccupancyConflictError, unitsOf } from '../src/engine/occupancy'
import { ALLOWED_FROM, type TransitionInput } from '../src/engine/placement'
import { PermissionError } from '../src/engine/permissions'
import type { Household, PlacementState } from '../src/engine/types'
import { ValidationError } from '../src/engine/validate'
import {
  cmdCompleteTask,
  cmdDecide,
  cmdDecideApproval,
  cmdExtendStay,
  cmdImportProperties,
  cmdPlaceOutOfHours,
  cmdReplaceProperties,
  cmdSearch,
  cmdTransition,
  occupancyNow,
  type CommandCtx,
} from '../src/store/commands'
import { activeRulesetOf, seed, type AppData } from '../src/store/data'
import { loadStored } from '../src/store/migrate'
import { estimateProvider } from '../src/travel/estimate'

// The test matrix for room quantities, property imports, cancellations and
// refusals (docs/TEST-MATRIX.md). Each `it` starts with its matrix id.
// Transfers are in tests/transfer.test.ts; the counting rules in
// tests/occupancy.test.ts. Everything runs through the same commands the
// screens call, at fixed times: Monday 2 Nov 2026.

const TODAY = '2026-11-02'
const at = (hhmm: string, date = TODAY) => `${date}T${hhmm}:00.000Z`
const as = (id: string, now = at('10:00')): CommandCtx => ({ user: STAFF.find(s => s.id === id)!, now, today: now.slice(0, 10) })
const officer = (now?: string) => as('u-ta-1', now)
const manager = (now?: string) => as('u-mgr-1', now ?? at('11:00'))
const supply = as('u-sup-1')
const review = { resultsOpenedAt: at('09:55'), propertiesOpened: [], comparisonOpened: false }
const refused = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === 'function' ? p() : p)
  } catch (e) {
    return e as Error
  }
  throw new Error('expected a refusal')
}
const ATLAS = 'P04' // Atlas Lodge, family rooms: 3 identical rooms in the seed
const single = (caseRef: string, over: Partial<Household> = {}) => ({
  ...SCENARIOS.find(s => s.id === 'dialysis')!.household(TODAY),
  caseRef,
  needFrom: TODAY,
  ...over,
})
const stateOf = (d: AppData, seq: number, now = at('10:30')) => placementOf(d.chain, decisionRecords(d.chain).find(r => r.seq === seq)!, now)!
const tasks = (d: AppData, now = at('10:30')) => tasksFrom(d.chain, d.properties, activeRulesetOf(d), now)

let n = 0
/** Search for a single adult and record a decision for `propertyId` (accepted if recommended, else a recorded override). */
async function place(d: AppData, caseRef: string, propertyId = ATLAS, ctx = officer(), over: Partial<Household> = {}) {
  const id = `S-${++n}`
  const s = await cmdSearch(d, ctx, single(caseRef, over), { id, travel: estimateProvider })
  const c = s.result.candidates.find(x => x.propertyId === propertyId)!
  if (!c.eligible) return { d: s.data, seq: -1, search: s.result, ruledOut: c }
  const rec = s.result.recommendedId === propertyId
  const input: DecisionInput = {
    outcome: rec ? 'accepted' : 'override',
    chosenPropertyId: propertyId,
    ...(rec ? {} : { overrideReason: 'household_preference' as const }),
    reasonText: rec ? '' : 'He asked for this one: near his sister, who drives him to dialysis.',
    startDate: s.result.household.needFrom,
    confirmedFullListReviewed: true,
  }
  const dec = await cmdDecide(s.data, ctx, id, input, review)
  return { d: dec.data, seq: dec.record.seq, search: s.result, ruledOut: null }
}
/** The steps to a state, each as its own sealed record. Approval is cleared with the out-of-hours route where needed. */
async function walk(d: AppData, seq: number, to: PlacementState, ctx = officer(at('10:05'))) {
  const path: TransitionInput[] = [
    { action: 'confirm_provider', contactName: 'Night desk, Atlas', providerReference: 'AT-1' },
    { action: 'offer', method: 'phone' },
    { action: 'accept' },
    { action: 'check_in', checkedInOn: TODAY },
  ]
  const order: PlacementState[] = ['held', 'provider_confirmed', 'offered', 'accepted', 'checked_in']
  const p = stateOf(d, seq, ctx.now)
  if (p.approval.status === 'awaiting' && order.indexOf(to) > 0)
    d = (await cmdPlaceOutOfHours(d, ctx, seq, { reason: 'Household at the door with nowhere to sleep tonight.' })).data
  for (let i = 0; i < order.indexOf(to); i++) d = (await cmdTransition(d, ctx, seq, path[i])).data
  return d
}
const base = () => seed(at('09:00'), TODAY)

// ---------- Room quantities ----------

describe('room quantities through the store', () => {
  it('Q7: a three-room property stays in searches until all three are taken, then is ruled out with counts and dates only', async () => {
    let d = await base()
    expect(unitsOf(d.properties.find(p => p.id === ATLAS))).toBe(3)
    for (const ref of ['HN-Q-1', 'HN-Q-2', 'HN-Q-3']) {
      const r = await place(d, ref)
      expect(r.seq, ref).toBeGreaterThan(0)
      d = r.d
    }
    const fourth = await place(d, 'HN-Q-4')
    expect(fourth.ruledOut?.blocks.map(b => b.code)).toEqual(['ALREADY_BOOKED'])
    expect(fourth.ruledOut?.blocks[0].message).toMatch(/^All 3 rooms are taken from 2 Nov until .*, or sooner if a hold ends unconfirmed at 10:00 on 3 Nov$/)
    expect(fourth.ruledOut?.blocks[0].message).not.toMatch(/HN-Q-/)
    expect(freeUnitsOn(occupancyNow(d, at('10:30')), d.properties.find(p => p.id === ATLAS)!, TODAY)).toMatchObject({ free: 0, units: 3 })
  })
  it('Q8: two officers racing for the last room: the second is refused at the moment of decision', async () => {
    let d = (await place(await base(), 'HN-Q-1')).d
    d = (await place(d, 'HN-Q-2')).d
    const a = await cmdSearch(d, officer(), single('HN-Q-3'), { id: 'S-A', travel: estimateProvider })
    const b = await cmdSearch(a.data, as('u-ta-2'), single('HN-Q-4'), { id: 'S-B', travel: estimateProvider })
    const choose = (): DecisionInput => ({
      outcome: 'override',
      chosenPropertyId: ATLAS,
      overrideReason: 'household_preference',
      reasonText: 'He asked for this one: near his sister, who drives him.',
      startDate: TODAY,
      confirmedFullListReviewed: true,
    })
    d = (await cmdDecide(b.data, as('u-ta-2', at('10:01')), 'S-B', choose(), review)).data
    const e = await refused(cmdDecide(d, officer(at('10:02')), 'S-A', choose(), review))
    expect(e).toBeInstanceOf(OccupancyConflictError)
    expect(e.message).toMatch(/Atlas Lodge, family rooms was taken after this search ran \(All 3 rooms are taken from 2 Nov/)
  })
  it('Q9–Q12: a lapsed hold, a refusal, a cancellation and a move-out each free a room at once', async () => {
    let d = await base()
    const seqs: number[] = []
    for (const ref of ['HN-Q-1', 'HN-Q-2', 'HN-Q-3']) {
      const r = await place(d, ref)
      d = r.d
      seqs.push(r.seq)
    }
    const free = (data: AppData, now: string) => freeUnitsOn(occupancyNow(data, now), data.properties.find(p => p.id === ATLAS)!, now.slice(0, 10)).free
    expect(free(d, at('10:30'))).toBe(0)
    // A hold lapses: a room frees when the hold ends, with nothing written.
    expect(free(d, at('10:01', '2026-11-03'))).toBe(3)
    // Refusal
    let r = await walk(d, seqs[0], 'offered')
    r = (await cmdTransition(r, officer(at('10:10')), seqs[0], { action: 'refuse', householdReason: 'Too far from the dialysis unit.' })).data
    expect(free(r, at('10:30'))).toBe(1)
    // Cancellation
    r = (await cmdTransition(r, officer(at('10:11')), seqs[1], { action: 'cancel', reason: 'Provider rang: the room has a leak.' })).data
    expect(free(r, at('10:30'))).toBe(2)
    // Move-out (on the move-in day, so the night is free)
    r = await walk(r, seqs[2], 'checked_in')
    expect(free(r, at('10:30'))).toBe(2)
    r = (await cmdTransition(r, officer(at('18:00')), seqs[2], { action: 'move_out', movedOutOn: TODAY, reason: 'Went to his sister', destination: 'left' }))
      .data
    expect(free(r, at('18:30'))).toBe(3)
  })
  it('Q13: shortening a stay frees nights for another booking; extending into a full property is refused with the latest end', async () => {
    let d = (await place(await base(), 'HN-Q-1', 'P06')).d // P06: one room, 2 Nov for 120 nights
    const later = single('HN-Q-2', { needFrom: '2027-01-01' })
    let s = await cmdSearch(d, officer(), later, { id: 'S-L', travel: estimateProvider })
    expect(s.result.candidates.find(c => c.propertyId === 'P06')!.blocks.map(b => b.code)).toContain('ALREADY_BOOKED')
    d = (await cmdExtendStay(s.data, officer(at('10:10')), 1, { newEnd: '2027-01-01', reason: 'He has a settled home from New Year.' })).data
    s = await cmdSearch(d, officer(at('10:20')), later, { id: 'S-L2', travel: estimateProvider })
    expect(s.result.candidates.find(c => c.propertyId === 'P06')!.eligible).toBe(true)
  })
  it('Q14: the provider’s room reference is recorded with the confirmation and shown against the booking', async () => {
    let { d, seq } = await place(await base(), 'HN-Q-1')
    d = (await cmdPlaceOutOfHours(d, officer(at('10:05')), seq, { reason: 'Household at the door with nowhere to sleep tonight.' })).data
    d = (
      await cmdTransition(d, officer(at('10:06')), seq, {
        action: 'confirm_provider',
        contactName: 'Night desk',
        providerReference: 'AT-9',
        unitReference: 'Room 12',
      })
    ).data
    expect(stateOf(d, seq).unitReference).toBe('Room 12')
    expect(occupancyNow(d, at('10:30')).find(o => o.seq === seq)?.unitReference).toBe('Room 12')
    expect(describeEvent(d.chain[d.chain.length - 1].snapshot as never)).toMatch(/reference AT-9, room or unit Room 12\./)
    const long = await refused(
      cmdTransition(d, officer(), seq, { action: 'confirm_provider', contactName: 'x', providerReference: 'y', unitReference: 'R'.repeat(41) }),
    )
    expect(long).toBeInstanceOf(ValidationError)
  })
  it('Q18: old browser data (schema 1 and 2) has no units: every property reads as one and the chain still verifies', async () => {
    for (const [key, raw] of [
      ['placement-engine/v1', schema1],
      ['placement-engine/v2', schema2],
    ] as const) {
      const d = loadStored({ load: <T>(k: string) => (k === key ? (raw as T) : null) }, at('10:00'))!
      expect(d.properties.every(p => p.units === undefined && unitsOf(p) === 1)).toBe(true)
      expect((await verifyChain(d.chain)).ok).toBe(true)
      const occ = occupancyOf(placementsFrom(d.chain, at('10:00')), at('10:00'))
      for (const p of d.properties) expect(capacityFor(occ, p.id, unitsOf(p), TODAY, '2026-11-10').units).toBe(1)
    }
  })
})

// ---------- Property imports ----------

const HEAD = 'id,label,lat,lng,district,brma,bedrooms,nightly,available_from'
const row = (id: string, extra = '') => `${id},Test ${id},51.55,0.02,Demo Borough,Inner East London,2,90,2026-11-01${extra}`
const imp = (d: AppData, text: string, mode: 'add' | 'replace' = 'add', ctx = supply) => cmdImportProperties(d, ctx, { text, mode })
const issuesOf = async (p: () => unknown) => ((await refused(p)) as ValidationError).issues.map(i => i.message)

describe('property imports', () => {
  it('I1: a good file adds and updates by id, and says what changed', async () => {
    const d = await base()
    const r = imp(d, [HEAD, row('X1'), row('P01')].join('\n'))
    expect(r).toMatchObject({ added: ['X1'], updated: ['P01'], removed: [] })
    expect(r.data.properties).toHaveLength(d.properties.length + 1)
    expect(r.data.propertiesVersion).toMatch(/import by Jo Whitfield/)
  })
  it('I2: missing required columns, or a header with no commas, are refused before any row is read', async () => {
    const d = await base()
    expect(await issuesOf(() => imp(d, 'id,label\nX1,Test'))).toEqual(['Missing columns: lat, lng, district, brma, bedrooms, nightly, available_from.'])
    expect((await issuesOf(() => imp(d, 'id;label;lat\nX1;Test;51')))[0]).toMatch(/header row has no commas/)
  })
  it('I3: an unknown column is reported, not silently used; a repeated column is refused', async () => {
    const d = await base()
    expect(imp(d, [`${HEAD},colour`, `${row('X1')},blue`].join('\n')).warnings).toContain('Columns not used: colour.')
    expect(await issuesOf(() => imp(d, [`${HEAD},bedrooms`, `${row('X1')},3`].join('\n')))).toEqual(['Columns that appear twice: bedrooms.'])
  })
  it('I4: every bad value is reported with its row number, and nothing is imported', async () => {
    const d = await base()
    const text = [
      `${HEAD},units,max_occupants,lift,available_until,gas_expires,epc_band,unit_type,grade`,
      `${row('X1')},0,,,,,,,`,
      `${row('X2')},-2,,,,,,,`,
      `${row('X3')},1.5,,,,,,,`,
      `${row('X4')},5000,,,,,,,`,
      `${row('X5')},lots,,,,,,,`,
      `${row('X6')},2,0,maybe,2026-10-01,31/12/2027,H,castle,Z`,
      `,No id,91,200,,,ten,-5,2026-02-30,,,,,,,,`,
    ].join('\n')
    const msgs = await issuesOf(() => imp(d, text))
    expect(msgs).toEqual([
      'Row 2 (X1): units must be a whole number from 1 to 200 (it says "0").',
      'Row 3 (X2): units must be a whole number from 1 to 200 (it says "-2").',
      'Row 4 (X3): units must be a whole number from 1 to 200 (it says "1.5").',
      'Row 5 (X4): units must be a whole number from 1 to 200 (it says "5000").',
      'Row 6 (X5): units must be a whole number from 1 to 200 (it says "lots").',
      'Row 7 (X6): max_occupants must be a whole number from 1 to 30 (it says "0"); unit_type must be one of self_contained_nightly, psl, council_hostel, annex_shared, bnb (it says "castle"); available_until must be after available_from; gas_expires must be a real date as YYYY-MM-DD (it says "31/12/2027"); epc_band must be a letter from A to G (it says "H"); grade must be A, B or C, or blank (it says "Z"); lift must be yes or no (it says "maybe").',
      'Row 8: id is blank; district is blank; brma is blank; lat must be a latitude between -90 and 90 (it says "91"); lng must be a longitude between -180 and 180 (it says "200"); bedrooms must be a whole number from 0 to 10 (it says "ten"); nightly charge must be more than £0 and at most £2,000 (it says "-5"); available_from must be a real date as YYYY-MM-DD (it says "2026-02-30").',
    ])
  })
  it('I5: the same id twice in one file is refused, naming both rows', async () => {
    const d = await base()
    expect(await issuesOf(() => imp(d, [HEAD, row('X1'), row('X2'), row('X1')].join('\n')))).toEqual(['Row 4 (X1): id X1 is already used in row 2.'])
  })
  it('I6: add keeps every other property; replace makes the file the whole inventory (when nobody is placed in what it drops)', async () => {
    const d = await base()
    expect(imp(d, [HEAD, row('X1')].join('\n'), 'add').data.properties).toHaveLength(d.properties.length + 1)
    const r = imp(d, [HEAD, row('X1')].join('\n'), 'replace')
    expect(r.data.properties.map(p => p.id)).toEqual(['X1'])
    expect(r.removed).toHaveLength(d.properties.length)
    expect(await issuesOf(() => cmdReplaceProperties(d, supply, [], 'replace'))).toEqual([
      'Replacing the inventory with an empty list would remove every property.',
    ])
  })
  it('I7: a replace that would drop a property with a hold or a household in it is refused, and says which', async () => {
    const { d } = await place(await base(), 'HN-I-1')
    const csv = propertiesToCsv(d.properties.filter(p => p.id !== ATLAS))
    const msgs = await issuesOf(() => imp(d, csv, 'replace'))
    expect(msgs).toEqual([
      'Atlas Lodge, family rooms (P04) is not in the file, but 1 room is held, booked or lived in from 2 Nov 2026. Keep it in the file, or end those placements first.',
    ])
    expect(msgs.join(' ')).not.toMatch(/HN-I-1/)
  })
  it('I8 (Q17): fewer units than are held is refused with the date; down to exactly the number held is allowed', async () => {
    let d = await base()
    for (const ref of ['HN-I-1', 'HN-I-2']) d = (await place(d, ref)).d
    const atlas = (units: number) => propertiesToCsv([{ ...d.properties.find(p => p.id === ATLAS)!, units }])
    expect(await issuesOf(() => imp(d, atlas(1)))).toEqual([
      'Atlas Lodge, family rooms (P04): the file gives 1 room, but 2 rooms are held, booked or lived in on 2 Nov 2026. Keep at least 2, or end those placements first.',
    ])
    expect(unitsOf(imp(d, atlas(2)).data.properties.find(p => p.id === ATLAS))).toBe(2)
    // A file with no units column means one room each: refused the same way.
    const noUnits = [HEAD, 'P04,Atlas Lodge,51.544,0.012,Demo Borough,Inner East London,2,85,2026-09-01'].join('\n')
    expect((await issuesOf(() => imp(d, noUnits)))[0]).toMatch(/the file gives 1 room, but 2 rooms are held/)
  })
  it('I9: moving availability dates under a live stay is allowed, flagged, and becomes the officer’s task', async () => {
    let { d, seq } = await place(await base(), 'HN-I-1', 'P06')
    d = await walk(d, seq, 'checked_in')
    const p06 = d.properties.find(p => p.id === 'P06')!
    const r = imp(d, propertiesToCsv([{ ...p06, availableUntil: '2026-11-10' }]))
    expect(r.warnings).toEqual([
      'Oakfield Annex, room B (P06): availability would end on 10 Nov 2026, before a placement there ends. The officer gets a task to arrange the move or agree an extension.',
    ])
    expect(tasks(r.data).find(t => t.kind === 'availability_end' && t.seq === seq)).toMatchObject({ status: 'open', due: '2026-11-10T17:00:00.000Z' })
  })
  it('I10: a certificate already expired is accepted with a warning, and the property is then ruled out until renewed', async () => {
    const d = await base()
    const r = imp(d, [`${HEAD},gas_expires`, `${row('X1')},2026-10-01`].join('\n'))
    expect(r.warnings[0]).toBe('Row 2 (X1): the gas safety certificate expired on 2026-10-01. The property is ruled out of searches until it is renewed.')
    const s = await cmdSearch(r.data, officer(), single('HN-I-9'), { id: 'S-X', travel: estimateProvider })
    expect(s.result.candidates.find(c => c.propertyId === 'X1')!.blocks.map(b => b.code)).toContain('COMPLIANCE_EXPIRED')
  })
  it('I11: very large files are refused before they are read', async () => {
    const d = await base()
    const rows = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => row(`X${i}`))
    expect((await issuesOf(() => imp(d, [HEAD, ...rows].join('\n'))))[0]).toBe(
      `The file has ${MAX_IMPORT_ROWS + 1} rows. Import at most ${MAX_IMPORT_ROWS} properties at a time.`,
    )
    expect((await issuesOf(() => imp(d, HEAD + '\n' + 'x'.repeat(2_000_001))))[0]).toMatch(/^The file is too large/)
    // The limit itself is fine.
    const ok = imp(d, [HEAD, ...rows.slice(0, MAX_IMPORT_ROWS)].join('\n'))
    expect(ok.added).toHaveLength(MAX_IMPORT_ROWS)
  })
  it('I12: a file that is not CSV (a spreadsheet, a PDF, binary) is refused with what to do', async () => {
    const d = await base()
    for (const text of ['PK\u0003\u0004xl/workbook.xml', '%PDF-1.7 …', 'id,label\u0000\u0001'])
      expect(await issuesOf(() => imp(d, text))).toEqual([
        'This does not look like a CSV file. Save the spreadsheet as CSV (comma separated values) and try again.',
      ])
    expect(await issuesOf(() => imp(d, ''))).toEqual(['The file needs a header row and at least one property.'])
  })
  it('I13: supply and compliance and the administrator import; officers, managers, the head of service and the auditor cannot', async () => {
    const d = await base()
    const text = [HEAD, row('X1')].join('\n')
    for (const id of ['u-sup-1', 'u-adm-1']) expect(imp(d, text, 'add', as(id)).added).toEqual(['X1'])
    for (const id of ['u-ta-1', 'u-ooh-1', 'u-mgr-1', 'u-hos-1', 'u-aud-1'])
      expect(await refused(() => imp(d, text, 'add', as(id)))).toBeInstanceOf(PermissionError)
  })
  it('I14: one bad row stops the whole file: in replace mode nothing is dropped', async () => {
    const d = await base()
    const before = JSON.stringify(d.properties)
    await refused(() => imp(d, [HEAD, row('X1'), row('X2').replace(',2,90,', ',two,90,')].join('\n'), 'replace'))
    expect(JSON.stringify(d.properties)).toBe(before)
  })
  it('I15: the export round-trips units and the accessible-unit ring-fence (an update used to drop it)', async () => {
    const d = await base()
    const p17 = d.properties.find(p => p.id === 'P17')!
    expect(p17.reservedForAccessNeeds).toBe(true)
    const r = parsePropertiesCsv(propertiesToCsv(d.properties), at('10:00'), 'test')
    expect(r.errors).toEqual([])
    expect(r.properties.find(p => p.id === 'P17')!.reservedForAccessNeeds).toBe(true)
    expect(unitsOf(r.properties.find(p => p.id === ATLAS))).toBe(3)
    expect(r.properties.find(p => p.id === 'P01')!.units).toBeUndefined()
  })
})

// ---------- Cancellations ----------

describe('cancellations', () => {
  const cancel = (d: AppData, seq: number, ctx = officer(at('10:20')), reason = 'Provider rang: the room has a leak.') =>
    cmdTransition(d, ctx, seq, { action: 'cancel', reason })
  it('C1: from every state before move-in, each a sealed record with the reason', async () => {
    for (const st of ['held', 'provider_confirmed', 'offered', 'accepted'] as PlacementState[]) {
      let { d, seq } = await place(await base(), `HN-C-${st}`)
      d = await walk(d, seq, st)
      d = (await cancel(d, seq)).data
      expect(stateOf(d, seq).state, st).toBe('cancelled')
      expect(stateOf(d, seq).cancellation?.reason).toBe('Provider rang: the room has a leak.')
      expect((await verifyChain(d.chain)).ok).toBe(true)
    }
    expect(ALLOWED_FROM.cancel).toEqual(['held', 'provider_confirmed', 'offered', 'accepted'])
  })
  it('C2: not after move-in (the way out is a move-out), and not once ended', async () => {
    let { d, seq } = await place(await base(), 'HN-C-1')
    d = await walk(d, seq, 'checked_in')
    expect((await issuesOf(() => cancel(d, seq)))[0]).toBe('A placement that is “moved in” cannot move to “cancelled”.')
  })
  it('C3: a reason of at least 10 characters is required', async () => {
    const { d, seq } = await place(await base(), 'HN-C-1')
    expect(await issuesOf(() => cancel(d, seq, officer(), 'leak'))).toEqual(['Give the reason for cancelling (at least 10 characters).'])
  })
  it('C4: officers, managers and the head of service cancel; supply, the auditor and the administrator cannot', async () => {
    const { d, seq } = await place(await base(), 'HN-C-1')
    for (const id of ['u-ta-2', 'u-ooh-1', 'u-mgr-1', 'u-hos-1']) expect(stateOf((await cancel(d, seq, as(id, at('10:20')))).data, seq).state).toBe('cancelled')
    for (const id of ['u-sup-1', 'u-aud-1', 'u-adm-1']) expect(await refused(cancel(d, seq, as(id, at('10:20'))))).toBeInstanceOf(PermissionError)
  })
  it('C5: the room is free at once', async () => {
    let { d, seq } = await place(await base(), 'HN-C-1', 'P06')
    d = (await cancel(d, seq)).data
    const s = await cmdSearch(d, officer(at('10:25')), single('HN-C-2'), { id: 'S-C', travel: estimateProvider })
    expect(s.result.candidates.find(c => c.propertyId === 'P06')!.blocks.map(b => b.code)).not.toContain('ALREADY_BOOKED')
  })
  it('C6–C7: a pending approval and the open tasks close with a clear note; nothing is left open for it', async () => {
    let { d, seq } = await place(await base(), 'HN-C-1') // an override: waits for a manager
    expect(
      tasks(d, at('09:30', '2026-11-03'))
        .filter(t => t.seq === seq && t.status === 'open')
        .map(t => t.kind),
    ).toEqual(['approval', 'hold'])
    d = (await cancel(d, seq)).data
    const after = tasks(d, at('10:30')).filter(t => t.seq === seq)
    expect(after.filter(t => t.status === 'open')).toEqual([])
    expect(after.find(t => t.kind === 'approval')).toMatchObject({
      status: 'cancelled',
      closedBy: expect.stringMatching(/^Nothing left to approve: the placement was cancelled by Sam Okafor on 2 Nov 2026 \(record #\d+\)$/),
    })
    expect((await issuesOf(() => cmdDecideApproval(d, manager(), seq, { outcome: 'approved', reason: 'Agreed, near his sister.' })))[0]).toBe(
      'There is nothing left to approve: the placement was cancelled.',
    )
  })
  it('C7b: a task done before the cancellation keeps its sealed completion', async () => {
    let { d, seq } = await place(await base(), 'HN-C-1', 'P06')
    const morning = at('07:00', '2026-11-03')
    d = (await cmdCompleteTask(d, officer(morning), `hold:${seq}`, { evidence: 'Rang the provider; they will confirm by nine.', reference: 'CALL-77' })).data
    d = (await cancel(d, seq, officer(at('08:00', '2026-11-03')))).data
    expect(tasks(d, at('08:30', '2026-11-03')).find(t => t.id === `hold:${seq}`)).toMatchObject({ status: 'done', completion: { reference: 'CALL-77' } })
  })
  it('C8: a cancelled placement cannot be acted on: no step, no change of end, no out-of-hours, no approval', async () => {
    let { d, seq } = await place(await base(), 'HN-C-1')
    d = (await cancel(d, seq)).data
    for (const input of [
      { action: 'confirm_provider', contactName: 'Mo', providerReference: 'AT-1' },
      { action: 'offer', method: 'phone' },
      { action: 'cancel', reason: 'Cancelling a second time.' },
    ] as TransitionInput[])
      expect((await issuesOf(() => cmdTransition(d, officer(), seq, input)))[0]).toMatch(/cannot move to/)
    expect((await issuesOf(() => cmdExtendStay(d, officer(), seq, { newEnd: '2027-06-01', reason: 'Longer stay agreed.' })))[0]).toMatch(
      /This placement was cancelled, so there is no stay to change\. If the household still needs somewhere, start a new search for the case\./,
    )
    expect(await refused(cmdPlaceOutOfHours(d, officer(), seq, { reason: 'Household at the door with nowhere to sleep tonight.' }))).toBeInstanceOf(
      ValidationError,
    )
  })
  it('C9: a manager’s rejection before move-in cancels the placement and frees the room', async () => {
    let { d, seq } = await place(await base(), 'HN-C-1') // an override at Atlas Lodge: waits for a manager
    d = (await cmdDecideApproval(d, manager(), seq, { outcome: 'rejected', reason: 'Not a good enough reason to pass over the recommendation.' })).data
    expect(stateOf(d, seq, at('11:30'))).toMatchObject({ state: 'cancelled', cancellation: { byRejection: true } })
    expect(occupancyNow(d, at('11:30')).filter(o => o.seq === seq)).toEqual([])
  })
})

// ---------- Refusals ----------

describe('refusals', () => {
  async function offered() {
    let { d, seq } = await place(await base(), 'HN-R-1', 'P06')
    d = await walk(d, seq, 'offered')
    return { d, seq }
  }
  it('R1: the household’s reason is recorded in their words; a refusal is open only from an offer', async () => {
    let { d, seq } = await offered()
    expect(await issuesOf(() => cmdTransition(d, officer(at('10:20')), seq, { action: 'refuse', householdReason: 'too far' }))).toEqual([
      'Record the household’s reason in their words (at least 10 characters).',
    ])
    d = (await cmdTransition(d, officer(at('10:20')), seq, { action: 'refuse', householdReason: '  It is two buses from the dialysis unit.  ' })).data
    expect(stateOf(d, seq).refusal?.reason).toBe('It is two buses from the dialysis unit.')
    const held = await place(await base(), 'HN-R-2', 'P06')
    expect((await issuesOf(() => cmdTransition(held.d, officer(), held.seq, { action: 'refuse', householdReason: 'Too far from the unit.' })))[0]).toMatch(
      /“held” cannot move to “refused”/,
    )
  })
  it('R2: a manager-review task is created for the team manager queue and completed with evidence (not by the officer)', async () => {
    let { d, seq } = await offered()
    d = (await cmdTransition(d, officer(at('10:20')), seq, { action: 'refuse', householdReason: 'It is two buses from the dialysis unit.' })).data
    const t = tasks(d).find(x => x.kind === 'refusal_review')!
    expect(t).toMatchObject({ status: 'open', owner: { kind: 'role', role: 'team_manager' }, due: '2026-11-02T17:00:00.000Z' })
    expect(await refused(cmdCompleteTask(d, officer(), t.id, { evidence: 'Reviewed with the officer.', reference: 'NOTE-1' }))).toBeInstanceOf(PermissionError)
    d = (await cmdCompleteTask(d, manager(), t.id, { evidence: 'Reviewed: the journey is a fair reason. New search under way.', reference: 'REV-0412' })).data
    expect(tasks(d).find(x => x.id === t.id)).toMatchObject({ status: 'done', completion: { reference: 'REV-0412' } })
  })
  it('R3: the room is free again as soon as the refusal is recorded', async () => {
    let { d, seq } = await offered()
    d = (await cmdTransition(d, officer(at('10:20')), seq, { action: 'refuse', householdReason: 'It is two buses from the dialysis unit.' })).data
    expect(occupancyNow(d, at('10:30')).filter(o => o.seq === seq)).toEqual([])
  })
  it('R5: the product draws no legal conclusion from a refusal', async () => {
    let { d, seq } = await offered()
    d = (await cmdTransition(d, officer(at('10:20')), seq, { action: 'refuse', householdReason: 'It is two buses from the dialysis unit.' })).data
    const words = [
      describeEvent(d.chain[d.chain.length - 1].snapshot as never),
      ...tasks(d)
        .filter(t => t.seq === seq)
        .flatMap(t => [t.title, t.detail ?? '', t.closedBy ?? '']),
    ].join(' ')
    expect(words).toMatch(/draws no conclusion/)
    expect(words).not.toMatch(/intentional|discharg|duty (has )?ended|unreasonabl|suitable offer|final offer/i)
  })
})
