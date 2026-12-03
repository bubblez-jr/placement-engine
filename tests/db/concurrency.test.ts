import { appendFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { propertiesToCsv } from '../../src/data/csv'
import { cmdDecide } from '../../src/store/commands'
import { ukDate } from '../../src/engine/dates'
import { asCaller } from '../../server/db'
import { councilRow, loadCouncil, persistChange } from '../../server/state'
import type { Harness, TestCouncil } from './harness'
import { harness } from './harness'
import { addDays, decide, decided, eligible, household, moveIn, review, search, stateOf, today } from './flows'

// B.4: no simultaneous double booking. Each race fires two requests at the
// same instant against the real Postgres, many times over, on a fresh council
// each time. Exactly one wins every time; the other gets the plain message.
// The numbers are printed, and appended to $CONCURRENCY_REPORT when set.

const TRIALS = {
  decisions: Number(process.env.RACE_TRIALS ?? 100),
  transfers: Number(process.env.RACE_TRIALS_TRANSFER ?? 30),
  extension: Number(process.env.RACE_TRIALS_EXTENSION ?? 50),
  import: Number(process.env.RACE_TRIALS_IMPORT ?? 30),
}

let h: Harness
beforeAll(async () => {
  h = await harness({ poolSize: 16 })
})
afterAll(() => h.close())

const report = (line: string) => {
  console.log(line)
  if (process.env.CONCURRENCY_REPORT) appendFileSync(process.env.CONCURRENCY_REPORT, `${line}\n`)
}

/** Fire both at once and note whether they really overlapped in time. */
async function race<A, B>(a: () => Promise<A>, b: () => Promise<B>) {
  const t: number[] = []
  const timed = async <T>(f: () => Promise<T>, i: number) => {
    t[i * 2] = performance.now()
    const r = await f()
    t[i * 2 + 1] = performance.now()
    return r
  }
  const [ra, rb] = await Promise.all([timed(a, 0), timed(b, 1)])
  const overlapped = t[0] < t[3] && t[2] < t[1]
  return { ra, rb, overlapped }
}

const council = (label: string) => h.council(label, { roles: ['ta_officer', 'compliance_officer'] })
const singleUnit = (c: TestCouncil, id: string) =>
  h.owner.query(`update placement.properties set body = (body::jsonb - 'units')::json where council_id = $1 and id = $2`, [c.id, id])

describe('B.4 no simultaneous double booking (real Postgres)', () => {
  it(`two officers deciding on the last free unit at the same instant: exactly one wins, ${TRIALS.decisions} times`, async () => {
    let wins = 0
    let plainRefusals = 0
    let overlaps = 0
    for (let i = 0; i < TRIALS.decisions; i++) {
      const c = await council(`race${i}`)
      const a = await search(h, c.by.ta_officer, household())
      const b = await search(h, c.by.officer2, household())
      const target = a.search.recommendedId!
      expect(eligible(b.search).some(x => x.propertyId === target)).toBe(true)
      await singleUnit(c, target)
      const { ra, rb, overlapped } = await race(
        () => decide(h, c.by.ta_officer, a.search, target),
        () => decide(h, c.by.officer2, b.search, target),
      )
      if (overlapped) overlaps++
      const ok = [ra, rb].filter(r => r.status === 200)
      const lost = [ra, rb].filter(r => r.status !== 200)
      expect(ok, `trial ${i}: ${ra.text} / ${rb.text}`).toHaveLength(1)
      expect(lost[0].status).toBe(409)
      expect(lost[0].body.code).toBe('taken')
      expect(lost[0].body.message).toMatch(/was taken after this search ran/)
      expect(lost[0].body.message).toMatch(/Run the search again to see what is free now/)
      wins++
      plainRefusals++
      // The database holds exactly one decision on that property.
      const held = await h.owner.query(
        `select count(*)::int as n from placement.chain_records where council_id = $1 and payload::json #>> '{decision,chosenPropertyId}' = $2`,
        [c.id, target],
      )
      expect(held.rows[0].n).toBe(1)
    }
    report(
      `B.4 decisions: ${TRIALS.decisions} trials, ${wins} with exactly one winner, ${plainRefusals} losers told "taken since your search", requests overlapped in time in ${overlaps}`,
    )
    expect(wins).toBe(TRIALS.decisions)
  })

  it(`two transfers competing for the last room: exactly one wins, ${TRIALS.transfers} times`, async () => {
    let wins = 0
    let overlaps = 0
    for (let i = 0; i < TRIALS.transfers; i++) {
      const c = await council(`move${i}`)
      const start = today()
      // Two single adults placed and moved in.
      const placed: { m: TestCouncil['by']['ta_officer']; seq: number; caseRef: string }[] = []
      for (const m of [c.by.ta_officer, c.by.officer2]) {
        const s = await search(h, m, household({ needFrom: start }))
        const d = await decided(h, m, s.search, s.search.recommendedId, start)
        await moveIn(h, m, d.seq, start)
        placed.push({ m, seq: d.seq, caseRef: s.search.household.caseRef })
      }
      // Each looks for a move; both choose the same property, one unit.
      const moves: Awaited<ReturnType<typeof search>>[] = []
      for (const p of placed) moves.push(await search(h, p.m, household({ caseRef: p.caseRef, needFrom: addDays(start, 2) }), { transferFrom: p.seq }))
      const both = eligible(moves[0].search).filter(x => eligible(moves[1].search).some(y => y.propertyId === x.propertyId))
      const target = both[0].propertyId
      await singleUnit(c, target)
      const { ra, rb, overlapped } = await race(
        () => decide(h, placed[0].m, moves[0].search, target),
        () => decide(h, placed[1].m, moves[1].search, target),
      )
      if (overlapped) overlaps++
      const ok = [ra, rb].filter(r => r.status === 200)
      const lost = [ra, rb].find(r => r.status !== 200)!
      expect(ok, `trial ${i}: ${ra.text} / ${rb.text}`).toHaveLength(1)
      expect(lost.status).toBe(409)
      expect(lost.body.code).toBe('taken')
      wins++
    }
    report(`B.4 transfers: ${TRIALS.transfers} trials, ${wins} with exactly one winner, overlapped in ${overlaps}`)
    expect(wins).toBe(TRIALS.transfers)
  })

  it(`a decision racing an extension of the stay before it: exactly one wins, ${TRIALS.extension} times`, async () => {
    let decisionWon = 0
    let extensionWon = 0
    let overlaps = 0
    for (let i = 0; i < TRIALS.extension; i++) {
      const c = await council(`ext${i}`)
      const start = today()
      const first = await search(h, c.by.ta_officer, household({ needFrom: start, expectedNights: 14 }))
      const target = first.search.recommendedId!
      await singleUnit(c, target)
      const held = await decided(h, c.by.ta_officer, first.search, target, start)
      const end = addDays(start, 14)
      // The next household needs the same property from the day the first stay ends.
      const next = await search(h, c.by.officer2, household({ needFrom: end, expectedNights: 14 }))
      expect(
        eligible(next.search).some(x => x.propertyId === target),
        `trial ${i}: free from ${end}`,
      ).toBe(true)
      const extend = () =>
        h.call('extend', c.by.ta_officer.token, {
          seq: held.seq,
          input: { newEnd: addDays(end, 7), reason: 'The household needs another week while the leased flat is prepared.' },
        })
      const decideNext = () => decide(h, c.by.officer2, next.search, target, end)
      // Alternate which request is sent first, so both orders are exercised.
      const fired = i % 2 === 0 ? await race(extend, decideNext) : await race(decideNext, extend)
      const [ra, rb] = i % 2 === 0 ? [fired.ra, fired.rb] : [fired.rb, fired.ra]
      const overlapped = fired.overlapped
      if (overlapped) overlaps++
      const ok = [ra, rb].filter(r => r.status === 200)
      expect(ok, `trial ${i}: ${ra.text} / ${rb.text}`).toHaveLength(1)
      if (ra.status === 200) {
        extensionWon++
        expect(rb.status).toBe(409)
        expect(rb.body.code).toBe('taken')
      } else {
        decisionWon++
        expect(ra.status).toBe(422)
        expect(ra.body.message).toMatch(/is not free for all of those nights/)
      }
    }
    report(
      `B.4 decision vs extension: ${TRIALS.extension} trials, exactly one winner every time (extension first ${extensionWon}, decision first ${decisionWon}), overlapped in ${overlaps}`,
    )
    expect(decisionWon + extensionWon).toBe(TRIALS.extension)
  })

  it(`an import removing a property racing a decision on it: exactly one wins, ${TRIALS.import} times`, async () => {
    let decisionWon = 0
    let importWon = 0
    for (let i = 0; i < TRIALS.import; i++) {
      const c = await council(`imp${i}`)
      const s = await search(h, c.by.ta_officer, household())
      const target = s.search.recommendedId!
      const st = stateOf(await h.call('state', c.by.ta_officer.token))
      const csv = propertiesToCsv(st.properties.filter(p => p.id !== target))
      // The officer previews the import (nothing placed there yet: it would be applied as shown), then confirms while the decision lands.
      const preview = await h.call('import-preview', c.by.compliance_officer.token, { text: csv, mode: 'replace' })
      expect((preview.body.result as { refused: string[] }).refused).toEqual([])
      const previewSha256 = (preview.body.result as { previewSha256: string }).previewSha256
      const { ra, rb } = await race(
        () => decide(h, c.by.ta_officer, s.search, target),
        () => h.call('import-properties', c.by.compliance_officer.token, { text: csv, mode: 'replace', previewSha256 }),
      )
      const ok = [ra, rb].filter(r => r.status === 200)
      expect(ok, `trial ${i}: ${ra.text.slice(0, 300)} / ${rb.text.slice(0, 300)}`).toHaveLength(1)
      if (ra.status === 200) {
        decisionWon++
        // The facts changed after the preview (the import would now take the room from a household): nothing applied, and it says so.
        expect(rb.status).toBe(409)
        expect(rb.body.code).toBe('stale')
        expect(rb.body.message).toMatch(/data changed after your preview/)
      } else {
        importWon++
        expect(ra.status).toBe(400)
        expect(ra.body.message).toMatch(/no longer in the inventory/)
      }
    }
    report(`B.4 import vs decision: ${TRIALS.import} trials, exactly one winner every time (decision first ${decisionWon}, import first ${importWon})`)
  })

  it('a transfer move-in writes both records or neither', async () => {
    const c = await council('atomic')
    const start = today()
    const s = await search(h, c.by.ta_officer, household({ needFrom: start }))
    const d = await decided(h, c.by.ta_officer, s.search, s.search.recommendedId, start)
    await moveIn(h, c.by.ta_officer, d.seq, start)
    const move = await search(h, c.by.ta_officer, household({ caseRef: s.search.household.caseRef, needFrom: start }), { transferFrom: d.seq })
    const md = await decided(h, c.by.ta_officer, move.search, move.search.recommendedId, start)
    for (const input of [
      { action: 'confirm_provider', contactName: 'Front desk', providerReference: 'REF-ATOMIC-1' },
      { action: 'offer', method: 'phone' },
      { action: 'accept' },
    ]) {
      const r = await h.call('transition', c.by.ta_officer.token, { seq: md.seq, input })
      expect(r.status, r.text).toBe(200)
    }
    const head = async () => (await h.owner.query(`select seq from placement.chain_heads where council_id = $1`, [c.id])).rows[0].seq as number
    const before = await head()
    // Make the second of the two records fail at the database (a test-only trigger), and check the first is not kept either.
    await h.superuser.query(`create or replace function placement.test_fail_transfer() returns trigger language plpgsql as $$
      begin if new.payload like '%"transferredTo"%' then raise exception 'test: refuse the closing record'; end if; return new; end $$`)
    await h.superuser.query(
      `create trigger test_fail_transfer before insert on placement.chain_records for each row execute function placement.test_fail_transfer()`,
    )
    try {
      const r = await h.call('transition', c.by.ta_officer.token, { seq: md.seq, input: { action: 'check_in', checkedInOn: start } })
      expect(r.status, r.text).toBe(500)
      expect(await head()).toBe(before)
    } finally {
      await h.superuser.query(`drop trigger test_fail_transfer on placement.chain_records`)
      await h.superuser.query(`drop function placement.test_fail_transfer()`)
    }
    const r = await h.call('transition', c.by.ta_officer.token, { seq: md.seq, input: { action: 'check_in', checkedInOn: start } })
    expect(r.status, r.text).toBe(200)
    expect((r.body.result as { closedSeq: number }).closedSeq).toBe(before + 2)
    expect(await head()).toBe(before + 2)
  })

  it('without the lock, the database still refuses the second of two commands built on the same state', async () => {
    // A control: two transactions that both load before either writes, as unserialised code would.
    // The engine alone would book the unit twice; the chain's head check refuses the second write.
    const c = await council('nolock')
    const a = await search(h, c.by.ta_officer, household())
    const b = await search(h, c.by.officer2, household())
    const target = a.search.recommendedId!
    await singleUnit(c, target)
    const claims = (m: typeof c.by.ta_officer) => ({ sub: m.userId, role: 'authenticated', aal: 'aal2' })
    let release!: () => void
    const bothLoaded = new Promise<void>(r => (release = r))
    let loaded = 0
    const run = (m: typeof c.by.ta_officer, s: typeof a.search) =>
      asCaller(h.deps.db, { claims: claims(m), write: true }, async tx => {
        const council = (await councilRow(tx, c.id))!
        const data = await loadCouncil(tx, council, { searchIds: [s.id] })
        if (++loaded === 2) release()
        await bothLoaded
        const now = new Date().toISOString()
        const user = data.staff!.find(u => u.id === m.userId)!
        const r = await cmdDecide(data, { user, now, today: ukDate(now) }, s.id, decideInputFor(s, target) as Parameters<typeof cmdDecide>[3], review())
        await persistChange(tx, c.id, m.userId, data, r.data)
        return 'written'
      })
    const results = await Promise.allSettled([run(c.by.ta_officer, a.search), run(c.by.officer2, b.search)])
    const written = results.filter(r => r.status === 'fulfilled')
    const refused = results.filter(r => r.status === 'rejected') as PromiseRejectedResult[]
    expect(written).toHaveLength(1)
    expect(refused).toHaveLength(1)
    expect(String(refused[0].reason.message)).toMatch(/chain_conflict/)
    report('B.4 control without the council lock: both commands passed the engine check; the database refused the second write (chain_conflict)')
  })
})

function decideInputFor(s: { recommendedId: string | null; household: { needFrom: string } }, target: string) {
  return {
    outcome: target === s.recommendedId ? 'accepted' : 'override',
    chosenPropertyId: target,
    reasonText: '',
    startDate: s.household.needFrom,
    confirmedFullListReviewed: true,
  }
}
