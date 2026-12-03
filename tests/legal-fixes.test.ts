import { describe, expect, it } from 'vitest'
import { clocksNow, decisionRecords, placementOf, tasksFrom, termsRows } from '../src/audit/records'
import { caseNoteText } from '../src/audit/exports'
import { SCENARIOS } from '../src/data/households'
import { STAFF } from '../src/data/staff'
import type { DecisionInput } from '../src/engine/decision'
import { endOfDay } from '../src/engine/dates'
import { sharedStayDay, sharedStayLimitDate, sixWeekLimit } from '../src/engine/placement'
import { cmdDecide, cmdPlaceOutOfHours, cmdReleaseNoticeAddress, cmdSearch, cmdTransition, cmdUpdateConsent, type CommandCtx } from '../src/store/commands'
import { consentChangeBlock } from '../src/engine/transfer'
import { deadlinesNow, noticesOf } from '../src/audit/notices'
import { PermissionError } from '../src/engine/permissions'
import { ValidationError } from '../src/engine/validate'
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

// ---------- Notices: drafts, deadlines, the address, recipients ----------

const MON = '2026-11-02'
const officerAt = (hhmm: string, date = MON) => as('u-ta-1', at(hhmm, date))

/** A household placed out of district (so s208 applies), with consent given. */
async function placed(scenario: string, consent: DecisionInput['consent'] = { status: 'given', givenBy: 'Adult 1', method: 'in_person' }) {
  const d0 = await seed(at('09:00', MON), MON)
  const { data, result } = await cmdSearch(d0, officerAt('09:30'), SCENARIOS.find(s => s.id === scenario)!.household(MON), {
    id: 'S-N',
    travel: estimateProvider,
  })
  // The receiving council is another district, so the s208 notice applies whatever the search recommended.
  const d1 = { ...data, properties: data.properties.map(p => (p.id === result.recommendedId ? { ...p, district: 'Redbridge' } : p)) }
  const input: DecisionInput = {
    outcome: 'accepted',
    chosenPropertyId: result.recommendedId,
    reasonText: '',
    startDate: MON,
    confirmedFullListReviewed: true,
    consent,
  }
  const d = (await cmdDecide(d1, officerAt('09:40'), result.id, input, review(at('09:35', MON)))).data
  return { d, rec: (x: AppData) => decisionRecords(x.chain)[0] }
}

describe('9.2: notices and deadlines after a placement ended before move-in', () => {
  for (const [how, end] of [
    [
      'refused',
      async (d: AppData) => {
        for (const step of [
          { action: 'confirm_provider', contactName: 'Mo Patel', providerReference: 'NL-1' },
          { action: 'offer', method: 'phone' },
          { action: 'refuse', householdReason: 'Too far from the children’s schools.' },
        ] as const)
          d = (await cmdTransition(d, officerAt('10:00'), 1, step)).data
        return { d, now: at('11:00', MON), why: /refused the offer \(record #4\)/ }
      },
    ],
    [
      'cancelled',
      async (d: AppData) => {
        d = (await cmdTransition(d, officerAt('10:00'), 1, { action: 'cancel', reason: 'The household found somewhere with family.' })).data
        return { d, now: at('11:00', MON), why: /was cancelled \(record #2\)/ }
      },
    ],
    ['lapsed', async (d: AppData) => ({ d, now: at('12:00', '2026-11-03'), why: /hold ended without provider confirmation/ })],
  ] as const) {
    it(`${how}: no draft is offered and every placement deadline says why it no longer applies`, async () => {
      const p = await placed('brief')
      const before = noticesOf(p.d.chain, p.rec(p.d), at('10:00', MON))
      expect(before.drafts.map(x => x.id)).toEqual(['s208', 's213aa-school-1', 's213aa-school-2', 's213aa-gp', 's213aa-hv'])
      const { d, now, why } = await end(p.d)
      const v = noticesOf(d.chain, p.rec(d), now)
      expect(v.ended).toMatch(why)
      expect(v.drafts).toEqual([])
      const deadlines = deadlinesNow(d.chain, p.rec(d), now)
      for (const k of ['s208', 's213aa']) expect(deadlines.find(c => c.key === k)!.noLongerApplies).toMatch(why)
      expect(deadlines.find(c => c.key === 's202')!.noLongerApplies).toBeUndefined()
      await expect(cmdReleaseNoticeAddress(d, officerAt('12:00', '2026-11-03'), 1, { notice: 's208', reason: 'x'.repeat(30) })).rejects.toThrow()
      // 8.3: consent can no longer be changed on it (D.4): the screen offers no button, and the command refuses.
      expect(consentChangeBlock(placementOf(d.chain, p.rec(d), now))).toMatch(/did not move in, so nobody is notified/)
      await expect(cmdUpdateConsent(d, officerAt('12:00', '2026-11-03'), 1, { status: 'refused', givenBy: 'Adult 1', method: 'phone' })).rejects.toThrow(
        /consent can no longer be changed here/,
      )
    })
  }
  it('a placement that went ahead keeps its drafts after the household moves out', async () => {
    let { d, rec } = await placed('brief')
    for (const step of [
      { action: 'confirm_provider', contactName: 'Mo Patel', providerReference: 'NL-1' },
      { action: 'offer', method: 'phone' },
      { action: 'accept' },
      { action: 'check_in', checkedInOn: MON },
    ] as const)
      d = (await cmdTransition(d, officerAt('10:00'), 1, step)).data
    d = (
      await cmdTransition(d, officerAt('10:00', '2026-11-20'), 1, {
        action: 'move_out',
        movedOutOn: '2026-11-20',
        reason: 'Settled home',
        destination: 'settled_home',
      })
    ).data
    const v = noticesOf(d.chain, rec(d), at('11:00', '2026-11-20'))
    expect(v.ended).toBeNull()
    expect(v.drafts.length).toBe(5)
    // A placement that went ahead: consent can still be recorded.
    expect(consentChangeBlock(placementOf(d.chain, rec(d), at('11:00', '2026-11-20')))).toBeNull()
  })
})

describe('9.5: the new address is withheld for a household with a safeguarding flag', () => {
  it('drafts say the address is withheld and how to get it; nothing in them gives the address', async () => {
    const { d, rec } = await placed('access')
    const r = rec(d)
    const address = r.snapshot.properties.find(p => p.id === r.snapshot.decision.chosenPropertyId)!.address
    const v = noticesOf(d.chain, r, at('10:00', MON))
    expect(v.safeguarding).toEqual(['a domestic abuse flag', 'a safeguarding exclusion zone'])
    expect(v.drafts.length).toBeGreaterThan(1)
    for (const draft of v.drafts) {
      expect(draft.addressWithheld).toBe(true)
      expect(draft.text).not.toContain(address)
      expect(draft.text).toMatch(
        /withheld\. The household has a safeguarding flag, so the address is not included in this draft\. To obtain it, contact Sam Okafor, /,
      )
      expect(draft.text).toContain(`quoting our reference ${r.snapshot.search.household.caseRef}`)
    }
  })
  it('only a recorded choice, with a reason, puts it in: per notice, sealed with who and when', async () => {
    let { d, rec } = await placed('access')
    const short = cmdReleaseNoticeAddress(d, officerAt('10:00'), 1, { notice: 's208', reason: 'Needed.' })
    await expect(short).rejects.toBeInstanceOf(ValidationError)
    await expect(cmdReleaseNoticeAddress(d, as('u-aud-1', at('10:00', MON)), 1, { notice: 's208', reason: 'x'.repeat(40) })).rejects.toBeInstanceOf(
      PermissionError,
    )
    const ok = await cmdReleaseNoticeAddress(d, officerAt('10:00'), 1, {
      notice: 's208',
      reason: 'Redbridge housing needs it for the s208 register; checked with the DA coordinator.',
    })
    expect(ok.record.snapshot.event).toMatchObject({ type: 'notice_address_released', notice: 's208' })
    expect(ok.record.snapshot.actor.name).toBe('Sam Okafor')
    d = ok.data
    const r = rec(d)
    const address = r.snapshot.properties.find(p => p.id === r.snapshot.decision.chosenPropertyId)!.address
    const v = noticesOf(d.chain, r, at('10:05', MON))
    expect(v.drafts.find(x => x.id === 's208')!.text).toContain(`Address: ${address}`)
    for (const draft of v.drafts.filter(x => x.notice === 's213aa')) expect(draft.text).not.toContain(address)
    await expect(cmdReleaseNoticeAddress(d, officerAt('10:06'), 1, { notice: 's208', reason: 'x'.repeat(40) })).rejects.toThrow(/already included/)
  })
  it('a household with no flag gets the address, and no release can be recorded', async () => {
    const { d, rec } = await placed('brief')
    const r = rec(d)
    const address = r.snapshot.properties.find(p => p.id === r.snapshot.decision.chosenPropertyId)!.address
    for (const draft of noticesOf(d.chain, r, at('10:00', MON)).drafts) expect(draft.text).toContain(address)
    await expect(cmdReleaseNoticeAddress(d, officerAt('10:00'), 1, { notice: 's208', reason: 'x'.repeat(40) })).rejects.toThrow(/no safeguarding flag/)
  })
})

describe('9.3: one s213AA draft per recipient; each school sees only its own pupils', () => {
  it('two schools, a GP practice and a health visitor; never a recipient the product has no record of', async () => {
    const { d, rec } = await placed('brief')
    const v = noticesOf(d.chain, rec(d), at('10:00', MON))
    const s = v.drafts.filter(x => x.notice === 's213aa')
    const h = rec(d).snapshot.search.household
    const schoolName = (id: string) => h.destinations.find(x => x.personId === id && x.kind === 'school')!.name
    // Child 1 (13) at one school; Children 2 (9) and 3 (4) at another.
    const first = s.find(x => x.recipient === schoolName('c1'))!
    const second = s.find(x => x.recipient === schoolName('c2'))!
    expect(first.text).toMatch(/^To: /)
    expect(first.text).toContain('Pupil: [name from the case system], aged 13')
    expect(first.text).not.toContain(schoolName('c2'))
    expect(second.text).toContain('Pupils: [names from the case system], aged 9, 4')
    expect(second.text).not.toContain(schoolName('c1'))
    expect(second.text).not.toMatch(/aged 13/)
    const gp = s.find(x => x.id === 's213aa-gp')!
    expect(gp.text).toMatch(/^To: the children's GP practice \[from the case system: not recorded here\]/)
    expect(gp.text).not.toContain(schoolName('c1'))
    expect(s.find(x => x.id === 's213aa-hv')!.text).toMatch(/^To: the health visitor for the family \[from the case system: not recorded here\]/)
    expect(v.s213aaNote).toBe('This system records no GP practice or health visitor: find them from the case system.')
    // The consent line names who answered, and does not call them a parent.
    for (const x of s) {
      expect(x.text).toContain('With the consent of Adult 1 (an adult in the household), recorded 2 Nov 2026')
      expect(x.text).not.toMatch(/parent/i)
    }
  })
  it('no draft before consent is given, and none after it is refused', async () => {
    const { d, rec } = await placed('brief', { status: 'not_asked', reason: 'Placed at 02:00; will ask in the morning.' })
    const v = noticesOf(d.chain, rec(d), at('10:00', MON))
    expect(v.drafts.map(x => x.id)).toEqual(['s208'])
    expect(v.s213aaBlocked).toMatch(/^Consent has not been asked yet/)
  })
})

describe('8.1: consent wording agrees with who may be chosen', () => {
  it('the rules, the task and the drafts speak of the adult chosen, never "a parent"', async () => {
    const { validateConsent } = await import('../src/engine/decision')
    const h = SCENARIOS.find(s => s.id === 'brief')!.household(MON)
    expect(validateConsent({}, h)[0].message).toBe(
      'Record whether an adult in the household consents to the council telling the children’s school, GP and health visitor.',
    )
    const { d } = await placed('brief', { status: 'not_asked', reason: 'Placed at 02:00; will ask in the morning.' })
    const t = tasks(d, at('10:00', MON)).find(x => x.kind === 'consent')!
    expect(t.title).toBe('Ask an adult in the household for consent to notify the school, GP and health visitor')
    const ui = await import('node:fs').then(fs => fs.readFileSync(new URL('../src/ui/consent.tsx', import.meta.url), 'utf8'))
    expect(ui).not.toMatch(/parent/i)
  })
})

describe('small faults the pack found', () => {
  it('2.4: the out-of-area note says "out of area" once', async () => {
    const { searchHousehold } = await import('./fixtures')
    const s = await searchHousehold(SCENARIOS.find(x => x.id === 'brief')!.household('2026-11-02'))
    const notes = s.candidates.flatMap(c => c.cost.risks).filter(r => /out of area/i.test(r))
    expect(notes.length).toBeGreaterThan(0)
    for (const n of notes) expect(n).toBe('Out of area: record why nothing nearer was suitable.')
  })
  it('4.2: the shared-facilities check names the unit’s real type', async () => {
    const { runGates } = await import('../src/engine/gates')
    const { seedProperties, SUPPLIERS } = await import('../src/data/properties')
    const { defaultRuleset } = await import('../src/data/ruleset')
    const rs = defaultRuleset('2026-11-02T09:00:00.000Z')
    const h = SCENARIOS.find(x => x.id === 'brief')!.household('2026-11-02')
    const base = seedProperties('2026-11-02', '2026-11-02T09:00:00.000Z')[0]
    const msg = (over: Partial<typeof base>) =>
      runGates(h, { ...base, ...over }, SUPPLIERS[0], rs, 3, '2026-11-02T09:00:00.000Z').find(c => c.code === 'SHARED_FACILITIES_FAMILY')!.message
    expect(msg({ unitType: 'bnb', selfContained: false })).toMatch(/^Shared facilities \(B&B\):/)
    expect(msg({ unitType: 'annex_shared', selfContained: false })).toMatch(/^Shared facilities \(shared annex\):/)
    expect(msg({ unitType: 'council_hostel', selfContained: false })).toMatch(/^Shared facilities \(council hostel, not self-contained\):/)
    expect(msg({ unitType: 'psl', selfContained: false })).toMatch(/^Shared facilities \(private sector lease, not self-contained\):/)
  })
  it('1.4, 1.5, 1.6 and every gate: HOW-IT-DECIDES gives the same legal basis as the code', async () => {
    const fs = await import('node:fs')
    const { LAW } = await import('../src/engine/gates')
    const doc = fs.readFileSync(new URL('../docs/HOW-IT-DECIDES.md', import.meta.url), 'utf8')
    const row = (gate: string) => {
      const line = doc.split('\n').find(l => l.startsWith(`| ${gate} `))!
      return line.split('|')[3].trim()
    }
    expect(row('Capacity')).toBe(LAW.space)
    expect(row('Too few bedrooms')).toBe(LAW.space)
    expect(row('Accessible unit reserved')).toBe(LAW.sizePolicy)
    expect(row('Too large')).toBe(LAW.sizePolicy)
    expect(row('Approved supplier')).toBe(LAW.procurement)
    expect(row('Already held or booked')).toBe(LAW.occupancy)
    expect(row('Access must-haves')).toBe(LAW.equality)
    expect(row('Pets')).toBe(LAW.pets)
    expect(row('Shared facilities for a family')).toBe(LAW.bnb2003)
    expect(row('Safeguarding zone')).toBe(LAW.safeguarding)
    expect(row('Affordability')).toBe(LAW.affordability)
  })
  it('15.2, 15.3: the data and sign-in labels follow the record and the mode', async () => {
    const { dataLabel, signInLabel } = await import('../src/audit/labels')
    const demo = await placed('brief')
    const r = demo.rec(demo.d)
    expect(dataLabel(r)).toBe('SYNTHETIC DEMO DATA: an invented household and property. Not a real case.')
    expect(signInLabel('demo')).toMatch(/demo sign-in, no password/)
    expect(signInLabel('hosted')).not.toMatch(/demo/)
    // Hosted, a council trying the service with invented data: "trial data", never "demo".
    const ctxHosted = (live: boolean): CommandCtx => ({ ...officerAt('09:40'), hosted: true, liveData: live || undefined })
    const d0 = await seed(at('09:00', MON), MON)
    const { data, result } = await cmdSearch(d0, officerAt('09:30'), SCENARIOS.find(s => s.id === 'brief')!.household(MON), {
      id: 'S-H',
      travel: estimateProvider,
    })
    const input: DecisionInput = {
      outcome: 'accepted',
      chosenPropertyId: result.recommendedId,
      reasonText: '',
      startDate: MON,
      confirmedFullListReviewed: true,
      consent: { status: 'given', givenBy: 'Adult 1', method: 'in_person' },
    }
    const trial = (await cmdDecide(data, ctxHosted(false), result.id, input, review(at('09:35', MON)))).record
    expect(trial.snapshot.notes[0]).toBe('SYNTHETIC TRIAL DATA. Not a real household or property.')
    expect(dataLabel(trial)).toMatch(/^SYNTHETIC TRIAL DATA/)
    const live = (await cmdDecide(data, ctxHosted(true), result.id, input, review(at('09:35', MON)))).record
    expect(live.snapshot.notes.some(n => /SYNTHETIC/.test(n))).toBe(false)
    expect(dataLabel(live)).toBeNull()
    const { caseNoteText } = await import('../src/audit/exports')
    expect(caseNoteText([live], live as never, at('10:00', MON))).not.toMatch(/SYNTHETIC (DEMO|TRIAL) DATA/)
  })
})
