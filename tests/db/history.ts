import { randomUUID } from 'node:crypto'
import type { DecisionInput } from '../../src/engine/decision'
import { addDays, ukDate } from '../../src/engine/dates'
import { cmdDecide, cmdSearch, type CommandCtx } from '../../src/store/commands'
import { estimateProvider } from '../../src/travel/estimate'
import { asCaller } from '../../server/db'
import { councilRow, loadCouncil, memberRow, persistChange, staffUser } from '../../server/state'
import { decideInput, household, review } from './flows'
import type { Harness, Member } from './harness'

// A council with a long history, built quickly: the real commands (cmdSearch,
// cmdDecide, as the member, with every permission and rule checked) run in
// memory, and each batch is written back through persistChange under the
// council lock, exactly as the API writes a command's result. So every record
// is a real decision of realistic size (each freezes every option the officer
// saw, about 200 KB on the synthetic inventory) and the chain verifies.
//
// Why not through the API: each API command loads the council's whole chain,
// so 300 decisions that way would load it 600 times (about 18 GB of JSON in
// total); in batches of ten it is loaded 30 times.

export async function seedHistory(h: Harness, m: Member, decisions: number, opts: { batch?: number; onBatch?: (done: number) => void } = {}): Promise<void> {
  const batch = opts.batch ?? 10
  const claims = { sub: m.userId, role: 'authenticated', aal: 'aal2' }
  let done = 0
  while (done < decisions) {
    const n = Math.min(batch, decisions - done)
    await asCaller(h.deps.db, { claims, write: true }, async tx => {
      await tx.query('select placement.lock_council()')
      const me = (await memberRow(tx, m.userId))!
      const council = (await councilRow(tx, me.councilId))!
      const before = await loadCouncil(tx, council)
      let data = before
      for (let i = 0; i < n; i++) {
        const now = new Date().toISOString()
        const ctx: CommandCtx = { user: staffUser(me), now, today: ukDate(now), hosted: true }
        // Needed from four months ahead, a few days apart: realistic records that leave today's rooms free for the tests' own cases.
        const hh = household({ needFrom: addDays(ctx.today, 120 + 3 * (done + i)) })
        const s = await cmdSearch(data, ctx, hh, { id: `S-SEED-${randomUUID().slice(0, 13)}`, travel: estimateProvider })
        const input = s.result.recommendedId
          ? decideInput(s.result, s.result.recommendedId)
          : { ...decideInput(s.result, null), reasonText: 'Nothing suitable is free today; the household is staying with family for one night.' }
        const d = await cmdDecide(s.data, ctx, s.result.id, input as unknown as DecisionInput, review())
        data = d.data
      }
      await persistChange(tx, council.id, me.userId, before, data)
    })
    done += n
    opts.onBatch?.(done)
  }
}
