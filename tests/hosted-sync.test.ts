import { describe, expect, it, vi } from 'vitest'
import { appendRecord, verifyChain, type ChainRecord } from '../src/audit/chain'
import type { ChainPayload } from '../src/audit/snapshot'
import type { SearchResult } from '../src/engine/types'
import type { ApiClient } from '../src/hosted/api'
import { statePages } from '../src/hosted/store'
import { catchUp, cursorOf, EMPTY_CURSOR, mergePage, RECENT_SEARCHES, SyncError, type Base, type Cursor, type SyncPage } from '../src/hosted/sync'

// The browser's side of the paged state (src/hosted/sync.ts): merging pages,
// refusing ones that do not link, starting again from nothing, and waiting
// out the request limits. The server's side is tested against Postgres in
// tests/db/sync.test.ts.

const base: Base = {
  seededAt: '2026-12-01T00:00:00.000Z',
  rulesets: [],
  activeVersion: '1.0',
  properties: [],
  propertiesVersion: 'inventory',
  suppliers: [],
  staff: [],
}

async function chainOf(n: number): Promise<ChainRecord[]> {
  const chain: ChainRecord[] = []
  for (let i = 0; i < n; i++) chain.push(await appendRecord(chain, { schema: 'placement-event/1', n: i } as unknown as ChainPayload))
  return chain
}

const search = (ord: number) => ({ ord, search: { id: `S-${ord}` } as SearchResult })

/** A stand-in server over a fixed chain and searches, paging `per` items at a time, as server/sync.ts does. */
function server(chain: ChainRecord[], searches = [] as ReturnType<typeof search>[], per = 3) {
  const asked: Cursor[] = []
  const fetch = async (c: Cursor): Promise<SyncPage> => {
    asked.push(c)
    const known = c.seq === 0 ? c.hash === EMPTY_CURSOR.hash : chain[c.seq - 1]?.rowHash === c.hash
    const reset = !known
    const from = reset ? 0 : c.seq
    const records = chain.slice(from, from + per)
    const chainDone = from + records.length >= chain.length
    const after = reset ? 0 : c.searches
    const room = per - records.length
    const s = chainDone ? searches.filter(x => x.ord > after).slice(0, room) : []
    const left = searches.filter(x => x.ord > (s.at(-1)?.ord ?? after))
    return {
      revision: 7,
      council: { id: 'c', name: 'Council', synthetic: true },
      reset,
      base: reset || c.base !== 'h' ? base : null,
      baseHash: 'h',
      head: { seq: chain.length, hash: chain.at(-1)?.rowHash ?? EMPTY_CURSOR.hash },
      chain: records,
      searches: s,
      more: !chainDone || left.length > 0,
    }
  }
  return { fetch, asked }
}

describe('merging pages of the council’s state', () => {
  it('pages merge into the whole chain, which verifies; searches newest first, capped like the server’s', async () => {
    const chain = await chainOf(10)
    const searches = Array.from({ length: 45 }, (_, i) => search(i + 1))
    const srv = server(chain, searches)
    const progress: number[] = []
    const held = await catchUp(null, srv.fetch, { onProgress: p => progress.push(p.records) })
    expect(held.complete).toBe(true)
    expect(held.data.chain).toEqual(chain)
    expect((await verifyChain(held.data.chain)).ok).toBe(true)
    expect(held.data.searches.map(s => s.id)).toEqual(
      searches
        .slice(-RECENT_SEARCHES)
        .reverse()
        .map(s => s.search.id),
    )
    expect(held.searchOrd).toBe(45)
    expect(progress[0]).toBe(3)
    expect(progress.at(-1)).toBe(10)
    expect(srv.asked[0]).toEqual(EMPTY_CURSOR)
  })

  it('a later page that adds to a complete copy keeps what was held', async () => {
    const chain = await chainOf(5)
    const first = await catchUp(null, server(chain.slice(0, 3)).fetch)
    const more = await catchUp(first, server(chain).fetch)
    expect(more.data.chain).toEqual(chain)
    expect(cursorOf(more)).toEqual({ seq: 5, hash: chain[4].rowHash, searches: 0, base: 'h' })
  })

  it('refuses a gap, records out of order, a record that does not link, and a different record under a held number', async () => {
    const chain = await chainOf(6)
    const held = await catchUp(null, server(chain.slice(0, 3)).fetch)
    const page = (records: ChainRecord[]): SyncPage => ({
      revision: 8,
      council: held.council,
      reset: false,
      base: null,
      baseHash: 'h',
      head: { seq: 6, hash: chain[5].rowHash },
      chain: records,
      searches: [],
      more: false,
    })
    expect(() => mergePage(held, page([chain[4], chain[5]]))).toThrow(SyncError)
    expect(() => mergePage(held, page([chain[4], chain[3]]))).toThrow(SyncError)
    expect(() => mergePage(held, page([{ ...chain[3], prevHash: chain[0].rowHash }]))).toThrow(SyncError)
    expect(() => mergePage(held, page([{ ...chain[2], rowHash: 'f'.repeat(64) }, chain[3]]))).toThrow(SyncError)
    // The same records again (a refresh and a command crossing) are skipped, not refused.
    expect(mergePage(held, page([chain[2], chain[3]])).data.chain).toEqual(chain.slice(0, 4))
    // A first page without the small parts cannot start a copy.
    expect(() => mergePage(null, { ...page(chain.slice(0, 1)), reset: true })).toThrow(SyncError)
  })

  it('a page that does not link makes the browser start again from nothing, once; a second failure is reported', async () => {
    const chain = await chainOf(6)
    const srv = server(chain)
    let bad = 1
    const flaky = async (c: Cursor) => {
      const p = await srv.fetch(c)
      if (c.seq > 0 && bad-- > 0) return { ...p, chain: p.chain.slice(1) }
      return p
    }
    const held = await catchUp(null, flaky)
    expect(held.data.chain).toEqual(chain)
    expect(srv.asked.filter(c => c.seq === 0)).toHaveLength(2)
    const always = async (c: Cursor) => {
      const p = await srv.fetch(c)
      return c.seq > 0 ? { ...p, chain: p.chain.slice(1) } : p
    }
    await expect(catchUp(null, always)).rejects.toThrow(SyncError)
  })

  it('the server’s reset throws the held copy away', async () => {
    const chain = await chainOf(4)
    const held = await catchUp(null, server(chain).fetch)
    const other = await chainOf(2)
    const fresh = await catchUp(held, server(other).fetch)
    expect(fresh.data.chain).toEqual(other)
  })

  it('a long catch-up waits out "too many requests" and carries on; it never goes round the limit', async () => {
    vi.useFakeTimers()
    try {
      const chain = await chainOf(2)
      const srv = server(chain, [], 1)
      let calls = 0
      const api: ApiClient = {
        async call<T>(_op: string, opts?: { query?: Record<string, string> }) {
          calls++
          if (calls === 2) throw Object.assign(new Error('Too many requests'), { retryAfter: 3 })
          const q = opts!.query!
          return { ok: true, sync: await srv.fetch({ seq: Number(q.seq), hash: q.hash, searches: Number(q.searches), base: q.base }) } as T
        },
      }
      const waits: number[] = []
      const p = catchUp(
        null,
        statePages(api, s => waits.push(s)),
      )
      await vi.advanceTimersByTimeAsync(3_000)
      const held = await p
      expect(waits).toEqual([3])
      expect(held.data.chain).toEqual(chain)
      expect(calls).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })
})
