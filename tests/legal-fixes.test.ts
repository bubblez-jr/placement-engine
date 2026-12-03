import { describe, expect, it } from 'vitest'
import { clocksNow, decisionRecords, placementOf, tasksFrom, termsRows } from '../src/audit/records'
import { caseNoteText } from '../src/audit/exports'
import { SCENARIOS } from '../src/data/households'
import { STAFF } from '../src/data/staff'
import type { DecisionInput } from '../src/engine/decision'
import { endOfDay } from '../src/engine/dates'
import { sharedStayDay, sharedStayLimitDate, sixWeekLimit } from '../src/engine/placement'
import { cmdDecide, cmdPlaceOutOfHours, cmdSearch, cmdTransition, type CommandCtx } from '../src/store/commands'
import { activeRulesetOf, seed, type AppData } from '../src/store/data'
import { estimateProvider } from '../src/travel/estimate'

// Regression tests for the faults the legal review pack found in the product's
// own consistency (docs/LEGAL-REVIEW-PACK.md). Each block names the item.

const at = (hhmm: string, date: string) => `${date}T${hhmm}:00.000Z`
const as = (id: string, now: string): CommandCtx => ({ user: STAFF.find(s => s.id === id)!, now, today: now.slice(0, 10) })
const review = (now: string) => ({ resultsOpenedAt: now, propertiesOpened: [], comparisonOpened: false })
const tasks = (d: AppData, now: string) => tasksFrom(d.chain, d.properties, activeRulesetOf(d), now)

/** A family placed in B&B: planned start Monday 2 Nov 2026 (the pack's worked example). */
export async function bnbPlacement(opts: { start?: string; household?: (today: string) => ReturnType<(typeof SCENARIOS)[number]['household']> } = {}) {
  const MON = opts.start ?? '2026-11-02'
  const night = at('22:00', MON)
  const d0 = await seed(at('09:00', MON), MON)
  const household = (opts.household ?? SCENARIOS.find(s => s.id === 'outofhours')!.household)(MON)
  const { data, result } = await cmdSearch(d0, as('u-ooh-1', night), household, { id: 'S-BNB', travel: estimateProvider })
  const input: DecisionInput = {
    outcome: 'accepted',
    chosenPropertyId: result.recommendedId,
    reasonText: '',
    startDate: MON,
    confirmedFullListReviewed: true,
    consent: { status: 'given', givenBy: 'Adult 1', method: 'in_person' },
    emergency: { reasonCode: 'out_of_hours', reasonText: 'Excluded by family at 21:00; no self-contained unit free tonight.' },
    moveOnPlan: { targetDate: '2026-12-01', route: 'self_contained_ta', ownerUserId: 'u-ta-2' },
  }
  let d = (await cmdDecide(data, as('u-ooh-1', night), result.id, input, review(night))).data
  d = (await cmdPlaceOutOfHours(d, as('u-ooh-1', at('22:05', MON)), 1, { reason: 'Pregnant, nowhere to stay, no manager reachable tonight.' })).data
  for (const step of [
    { action: 'confirm_provider', contactName: 'Night desk', providerReference: 'AT-1' },
    { action: 'offer', method: 'in_person' },
    { action: 'accept' },
  ] as const)
    d = (await cmdTransition(d, as('u-ooh-1', at('22:10', MON)), 1, step)).data
  return { d, rec: () => decisionRecords(d.chain)[0] }
}

describe('4.4: one six-week limit date everywhere', () => {
  it('before move-in: provisional, from the planned start, on every view', async () => {
    const { d, rec } = await bnbPlacement()
    const now = at('09:00', '2026-11-03')
    const p = placementOf(d.chain, rec(), now)!
    expect(sixWeekLimit(p)).toEqual({ date: '2026-12-14', countedFrom: '2026-11-02', provisional: true })
    expect(sharedStayLimitDate(p)).toBe('2026-12-14')
    const clock = clocksNow(d.chain, rec()).find(c => c.key === 'bnb-limit')!
    expect(clock.due).toBe('2026-12-14')
    expect(clock.label).toMatch(/provisional: counted from the planned start/)
    expect(termsRows(rec(), d.chain).find(([k]) => k === 'Six-week limit')![1]).toMatch(
      /^14 Dec 2026 \(provisional: counted from the planned start, 2 Nov 2026/,
    )
    expect(caseNoteText(d.chain, rec(), now)).toMatch(/Six-week limit: 14 Dec 2026 \(provisional/)
    const limitTask = tasks(d, at('09:00', '2026-12-08')).find(t => t.kind === 'bnb_limit')!
    expect(limitTask.due).toBe(endOfDay('2026-12-14'))
  })

  it('after a later move-in: counted from the move-in, on every view (the sealed decision is unchanged)', async () => {
    let { d, rec } = await bnbPlacement()
    const sealed = JSON.stringify(rec().snapshot)
    d = (await cmdTransition(d, as('u-ta-1', at('10:00', '2026-11-04')), 1, { action: 'check_in', checkedInOn: '2026-11-04' })).data
    const r = decisionRecords(d.chain)[0]
    expect(JSON.stringify(r.snapshot)).toBe(sealed)
    expect(r.snapshot.clocks.find(c => c.key === 'bnb-limit')!.due).toBe('2026-12-14') // as sealed
    const now = at('09:00', '2026-11-05')
    const p = placementOf(d.chain, r, now)!
    expect(sixWeekLimit(p)).toEqual({ date: '2026-12-16', countedFrom: '2026-11-04', provisional: false })
    expect(clocksNow(d.chain, r).find(c => c.key === 'bnb-limit')!).toMatchObject({
      due: '2026-12-16',
      label: expect.stringMatching(/counted from the move-in on 4 Nov 2026/),
    })
    expect(termsRows(r, d.chain).find(([k]) => k === 'Six-week limit')![1]).toMatch(/^16 Dec 2026 \(counted from the move-in on 4 Nov 2026\)/)
    expect(caseNoteText(d.chain, r, now)).toMatch(/Six-week limit: 16 Dec 2026 \(counted from the move-in/)
    // The ladder and the counter agree: day 42 on 16 Dec, over the limit from 17 Dec.
    const t = tasks(d, at('09:00', '2026-12-16')).find(x => x.kind === 'bnb_limit')!
    expect(t.due).toBe(endOfDay('2026-12-16'))
    expect(sharedStayDay(p, at('12:00', '2026-12-16'))).toMatchObject({ day: 42, breached: false })
    expect(sharedStayDay(p, at('12:00', '2026-12-17'))).toMatchObject({ day: 43, breached: true })
  })

  it('the day-42 task says the last day, not a breach; the breach wording appears only from day 43', async () => {
    let { d } = await bnbPlacement()
    d = (await cmdTransition(d, as('u-ta-1', at('10:00', '2026-11-02')), 1, { action: 'check_in', checkedInOn: '2026-11-02' })).data
    const day42 = tasks(d, at('09:00', '2026-12-14')).find(x => x.kind === 'bnb_limit')!
    expect(day42.title).toBe('Last day of the six-week limit: head of service to act before the family goes over it (Oakfield Annex, room B)')
    expect(day42.title).not.toMatch(/breach/)
    expect(day42.detail).toMatch(/^42 of 42 days used/)
    const day43 = tasks(d, at('09:00', '2026-12-15')).find(x => x.kind === 'bnb_limit')!
    expect(day43.detail).toMatch(/^Over the limit: 43 days used of 42/)
  })
})
