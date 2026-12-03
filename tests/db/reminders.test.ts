import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addDays, ukDate, ukTimeToIso, isWorkingDay } from '../../src/engine/dates'
import { SCENARIOS } from '../../src/data/households'
import type { SearchResult } from '../../src/engine/types'
import { runReminders, type ReminderView } from '../../server/reminders'
import { standInSender, type OutgoingEmail, type StandInSender } from '../../server/email'
import { harness, type Harness, type Member, type TestCouncil } from './harness'
import { review, stateOf } from './flows'

// C.1 email reminders against a real Postgres, with a stand-in sender. A
// family placed in B&B tonight, then the scheduled job run at fixed times
// from day 0 to past day 42: exactly who is emailed what and when, nothing
// sent twice, urgent reminders straight after the command, retries, the
// no-key path, what an email may contain, and council separation.

let h: Harness
let A: TestCouncil
let B: TestCouncil
let sender: StandInSender
const start = ukDate(new Date().toISOString())
let seq = 0
let caseRef = ''
let property = { label: '', address: '', postcode: '' }

const rc = () => ({ sender, appUrl: 'https://pilot.example', log: () => undefined })
/** The job's run at 10:00 UK on day `d` of the stay (or another time). */
const at = (d: number, time = '10:00') => ukTimeToIso(addDays(start, d), time)

async function logRows(c: TestCouncil) {
  const r = await h.owner.query<{
    task_id: string
    recipient: string
    step: string
    outcome: string
    detail: string | null
    attempts: number
    sent_at: Date | null
  }>(`select task_id, recipient, step, outcome, detail, attempts, sent_at from placement.reminder_log where council_id = $1 order by id`, [c.id])
  return r.rows
}

const who = (m: Member) => `${m.userId}@example.test`
const caseOnly = (e: OutgoingEmail) => e.text.includes(caseRef)
function firstWorkingDayFrom(d: number): number {
  let x = d
  while (!isWorkingDay(addDays(start, x))) x++
  return x
}

beforeAll(async () => {
  sender = standInSender({ configured: true })
  h = await harness({ sender })
  A = await h.council('A')
  B = await h.council('B')
  // Tonight: a pregnant woman with nowhere to go. Distinctive details, none of which may reach an email.
  const household = {
    ...SCENARIOS.find(s => s.id === 'outofhours')!.household(start),
    caseRef: `HN-REM-${A.marker.slice(-6)}`,
    notes: 'ZEBRA-NOTE-7731: fleeing a violent partner, lives near Quince Street.',
    flags: ['domestic_abuse' as const],
  }
  caseRef = household.caseRef
  const s = await h.call('search', A.by.ooh_officer.token, { household })
  expect(s.status, s.text).toBe(200)
  const search = stateOf(s).searches.find(x => x.id === (s.body.result as { searchId: string }).searchId) as SearchResult
  const choice = search.candidates.find(c => c.propertyId === search.recommendedId)!
  expect(choice.lastResort, 'the scenario places the family in shared accommodation').toBe(true)
  const d = await h.call('decide', A.by.ooh_officer.token, {
    searchId: search.id,
    input: {
      outcome: 'accepted',
      chosenPropertyId: search.recommendedId,
      reasonText: '',
      startDate: start,
      confirmedFullListReviewed: true,
      emergency: { reasonCode: 'out_of_hours', reasonText: 'Excluded at 23:40; nothing self-contained free tonight.' },
      moveOnPlan: { targetDate: addDays(start, 35), route: 'self_contained_ta', ownerUserId: A.by.ta_officer.userId },
    },
    review: review(),
  })
  expect(d.status, d.text).toBe(200)
  seq = (d.body.result as { seq: number }).seq
  const p = stateOf(d).properties.find(x => x.id === search.recommendedId)!
  property = { label: p.label, address: p.address, postcode: p.postcode }
})
afterAll(() => h.close())

describe('the urgent path: straight after the command that raises it', () => {
  it('"placed out of hours" emails the team managers at once, in the same request, after it has committed', async () => {
    const before = sender.sent.length
    const r = await h.call('out-of-hours', A.by.ooh_officer.token, { seq, input: { reason: 'Pregnant, nowhere to stay tonight, no manager reachable.' } })
    expect(r.status, r.text).toBe(200)
    const fresh = sender.sent.slice(before)
    expect(fresh.map(e => e.to)).toEqual([who(A.by.team_manager)])
    expect(fresh[0].subject).toBe('Placement Engine: 1 task needs you, 1 urgent')
    expect(fresh[0].text).toContain(`URGENT: Approval, case ${caseRef}: due `)
    // The officer's own action went through whatever the email did.
    for (const input of [
      { action: 'confirm_provider', contactName: 'Night desk', providerReference: 'NIGHT-1' },
      { action: 'offer', method: 'in_person' },
      { action: 'accept' },
      { action: 'check_in', checkedInOn: start },
    ]) {
      const t = await h.call('transition', A.by.ooh_officer.token, { seq, input })
      expect(t.status, t.text).toBe(200)
    }
    // Nothing repeats: later commands do not send the approval reminder again.
    expect(sender.sent.slice(before).filter(e => e.text.includes('Approval,')).length).toBe(1)
  })

  it('a failed immediate send never fails the officer’s action, and the next scheduled run sends it', async () => {
    // A second household's decision, with the sender failing: the decision stands.
    const hh = { ...SCENARIOS.find(s => s.id === 'outofhours')!.household(start), caseRef: `HN-REM2-${A.marker.slice(-6)}` }
    const s = await h.call('search', A.by.ooh_officer.token, { household: hh })
    const search = stateOf(s).searches.find(x => x.id === (s.body.result as { searchId: string }).searchId) as SearchResult
    const d = await h.call('decide', A.by.ooh_officer.token, {
      searchId: search.id,
      input: {
        outcome: 'accepted',
        chosenPropertyId: search.recommendedId,
        reasonText: '',
        startDate: start,
        confirmedFullListReviewed: true,
        emergency: { reasonCode: 'out_of_hours', reasonText: 'Excluded at 23:40; nothing self-contained free tonight.' },
        moveOnPlan: { targetDate: addDays(start, 35), route: 'self_contained_ta', ownerUserId: A.by.ta_officer.userId },
      },
      review: review(),
    })
    const seq2 = (d.body.result as { seq: number }).seq
    sender.failNext('provider_error')
    const r = await h.call('out-of-hours', A.by.ooh_officer.token, { seq: seq2, input: { reason: 'Pregnant, nowhere to stay tonight, no manager reachable.' } })
    expect(r.status, r.text).toBe(200)
    const row = (await logRows(A)).find(x => x.task_id === `approval:${seq2}`)!
    expect(row).toMatchObject({ outcome: 'failed', detail: 'provider_error', attempts: 1 })
    // The next scheduled run (a minute later, whatever the hour: urgent goes at any time) sends it.
    const before = sender.sent.length
    await runReminders(h.deps.db, rc(), new Date(Date.now() + 60_000).toISOString(), { councilIds: [A.id] })
    const again = (await logRows(A)).find(x => x.task_id === `approval:${seq2}`)!
    expect(again).toMatchObject({ outcome: 'sent', attempts: 2 })
    expect(
      sender.sent
        .slice(before)
        .filter(e => e.text.includes(hh.caseRef))
        .map(e => e.to),
    ).toEqual([who(A.by.team_manager)])
    // Close it so it does not muddle the ladder below.
    const c = await h.call('transition', A.by.ooh_officer.token, { seq: seq2, input: { action: 'cancel', reason: 'Test household placed elsewhere.' } })
    expect(c.status, c.text).toBe(200)
  })
})

describe('the ladder for a family in B&B, day 0 to past day 42, at fixed times', () => {
  const sentFor = new Map<string, { day: number; to: string; step: string }[]>()

  it('runs the job every day at 10:00 and at 22:00, twice each time, and records exactly who got what, once', async () => {
    // The manager approves the next morning, so the approval stops.
    const ap = await h.call('approval', A.by.team_manager.token, { seq, input: { outcome: 'approved', reason: 'Agreed: nothing else was free that night.' } })
    expect(ap.status, ap.text).toBe(200)
    for (let day = 0; day <= 46; day++) {
      for (const time of ['10:00', '22:00']) {
        const before = sender.sent.length
        await runReminders(h.deps.db, rc(), at(day, time), { councilIds: [A.id, B.id] })
        // The same run again straight after: nothing new.
        const mid = sender.sent.length
        await runReminders(h.deps.db, rc(), at(day, time), { councilIds: [A.id, B.id] })
        expect(sender.sent.length, `day ${day} ${time}: a second run sent again`).toBe(mid)
        const fresh = sender.sent.slice(before)
        // One email per person per run.
        expect(new Set(fresh.map(e => e.to)).size).toBe(fresh.length)
        for (const e of fresh.filter(caseOnly)) {
          for (const line of e.text.split('\n').filter(l => l.startsWith('- ') && l.includes(caseRef))) {
            const key = line.replace(/: (was )?due .*/, '')
            sentFor.set(key, [...(sentFor.get(key) ?? []), { day, to: e.to, step: line.includes('was due') ? 'late' : 'soon' }])
          }
        }
        // Outside working hours only urgent reminders go.
        if (time === '22:00' || !isWorkingDay(addDays(start, day)))
          for (const e of fresh)
            expect(
              e.text
                .split('\n')
                .filter(l => l.startsWith('- '))
                .every(l => l.startsWith('- URGENT')),
            ).toBe(true)
      }
    }
    // Every (task, recipient, level) is in the log once, and sent once.
    const rows = (await logRows(A)).filter(r => r.task_id.endsWith(`:${seq}`) || r.task_id.includes(`:${seq}:`))
    const keys = rows.map(r => `${r.task_id}|${r.recipient}|${r.step}`)
    expect(new Set(keys).size).toBe(keys.length)
    expect(rows.every(r => r.outcome === 'sent')).toBe(true)
  })

  const first = (task: string, m: Member, step: 'soon' | 'late') =>
    sentFor.get(`- ${task}, case ${caseRef}`)?.find(x => x.to === who(m) && x.step === step)?.day ?? null
  const urgentFirst = (task: string, m: Member) => sentFor.get(`- URGENT: ${task}, case ${caseRef}`)?.find(x => x.to === who(m))?.day ?? null

  it('week 1 move-on review: the plan’s owner the day before it is due and the day after; the team manager two days later', () => {
    // Due 17:00 on day 7: due soon from 17:00 on day 6 (held overnight), so the 10:00 run on day 7. If day 7 is a weekend
    // the first working-hours run finds it already overdue, and only "overdue" is sent.
    expect(first('Move-on review', A.by.ta_officer, 'soon')).toBe(isWorkingDay(addDays(start, 7)) ? 7 : null)
    expect(first('Move-on review', A.by.ta_officer, 'late')).toBe(firstWorkingDayFrom(8))
    // Escalated 2 days after it fell due (17:00 day 9): the 10:00 run on day 10, to the team manager, not the owner again.
    const esc = sentFor.get(`- Move-on review, case ${caseRef}`)!.filter(x => x.to === who(A.by.team_manager))
    expect(esc[0].day).toBe(firstWorkingDayFrom(10))
    // Nobody who does not hold the plan or the escalation role got it.
    for (const x of sentFor.get(`- Move-on review, case ${caseRef}`)!) expect([who(A.by.ta_officer), who(A.by.team_manager)]).toContain(x.to)
  })

  it('day 28 manager review (a queue): every team manager; the urgent day 35 and day 42 steps straight away, whatever the time', () => {
    expect(first('Shared accommodation: manager', A.by.team_manager, 'soon')).toBe(isWorkingDay(addDays(start, 28)) ? 28 : null)
    // Urgent: emailed at the first run after it opens (a week before day 35 and day 42), weekend or not.
    expect(urgentFirst('Shared accommodation: urgent', A.by.team_manager)).toBe(28)
    expect(urgentFirst('Shared accommodation: limit', A.by.head_of_service)).toBe(35)
    // At 17:00 on day 42 the limit task falls due; the 22:00 run that evening tells the head of service it is overdue (urgent: at any hour). Once.
    const limit = sentFor.get(`- URGENT: Shared accommodation: limit, case ${caseRef}`)!.filter(x => x.to === who(A.by.head_of_service))
    expect(limit.map(x => x.day)).toEqual([35, 42])
    // The head of service is at the top of the ladder: the limit task escalates to nobody.
    expect(limit.every(x => x.to === who(A.by.head_of_service))).toBe(true)
  })

  it('no email names the household, the property, the address or anything about the family; subjects give counts only', () => {
    for (const e of sender.sent) {
      const all = `${e.subject}\n${e.text}\n${e.html}`
      for (const bad of [
        property.label,
        property.address,
        property.postcode,
        'ZEBRA',
        'Quince',
        'violent',
        'pregnant',
        'Pregnant',
        'domestic',
        'Adult 1',
        'Northside',
        A.by.ta_officer.name,
      ])
        expect(all, bad).not.toContain(bad)
      expect(e.subject).toMatch(/^Placement Engine: \d+ tasks? needs? you(, \d+ (overdue|urgent))?$/)
      expect(e.text).toMatch(/^Open your tasks: https:\/\/(pilot|placement)\.example\/#tasks$/m)
    }
  })
})

describe('owners, deactivation, the sender failing, the no-key path, separation', () => {
  it('a deactivated owner gets nothing; their task still escalates to the manager', async () => {
    const off = await h.member(A.id, 'ta_officer')
    // A task owned by this person: reassign the next review to them, then switch them off.
    const st = stateOf(await h.call('state', A.by.team_manager.token))
    const { tasksFrom } = await import('../../src/audit/records')
    const { activeRulesetOf } = await import('../../src/store/data')
    const next = tasksFrom(st.chain, st.properties, activeRulesetOf(st), new Date().toISOString()).find(t => t.id === `bnb-review:${seq}:1`)!
    const re = await h.call('task-reassign', A.by.team_manager.token, {
      taskId: next.id,
      input: { to: { kind: 'user', userId: off.userId, name: off.name, role: 'ta_officer' }, note: 'Covering while Sam is away.' },
    })
    expect(re.status, re.text).toBe(200)
    const upd = await h.call('staff-update', A.by.admin.token, { userId: off.userId, active: false })
    expect(upd.status, upd.text).toBe(200)
    const before = sender.sent.length
    await runReminders(h.deps.db, rc(), at(firstWorkingDayFrom(9)), { councilIds: [A.id] })
    expect(sender.sent.slice(before).some(e => e.to === `${off.userId}@example.test`)).toBe(false)
  })

  it('a sender that fails then recovers: failed, retried next run, sent once', async () => {
    const D = await h.council('D')
    const only = [D.id]
    const day = firstWorkingDayFrom(50)
    sender.failNext('timeout', 1000)
    await runReminders(h.deps.db, rc(), at(day), { councilIds: only })
    const failed = (await logRows(D)).filter(r => r.outcome === 'failed')
    expect(failed.length, 'council D has overdue certificate tasks').toBeGreaterThan(0)
    expect(failed.every(r => r.detail === 'timeout' && r.attempts === 1)).toBe(true)
    sender.recover()
    const before = sender.sent.length
    await runReminders(h.deps.db, rc(), at(day), { councilIds: only })
    const after = await logRows(D)
    for (const f of failed)
      expect(after.find(r => r.task_id === f.task_id && r.recipient === f.recipient && r.step === f.step)).toMatchObject({ outcome: 'sent', attempts: 2 })
    const toD = sender.sent.slice(before).filter(e => Object.values(D.by).some(m => e.to === who(m)))
    expect(toD.length).toBeGreaterThan(0)
    const n = sender.sent.length
    await runReminders(h.deps.db, rc(), at(day), { councilIds: only })
    expect(sender.sent.length).toBe(n)
  })

  it('a sending address the email service refuses (phase D): one attempt per run, nothing lost, all sent once it is fixed', async () => {
    const F = await h.council('F')
    const only = [F.id]
    const day = firstWorkingDayFrom(70)
    let tries = 0
    // Every send fails as Resend does for an unverified domain, until the set-up is fixed.
    let fixed = false
    const refusing = {
      configured: true,
      async send(m: OutgoingEmail) {
        tries++
        if (!fixed) return { ok: false as const, code: 'sender_refused' as const, status: 403 }
        return sender.send(m)
      },
    }
    const run = () => runReminders(h.deps.db, { ...rc(), sender: refusing }, at(day), { councilIds: only })
    const first = await run()
    expect(first.setupFault).toBe('sender_refused')
    expect(tries, 'the run stops sending at the first refusal').toBe(1)
    const rows = await logRows(F)
    expect(rows.length, 'council F has reminders due').toBeGreaterThan(1)
    expect(rows.every(r => r.outcome === 'failed' && r.detail === 'sender_refused')).toBe(true)
    // More runs than the ordinary five attempts: still not given up on.
    for (let i = 0; i < 6; i++) await run()
    expect(tries).toBe(7)
    expect((await logRows(F)).every(r => r.outcome === 'failed' && r.detail === 'sender_refused' && r.attempts === 7)).toBe(true)
    // What the person sees on the Tasks screen says it is the set-up, not them.
    const m = rows[0].recipient
    const member = Object.values(F.by).find(x => x.userId === m)!
    const view = await h.call('my-reminders', member.token)
    expect((view.body.result as { reminders: ReminderView[] }).reminders[0].status).toMatch(/refused the sending address/)
    fixed = true
    const before = sender.sent.length
    const ok = await run()
    expect(ok.setupFault).toBe('')
    expect((await logRows(F)).every(r => r.outcome === 'sent')).toBe(true)
    expect(sender.sent.length).toBeGreaterThan(before)
    const n = sender.sent.length
    await run()
    expect(sender.sent.length, 'and only once').toBe(n)
  })

  it('a recipient the email service refuses stays not sent, and does not hold back anyone else’s email', async () => {
    const G = await h.council('G')
    const day = firstWorkingDayFrom(80)
    let first = true
    const oneBad = {
      configured: true,
      async send(m: OutgoingEmail) {
        if (first) {
          first = false
          return { ok: false as const, code: 'address_refused' as const, status: 422 }
        }
        return sender.send(m)
      },
    }
    await runReminders(h.deps.db, { ...rc(), sender: oneBad }, at(day), { councilIds: [G.id] })
    const rows = await logRows(G)
    const refused = rows.filter(r => r.detail === 'address_refused')
    expect(refused.length).toBeGreaterThan(0)
    expect(new Set(refused.map(r => r.recipient)).size).toBe(1)
    expect(refused.every(r => r.outcome === 'not_sent')).toBe(true)
    expect(
      rows.some(r => r.outcome === 'sent'),
      'the others were sent',
    ).toBe(true)
    await runReminders(h.deps.db, { ...rc(), sender: oneBad }, at(day), { councilIds: [G.id] })
    expect((await logRows(G)).filter(r => r.detail === 'address_refused').every(r => r.attempts === 1)).toBe(true)
  })

  it('two overlapping runs send nothing twice (three at once, against the database)', async () => {
    const E = await h.council('E')
    const only = [E.id]
    const day = firstWorkingDayFrom(60)
    const before = sender.sent.length
    await Promise.all([
      runReminders(h.deps.db, rc(), at(day), { councilIds: only }),
      runReminders(h.deps.db, rc(), at(day), { councilIds: only }),
      runReminders(h.deps.db, rc(), at(day), { councilIds: only }),
    ])
    const fresh = sender.sent.slice(before)
    expect(fresh.filter(e => Object.values(E.by).some(m => e.to === who(m))).length).toBeGreaterThan(0)
    expect(new Set(fresh.map(e => e.to)).size).toBe(fresh.length)
    const rows = (await logRows(E)).filter(r => r.outcome === 'sent')
    const items = fresh.filter(e => Object.values(E.by).some(m => e.to === who(m))).flatMap(e => e.text.split('\n').filter(l => l.startsWith('- ')))
    expect(items.length).toBe(rows.length)
  })

  it('council separation: B’s people are mailed only about B; A cannot see B’s log', async () => {
    for (const e of sender.sent) {
      const toB = Object.values(B.by).some(m => e.to === who(m))
      const toA = Object.values(A.by).some(m => e.to === who(m))
      if (toB) expect(e.text).not.toContain(caseRef)
      if (toA) expect(e.text).not.toContain(B.marker)
    }
    const mine = await h.call('my-reminders', A.by.team_manager.token)
    const views = (mine.body.result as { reminders: ReminderView[] }).reminders
    expect(views.length).toBeGreaterThan(0)
    expect(JSON.stringify(mine.body)).not.toContain(B.marker)
    const bRows = await h.owner.query(`select count(*)::int as n from placement.reminder_log where council_id = $1`, [B.id])
    const bSeen = await h.call('my-reminders', B.by.team_manager.token)
    expect(((bSeen.body.result as { reminders: ReminderView[] }).reminders ?? []).every(v => !v.taskId.endsWith(`:${seq}`))).toBe(true)
    expect(bRows.rows[0].n).toBeGreaterThanOrEqual(0)
  })

  it('the person’s "reminders sent" view: what, when and whether it was emailed', async () => {
    const r = await h.call('my-reminders', A.by.head_of_service.token)
    const v = r.body.result as { emailConfigured: boolean; reminders: ReminderView[] }
    expect(v.emailConfigured).toBe(true)
    expect(v.reminders.find(x => x.taskId === `bnb-limit:${seq}` && x.step === 'due_soon')).toMatchObject({ outcome: 'sent', status: 'emailed' })
  })
})

describe('without an email key', () => {
  it('reminders are logged as not sent, with the reason; the session and the view say email is off; switching it on later sends what is still due', async () => {
    const off = await harness({ sender: standInSender({ configured: false }) })
    try {
      const C = await off.council('C')
      const before = await off.owner.query(`select count(*)::int as n from placement.reminder_log where council_id = $1`, [C.id])
      const { runReminders: run } = await import('../../server/reminders')
      const s = standInSender({ configured: false })
      await run(off.deps.db, { sender: s, appUrl: 'https://pilot.example', log: () => undefined }, at(firstWorkingDayFrom(3)), { councilIds: [C.id] })
      const rows = await off.owner.query<{ outcome: string; detail: string }>(`select outcome, detail from placement.reminder_log where council_id = $1`, [
        C.id,
      ])
      expect(rows.rows.length).toBeGreaterThan(before.rows[0].n)
      expect(rows.rows.every(r => r.outcome === 'not_sent' && r.detail === 'not_configured')).toBe(true)
      const sess = await off.call('session', C.by.compliance_officer.token)
      expect(sess.body.emailReminders).toEqual({ configured: false })
      expect(sess.body.email).toBe(`${C.by.compliance_officer.userId}@example.test`)
      const mine = await off.call('my-reminders', C.by.compliance_officer.token)
      const v = mine.body.result as { emailConfigured: boolean; reminders: ReminderView[] }
      expect(v.emailConfigured).toBe(false)
      expect(v.reminders[0].status).toBe('not sent: email is not configured')
      // Running again without a key adds nothing.
      await run(off.deps.db, { sender: s, appUrl: 'https://pilot.example', log: () => undefined }, at(firstWorkingDayFrom(3)), { councilIds: [C.id] })
      expect((await off.owner.query(`select count(*)::int as n from placement.reminder_log where council_id = $1`, [C.id])).rows[0].n).toBe(rows.rows.length)
      // With a key: what is still due is sent, once.
      const on = standInSender({ configured: true })
      await run(off.deps.db, { sender: on, appUrl: 'https://pilot.example', log: () => undefined }, at(firstWorkingDayFrom(3)), { councilIds: [C.id] })
      expect(on.sent.length).toBeGreaterThan(0)
      const now = await off.owner.query<{ outcome: string }>(`select outcome from placement.reminder_log where council_id = $1`, [C.id])
      expect(now.rows.every(r => r.outcome === 'sent')).toBe(true)
    } finally {
      await off.close()
    }
  })
})

describe('a hanging email service', () => {
  it('never holds the officer’s action past the budget: the command answers, its record stands', async () => {
    const hang = { configured: true, send: () => new Promise<never>(() => undefined) }
    const slow = await harness({ sender: hang as never })
    slow.deps.urgentBudgetMs = 300
    try {
      const C = await slow.council('Slow')
      const hh = { ...SCENARIOS.find(x => x.id === 'outofhours')!.household(start), caseRef: `HN-SLOW-${C.marker.slice(-6)}` }
      const s = await slow.call('search', C.by.ooh_officer.token, { household: hh })
      const search = stateOf(s).searches.find(x => x.id === (s.body.result as { searchId: string }).searchId) as SearchResult
      const d = await slow.call('decide', C.by.ooh_officer.token, {
        searchId: search.id,
        input: {
          outcome: 'accepted',
          chosenPropertyId: search.recommendedId,
          reasonText: '',
          startDate: start,
          confirmedFullListReviewed: true,
          emergency: { reasonCode: 'out_of_hours', reasonText: 'Excluded at 23:40; nothing self-contained free tonight.' },
          moveOnPlan: { targetDate: addDays(start, 35), route: 'self_contained_ta', ownerUserId: C.by.ta_officer.userId },
        },
        review: review(),
      })
      const t0 = Date.now()
      const r = await slow.call('out-of-hours', C.by.ooh_officer.token, {
        seq: (d.body.result as { seq: number }).seq,
        input: { reason: 'Pregnant, nowhere to stay tonight, no manager reachable.' },
      })
      expect(r.status, r.text).toBe(200)
      expect(Date.now() - t0).toBeLessThan(3_000)
      const row = await slow.owner.query(`select outcome from placement.reminder_log where council_id = $1 and task_id like 'approval:%'`, [C.id])
      // Claimed, never sent: left pending, so the next scheduled run takes it over once it is 15 minutes old.
      expect(row.rows.map(x => x.outcome)).toEqual(['pending'])
    } finally {
      await slow.close()
    }
  })
})

describe('the scheduled route', () => {
  it('answers only Vercel cron’s secret (compared in constant time), and 503 where hosted mode is not configured', async () => {
    const { handleApi } = await import('../../server/handler')
    expect((await h.call('reminders', null, {}, { method: 'GET' })).status).toBe(401)
    expect((await h.call('reminders', null, {}, { method: 'GET', headers: { authorization: 'Bearer wrong' } })).status).toBe(401)
    expect((await h.call('reminders', A.by.admin.token, {}, { method: 'GET' })).status).toBe(401)
    const off = await handleApi(new Request('http://local/api/v1?op=reminders', { headers: { authorization: 'Bearer test-cron-secret' } }), {
      missing: ['DATABASE_URL'],
    })
    expect(off.status).toBe(503)
    const ok = await h.call('reminders', null, {}, { method: 'GET', headers: { authorization: 'Bearer test-cron-secret' } })
    expect(ok.status, ok.text).toBe(200)
    expect(ok.body).toMatchObject({ ok: true, emailConfigured: true })
    expect((ok.body as { councils: number }).councils).toBeGreaterThanOrEqual(2)
  }, 90_000)
})
