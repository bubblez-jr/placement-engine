import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SearchResult } from '../../src/engine/types'
import { catchUp, cursorOf, type Cursor, type Held, type SyncPage } from '../../src/hosted/sync'
import { asCaller } from '../../server/db'
import { councilRow, loadCouncil } from '../../server/state'
import { decideInput, household, review } from './flows'
import { harness, type Harness } from './harness'
import { seedHistory } from './history'

// Measurements, not a regression test: how long a sign-in load and one
// command take for a council with 60 and with 300 decisions on the local
// database, and what the server holds in memory per command (it still loads
// the whole chain for every command). Run with:
//   MEASURE_SYNC=1 NODE_OPTIONS=--expose-gc npm run test:db -- tests/db/measure.test.ts
// Sizes can be changed with MEASURE_SYNC_SIZES=60,300. Numbers are printed.

const SIZES = (process.env.MEASURE_SYNC_SIZES ?? '60,300').split(',').map(Number)
let h: Harness
beforeAll(async () => {
  h = await harness()
})
afterAll(() => h?.close())

const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`

describe.runIf(process.env.MEASURE_SYNC === '1')('load and command times by size of history', () => {
  for (const size of SIZES)
    it(`${size} decisions`, { timeout: 3_600_000 }, async () => {
      const C = await h.council(`M${size}`)
      const t0 = Date.now()
      await seedHistory(h, C.by.ta_officer, size)
      const seeded = Date.now() - t0
      const m = C.by.auditor
      const sizes: number[] = []
      const page = async (c: Cursor): Promise<SyncPage> => {
        const r = await h.call('state', m.token, {}, { method: 'GET', raw: true, have: c })
        expect(r.status).toBe(200)
        sizes.push(Buffer.byteLength(r.text))
        return r.body.sync!
      }
      const l0 = Date.now()
      const held: Held = await catchUp(null, page)
      const load = Date.now() - l0
      const o = C.by.ta_officer
      let mine: Held = await catchUp(null, async c => (await h.call('state', o.token, {}, { method: 'GET', raw: true, have: c })).body.sync!)
      const timed = async (op: string, input: Record<string, unknown>) => {
        const s0 = Date.now()
        const r = await h.call(op, o.token, input, { raw: true, have: cursorOf(mine) })
        const ms = Date.now() - s0
        expect(r.status, r.text.slice(0, 300)).toBe(200)
        mine = await catchUp(mine, async c => (await h.call('state', o.token, {}, { method: 'GET', raw: true, have: c })).body.sync!, { first: r.body.sync })
        return { ms, bytes: Buffer.byteLength(r.text), result: r.body.result }
      }
      const search = await timed('search', { household: household() })
      const s = mine.data.searches.find(x => x.id === (search.result as { searchId: string }).searchId) as SearchResult
      const decide = await timed('decide', { searchId: s.id, input: decideInput(s, s.recommendedId), review: review() })
      const confirm = await timed('confirm-availability', { propertyId: 'P03' })
      const r0 = Date.now()
      const refresh = await h.call('state', m.token, {}, { method: 'GET', raw: true, have: cursorOf(held) })
      const refreshMs = Date.now() - r0
      // What a command holds in memory: the whole state, loaded as the commands load it.
      // With NODE_OPTIONS=--expose-gc the heap is collected first, so the growth is the loaded state's.
      const gc = (globalThis as { gc?: () => void }).gc
      gc?.()
      const heap0 = process.memoryUsage().heapUsed
      const l1 = Date.now()
      const json = await asCaller(h.deps.db, { claims: { sub: o.userId, role: 'authenticated', aal: 'aal2' }, write: false }, async tx => {
        const c = (await councilRow(tx, C.id))!
        const d = await loadCouncil(tx, c)
        const ms = Date.now() - l1
        const heap = process.memoryUsage().heapUsed - heap0
        return { bytes: Buffer.byteLength(JSON.stringify(d)), heap, ms, collected: !!gc }
      })
      console.log(
        JSON.stringify({
          decisions: size,
          chainRecords: held.data.chain.length,
          seededMs: seeded,
          signInLoad: { ms: load, pages: sizes.length, largestPage: Math.max(...sizes), total: mb(sizes.reduce((a, b) => a + b, 0)) },
          refreshAfterThreeCommands: { ms: refreshMs, bytes: Buffer.byteLength(refresh.text) },
          commands: {
            search: { ms: search.ms, bytes: search.bytes },
            decide: { ms: decide.ms, bytes: decide.bytes },
            'confirm-availability': { ms: confirm.ms, bytes: confirm.bytes },
          },
          serverLoadCouncil: { ms: json.ms, stateJson: mb(json.bytes), heapGrowth: mb(json.heap), gcFirst: json.collected },
        }),
      )
    })
})

it('measurements run only when asked (MEASURE_SYNC=1)', () => {
  expect(true).toBe(true)
})
