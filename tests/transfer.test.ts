import { describe, expect, it } from 'vitest'
import { verifyChain } from '../src/audit/chain'
import { decisionRecords, linkedStoryOf, placementOf, placementsFrom, tasksFrom } from '../src/audit/records'
import { SCENARIOS } from '../src/data/households'
import { STAFF } from '../src/data/staff'
import type { DecisionInput } from '../src/engine/decision'
import { OccupancyConflictError, occupancyOf } from '../src/engine/occupancy'
import { sharedStayDay } from '../src/engine/placement'
import { canFindMove } from '../src/engine/transfer'
import type { Household } from '../src/engine/types'
import { ValidationError } from '../src/engine/validate'
import { cmdDecide, cmdDecideApproval, cmdSearch, cmdTransition, type CommandCtx } from '../src/store/commands'
import { activeRulesetOf, seed, type AppData } from '../src/store/data'
import { estimateProvider } from '../src/travel/estimate'

// Transfers through the same commands the screens call. A pregnant woman
// placed in B&B on Monday 2 Nov 2026, moved in that night; the move is found
// and made on later days.
const TODAY = '2026-11-02'
const at = (hhmm: string, date = TODAY) => `${date}T${hhmm}:00.000Z`
const as = (id: string, now = at('10:00'), today = now.slice(0, 10)): CommandCtx => ({ user: STAFF.find(s => s.id === id)!, now, today })
const officer = (now = at('10:00')) => as('u-ta-1', now)
const manager = (now = at('11:00')) => as('u-mgr-1', now)
const review = { resultsOpenedAt: at('09:55'), propertiesOpened: [], comparisonOpened: false }
const household = (id: string, over: Partial<Household> = {}, today = TODAY) => ({ ...SCENARIOS.find(s => s.id === id)!.household(today), ...over })
const refused = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as Error
  }
  throw new Error('expected the store to refuse')
}
const placement = (d: AppData, seq: number, now: string) => placementOf(d.chain, decisionRecords(d.chain).find(r => r.seq === seq)!, now)!

/** Choose a property from a search: accept it if recommended, else a recorded override. */
function choose(s: { recommendedId: string | null; household: Household }, propertyId: string, over: Partial<DecisionInput> = {}): DecisionInput {
  const rec = s.recommendedId === propertyId
  return {
    outcome: rec ? 'accepted' : 'override',
    chosenPropertyId: propertyId,
    ...(rec ? {} : { overrideReason: 'household_preference' as const }),
    reasonText: rec ? '' : 'Household asked for this one: nearer the sister who helps with appointments.',
    startDate: s.household.needFrom,
    confirmedFullListReviewed: true,
    ...over,
  }
}

const sixWeek = (today: string): Partial<DecisionInput> => ({
  emergency: { reasonCode: 'out_of_hours', reasonText: 'Excluded by family at 23:00, pregnant, nowhere safe tonight.' },
  moveOnPlan: { targetDate: '2026-11-30', route: 'self_contained_ta', ownerUserId: 'u-ta-2' },
  startDate: today,
})

/** A pregnant woman in B&B (P04), approved and moved in on 2 Nov. Decision #1. */
async function inBnb(): Promise<AppData> {
  let d = await seed(at('09:00'), TODAY)
  const s = await cmdSearch(d, officer(), household('outofhours'), { id: 'S-BNB', travel: estimateProvider })
  d = (await cmdDecide(s.data, officer(), 'S-BNB', choose(s.result, 'P04', sixWeek(TODAY)), review)).data
  d = (await cmdDecideApproval(d, manager(), 1, { outcome: 'approved', reason: 'Agreed: last resort tonight, plan in place.' })).data
  for (const input of [
    { action: 'confirm_provider', contactName: 'Night desk', providerReference: 'AT-1', unitReference: 'Room 12' },
    { action: 'offer', method: 'in_person' },
    { action: 'accept' },
    { action: 'check_in', checkedInOn: TODAY },
  ] as const)
    d = (await cmdTransition(d, officer(at('11:30')), 1, input)).data
  return d
}

/** "Find a move" on 20 Nov: a search for the same case linked to decision #1, and the decision for a self-contained flat. */
async function findMove(d: AppData, propertyId = 'P03', id = 'S-MOVE', now = at('10:00', '2026-11-20')) {
  const h = household('outofhours', { needFrom: '2026-11-23' }, '2026-11-20')
  const s = await cmdSearch(d, officer(now), h, { id, travel: estimateProvider, transferFrom: 1 })
  const dec = await cmdDecide(s.data, officer(now), id, choose(s.result, propertyId, { startDate: '2026-11-23' }), { ...review, resultsOpenedAt: now })
  return { d: dec.data, seq: dec.record.seq, search: s.result }
}

describe('transfers (A.4)', () => {
  it('"Find a move" is open only on a household that has moved in, once at a time', async () => {
    const d = await inBnb()
    const ps = placementsFrom(d.chain, at('10:00', '2026-11-20'))
    expect(canFindMove(ps[0], ps)).toEqual({ ok: true })
    const { d: d2 } = await findMove(d)
    const ps2 = placementsFrom(d2.chain, at('10:05', '2026-11-20'))
    expect(canFindMove(ps2[0], ps2)).toMatchObject({ ok: false, reason: expect.stringMatching(/A move is already in progress: .*decision #\d+ \(held\)/) })
    expect(canFindMove(ps2[1], ps2)).toMatchObject({ ok: false, reason: expect.stringMatching(/has not moved in yet/) })
  })

  it('the search keeps the case reference, is linked, and the old placement is not flagged as a duplicate', async () => {
    const d = await inBnb()
    const wrongCase = await refused(
      cmdSearch(d, officer(at('10:00', '2026-11-20')), household('outofhours', { caseRef: 'HN-OTHER', needFrom: '2026-11-23' }, '2026-11-20'), {
        id: 'S-X',
        travel: estimateProvider,
        transferFrom: 1,
      }),
    )
    expect(wrongCase).toBeInstanceOf(ValidationError)
    expect((wrongCase as ValidationError).issues[0]).toMatchObject({ path: 'caseRef', message: expect.stringMatching(/keeps the case reference/) })
    const { search } = await findMove(d)
    expect(search.transferFrom).toMatchObject({ seq: 1, propertyId: 'P04', propertyLabel: 'Atlas Lodge, family rooms' })
    expect(search.validation?.some(i => /already has a placement/.test(i.message))).toBe(false)
  })

  it('the decision seals the link; the old placement stays live and keeps its room until the move', async () => {
    const d0 = await inBnb()
    const { d, seq } = await findMove(d0)
    const now = at('12:00', '2026-11-20')
    const occ = occupancyOf(placementsFrom(d.chain, now), now)
    expect(occ.filter(o => o.caseRef === 'HN-26-0399' || o.seq === 1 || o.seq === seq).map(o => [o.seq, o.propertyId, o.kind])).toEqual([
      [1, 'P04', 'in_residence'],
      [seq, 'P03', 'hold'],
    ])
    const rec = decisionRecords(d.chain).find(r => r.seq === seq)!
    expect(rec.snapshot.schema === 'placement-decision/2' && rec.snapshot.terms?.transferFrom).toMatchObject({ seq: 1, rowHash: d.chain[0].rowHash })
    expect(placement(d, 1, now).state).toBe('checked_in')
  })

  it('the move-in closes the old placement in the same step: both records point at each other, the six-week ladder stops at the real date', async () => {
    let { d, seq } = await findMove(await inBnb())
    const booked = at('15:00', '2026-11-20')
    const now = at('15:00', '2026-11-23')
    for (const input of [
      { action: 'confirm_provider', contactName: 'Mo Patel', providerReference: 'RH-2' },
      { action: 'offer', method: 'phone' },
      { action: 'accept' },
    ] as const)
      d = (await cmdTransition(d, officer(booked), seq, input)).data
    // Before the move, the ladder is still running for the old placement.
    expect(tasksFrom(d.chain, d.properties, activeRulesetOf(d), now).some(t => t.id.startsWith('bnb-review:1:') && t.status === 'open')).toBe(true)
    const before = d.chain.length
    const moved = await cmdTransition(d, officer(now), seq, { action: 'check_in', checkedInOn: '2026-11-23' })
    d = moved.data
    expect(d.chain.length).toBe(before + 2)
    expect(moved.closed?.snapshot.about?.seq).toBe(1)
    const old = placement(d, 1, now)
    expect(old).toMatchObject({ state: 'moved_out', movedOutOn: '2026-11-23', transferredTo: { seq, propertyLabel: expect.any(String), on: '2026-11-23' } })
    expect(placement(d, seq, now).transferFrom?.seq).toBe(1)
    expect(sharedStayDay(old, at('10:00', '2026-12-30'))).toMatchObject({ day: 21, ended: true, breached: false })
    const tasks = tasksFrom(d.chain, d.properties, activeRulesetOf(d), at('10:00', '2026-12-30'))
    expect(tasks.filter(t => t.seq === 1 && t.status === 'open' && t.kind.startsWith('bnb'))).toEqual([])
    expect((await verifyChain(d.chain)).ok).toBe(true)
    // The room at Atlas Lodge is free again from the move date.
    const occ = occupancyOf(placementsFrom(d.chain, now), now).filter(o => o.propertyId === 'P04')
    expect(occ.map(o => [o.kind, o.to])).toEqual([['past', '2026-11-23']])
    // One story across both records, in order.
    const story = linkedStoryOf(d.chain, decisionRecords(d.chain).find(r => r.seq === seq)!)
    expect(story[0].decisionSeq).toBe(1)
    expect(story.map(e => e.decisionSeq)).toContain(seq)
    expect(story.find(e => /moved to .* on 23 Nov 2026: a transfer/.test(e.text))?.decisionSeq).toBe(1)
  })

  it('a move-in date before the household moved in at the old placement is refused', async () => {
    let { d, seq } = await findMove(await inBnb())
    for (const input of [
      { action: 'confirm_provider', contactName: 'Mo Patel', providerReference: 'RH-2' },
      { action: 'offer', method: 'phone' },
      { action: 'accept' },
    ] as const)
      d = (await cmdTransition(d, officer(at('15:00', '2026-11-20')), seq, input)).data
    const e = (await refused(cmdTransition(d, officer(at('15:00', '2026-11-23')), seq, { action: 'check_in', checkedInOn: '2026-11-01' }))) as ValidationError
    expect(e.issues.map(i => i.path)).toContain('pl-checkedInOn')
  })

  it('if the new placement is refused, cancelled or its hold lapses, the old one is exactly as it was', async () => {
    const base = await inBnb()
    const snapshotOld = (d: AppData, now: string) => JSON.stringify(placement(d, 1, now))
    const now = at('16:00', '2026-11-20')
    // Refused
    {
      let { d, seq } = await findMove(base)
      const was = snapshotOld(d, now)
      for (const input of [
        { action: 'confirm_provider', contactName: 'Mo Patel', providerReference: 'RH-2' },
        { action: 'offer', method: 'phone' },
        { action: 'refuse', householdReason: 'Too far from the midwife and her sister.' },
      ] as const)
        d = (await cmdTransition(d, officer(now), seq, input)).data
      expect(placement(d, seq, now).state).toBe('refused')
      expect(snapshotOld(d, now)).toBe(was)
      // And a new move can be looked for again.
      const ps = placementsFrom(d.chain, now)
      expect(canFindMove(ps[0], ps)).toEqual({ ok: true })
    }
    // Cancelled
    {
      let { d, seq } = await findMove(base)
      const was = snapshotOld(d, now)
      d = (await cmdTransition(d, officer(now), seq, { action: 'cancel', reason: 'Landlord withdrew the flat this morning.' })).data
      expect(snapshotOld(d, now)).toBe(was)
    }
    // Hold lapsed
    {
      const { d } = await findMove(base)
      const later = at('12:00', '2026-11-25')
      expect(placementsFrom(d.chain, later).find(p => p.transferFrom)?.state).toBe('hold_expired')
      expect(placement(d, 1, later).state).toBe('checked_in')
    }
  })

  it('a decision for a move is refused once the household has left, or while another move is live', async () => {
    let d = await inBnb()
    const h = household('outofhours', { needFrom: '2026-11-23' }, '2026-11-20')
    const now = at('10:00', '2026-11-20')
    const s1 = await cmdSearch(d, officer(now), h, { id: 'S-M1', travel: estimateProvider, transferFrom: 1 })
    const s2 = await cmdSearch(s1.data, officer(now), h, { id: 'S-M2', travel: estimateProvider, transferFrom: 1 })
    d = (await cmdDecide(s2.data, officer(now), 'S-M1', choose(s1.result, 'P03', { startDate: '2026-11-23' }), review)).data
    const second = await refused(cmdDecide(d, officer(now), 'S-M2', choose(s2.result, 'P11', { startDate: '2026-11-23' }), review))
    expect(second.message).toMatch(/A move from Atlas Lodge, family rooms is already in progress \(decision #\d+, held\)\. Carry that on, or cancel it first\./)
    // The household leaves before a move is decided.
    let e = await inBnb()
    const s3 = await cmdSearch(e, officer(now), h, { id: 'S-M3', travel: estimateProvider, transferFrom: 1 })
    e = (
      await cmdTransition(s3.data, officer(now), 1, {
        action: 'move_out',
        movedOutOn: '2026-11-20',
        reason: 'Went to stay with family',
        destination: 'left',
      })
    ).data
    const late = await refused(cmdDecide(e, officer(now), 'S-M3', choose(s3.result, 'P03', { startDate: '2026-11-23' }), review))
    expect(late.message).toMatch(/no longer at Atlas Lodge, family rooms \(moved out on 20 Nov 2026\), so this is no longer a move/)
  })

  it('two moves competing for the last room: the second is refused at the moment of decision, with dates only', async () => {
    // Two households each in B&B want the same one-unit flat for the same dates.
    let d = await inBnb()
    const now = at('10:00', '2026-11-20')
    const other = household('dialysis', { caseRef: 'HN-26-0500', needFrom: '2026-11-23' }, '2026-11-20')
    const sOther = await cmdSearch(d, officer(now), other, { id: 'S-OTHER', travel: estimateProvider })
    const mine = await cmdSearch(sOther.data, officer(now), household('outofhours', { needFrom: '2026-11-23' }, '2026-11-20'), {
      id: 'S-MOVE',
      travel: estimateProvider,
      transferFrom: 1,
    })
    const flat = 'P03'
    expect(mine.result.candidates.find(c => c.propertyId === flat)!.eligible).toBe(true)
    expect(sOther.result.candidates.find(c => c.propertyId === flat)!.eligible).toBe(true)
    d = (await cmdDecide(mine.data, as('u-ta-2', now), 'S-OTHER', choose(sOther.result, flat, { startDate: '2026-11-23' }), review)).data
    const e = await refused(cmdDecide(d, officer(at('10:01', '2026-11-20')), 'S-MOVE', choose(mine.result, flat, { startDate: '2026-11-23' }), review))
    expect(e).toBeInstanceOf(OccupancyConflictError)
    expect(e.message).toMatch(/was taken after this search ran \(Held for another case until/)
    expect(e.message).not.toMatch(/HN-26-0500/)
    expect(placement(d, 1, now).state).toBe('checked_in')
  })
})

describe('refusal of a transfer offer (A.5 R6)', () => {
  it('leaves the old placement as it was, and a new search can carry both links: the move, and the refused offer', async () => {
    let { d, seq } = await findMove(await inBnb())
    const now = at('16:00', '2026-11-20')
    for (const input of [
      { action: 'confirm_provider', contactName: 'Mo Patel', providerReference: 'RH-2' },
      { action: 'offer', method: 'phone' },
      { action: 'refuse', householdReason: 'Too far from the midwife and her sister.' },
    ] as const)
      d = (await cmdTransition(d, officer(now), seq, input)).data
    expect(placement(d, 1, now).state).toBe('checked_in')
    const again = await cmdSearch(d, officer(now), household('outofhours', { needFrom: '2026-11-23' }, '2026-11-20'), {
      id: 'S-AGAIN',
      travel: estimateProvider,
      transferFrom: 1,
      follows: seq,
    })
    expect(again.result).toMatchObject({ transferFrom: { seq: 1 }, follows: { seq, endedAs: 'refused' } })
    expect(tasksFrom(d.chain, d.properties, activeRulesetOf(d), now).find(t => t.kind === 'refusal_review' && t.seq === seq)?.status).toBe('open')
  })
})

describe('a new search after a refusal (A.5 refusals)', () => {
  it('is linked to the refused offer, keeps the case reference, and the decision records what came before', async () => {
    let d = await seed(at('09:00'), TODAY)
    const s = await cmdSearch(d, officer(), household('dialysis'), { id: 'S-1', travel: estimateProvider })
    d = (await cmdDecide(s.data, officer(), 'S-1', choose(s.result, s.result.recommendedId!), review)).data
    for (const input of [
      { action: 'confirm_provider', contactName: 'Mo Patel', providerReference: 'NL-1' },
      { action: 'offer', method: 'phone' },
    ] as const)
      d = (await cmdTransition(d, officer(), 1, input)).data
    // Not yet refused: a follow-up search is refused, and says why.
    const early = (await refused(cmdSearch(d, officer(), household('dialysis'), { id: 'S-2', travel: estimateProvider, follows: 1 }))) as ValidationError
    expect(early.issues[0].message).toMatch(/only a placement that was refused, cancelled or lapsed/)
    d = (await cmdTransition(d, officer(), 1, { action: 'refuse', householdReason: 'Third floor with no lift and a buggy.' })).data
    const again = await cmdSearch(d, officer(), household('dialysis'), { id: 'S-2', travel: estimateProvider, follows: 1 })
    expect(again.result.follows).toMatchObject({ seq: 1, endedAs: 'refused' })
    // The refused property is free again: it is not ruled out as booked.
    expect(again.result.candidates.find(c => c.propertyId === s.result.recommendedId)!.blocks.map(b => b.code)).not.toContain('ALREADY_BOOKED')
    const dec = await cmdDecide(again.data, officer(), 'S-2', choose(again.result, again.result.recommendedId!), review)
    expect(dec.record.snapshot.terms?.follows).toMatchObject({ seq: 1, endedAs: 'refused' })
    const story = linkedStoryOf(dec.data.chain, dec.record)
    expect(story.map(e => e.decisionSeq)).toEqual([1, 1, 1, 1, dec.record.seq])
    expect(story[story.length - 1].text).toMatch(/Follows the refused offer of .* \(decision #1\)/)
  })
})

describe('a move search that finds nothing suitable', () => {
  it('seals the link as evidence the move was looked for, and leaves the household where it is', async () => {
    const d0 = await inBnb()
    const now = at('10:00', '2026-11-20')
    const s = await cmdSearch(d0, officer(now), household('outofhours', { needFrom: '2026-11-23' }, '2026-11-20'), {
      id: 'S-NONE',
      travel: estimateProvider,
      transferFrom: 1,
    })
    // Pretend nothing passed: a "no suitable option" decision is only valid when no option is eligible.
    const none = { ...s.result, candidates: s.result.candidates.map(c => ({ ...c, eligible: false })), recommendedId: null }
    const d = { ...s.data, searches: [none, ...s.data.searches.filter(x => x.id !== 'S-NONE')] }
    const dec = await cmdDecide(
      d,
      officer(now),
      'S-NONE',
      {
        outcome: 'no_suitable',
        chosenPropertyId: null,
        reasonText: 'Rang the leasing team and two providers; nothing one-bed until January.',
        startDate: '2026-11-23',
        confirmedFullListReviewed: true,
      },
      review,
    )
    expect(dec.record.snapshot.terms?.transferFrom?.seq).toBe(1)
    expect(placement(dec.data, 1, now).state).toBe('checked_in')
    expect(linkedStoryOf(dec.data.chain, dec.record).at(-1)?.text).toMatch(
      /The search was for a move from Atlas Lodge, family rooms \(decision #1\); the household stays there\./,
    )
  })
})
