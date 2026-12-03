import { GENESIS, type ChainRecord } from '../audit/chain'
import type { SearchResult, StaffUser } from '../engine/types'
import type { AppData } from '../store/data'

// Hosted mode: how the browser's copy of its council's state is kept in step
// without any answer growing with the council's history. Shared by the server
// (server/sync.ts builds the pages) and the browser (src/hosted/store.tsx
// merges them). Plain functions, no React, no I/O.
//
// The chain is append-only with a gapless seq, and searches are insert-only
// with a per-council order (`ord`). So the browser says what it holds — its
// last record's seq and hash, its newest search's ord, and the fingerprint of
// the small parts it was last sent — and the server answers with the small
// parts (only if they changed) and the records and searches after that, as
// many whole ones as fit in the page budget. The browser keeps asking until a
// page says there is no more. The cursor is a hint: the server checks it
// against its own chain, and if it does not match it starts again from
// nothing (`reset`). The browser checks every page links to what it holds,
// and throws its copy away if not.

/** How many recent searches the browser holds (the server's loadCouncil keeps the same number). */
export const RECENT_SEARCHES = 40

/** What the browser holds, as it tells the server. */
export interface Cursor {
  /** The last chain record held (0: none) */
  seq: number
  /** That record's row hash (GENESIS when seq is 0) */
  hash: string
  /** The newest search held, by its per-council order (0: none) */
  searches: number
  /** The fingerprint of the small parts last received ('' : none) */
  base: string
}

export const EMPTY_CURSOR: Cursor = { seq: 0, hash: GENESIS, searches: 0, base: '' }

/** The small parts of a council's state, sent in full when they change. Bounded by the inventory, the staff and the policy versions, not by history. */
export interface Base {
  seededAt: string
  rulesets: AppData['rulesets']
  activeVersion: string
  properties: AppData['properties']
  propertiesVersion: string
  suppliers: AppData['suppliers']
  staff: StaffUser[]
}

/** One page of the council's state, as the server sends it. */
export interface SyncPage {
  /** The council's revision when this page was read */
  revision: number
  council: { id: string; name: string; synthetic: boolean }
  /** The cursor did not match (or there was none): throw away what you hold; the chain starts at record 1 */
  reset: boolean
  /** The small parts, or null if they have not changed since the fingerprint the browser sent */
  base: Base | null
  baseHash: string
  /** The chain's last record when this page was read: how far there is to go */
  head: { seq: number; hash: string }
  /** Whole records after the cursor, in order */
  chain: ChainRecord[]
  /** Whole searches after the cursor, oldest first (only once the chain is complete) */
  searches: { ord: number; search: SearchResult }[]
  /** More is waiting: ask again with the new cursor */
  more: boolean
}

/** The browser's copy. Complete once a page said there was no more. */
export interface Held {
  revision: number
  council: SyncPage['council']
  data: AppData
  baseHash: string
  /** The newest search held, by order */
  searchOrd: number
  complete: boolean
  /** Records the server had when the last page was read (for "loaded n of m") */
  headSeq: number
}

/** A page that does not fit what the browser holds. The browser throws its copy away and loads from the start. */
export class SyncError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SyncError'
  }
}

export function cursorOf(held: Held | null): Cursor {
  if (!held) return EMPTY_CURSOR
  const last = held.data.chain[held.data.chain.length - 1]
  return { seq: last?.seq ?? 0, hash: last?.rowHash ?? GENESIS, searches: held.searchOrd, base: held.baseHash }
}

/** The cursor as query parameters, for GET state. */
export function cursorQuery(c: Cursor): Record<string, string> {
  return { seq: String(c.seq), hash: c.hash, searches: String(c.searches), base: c.base }
}

/**
 * Merge one page into what the browser holds. Refuses (SyncError) a page
 * that does not link to it: a gap, records out of order, a record that does
 * not link to the one before, or a record the browser holds with a different
 * hash. Records the browser already holds with the same hash are skipped (two
 * answers can overlap when a refresh and a command cross). Never changes
 * `held`.
 */
export function mergePage(held: Held | null, page: SyncPage): Held {
  const start = page.reset || !held
  if (start && !page.base) throw new SyncError('A first page must carry the council’s policy, inventory and staff.')
  const base: Base = page.base ?? baseOf(held!.data)
  const chain = start ? [] : held!.data.chain.slice()
  for (const r of page.chain) {
    const last = chain[chain.length - 1]
    const lastSeq = last?.seq ?? 0
    if (!Number.isInteger(r.seq) || r.seq < 1) throw new SyncError(`A record number in the answer is not valid.`)
    if (r.seq <= lastSeq) {
      if (chain[r.seq - 1]?.rowHash !== r.rowHash) throw new SyncError(`Record ${r.seq} is not the record already held.`)
      continue
    }
    if (r.seq !== lastSeq + 1) throw new SyncError(`Record ${r.seq} came before record ${lastSeq + 1}.`)
    if (r.prevHash !== (last?.rowHash ?? GENESIS)) throw new SyncError(`Record ${r.seq} does not link to record ${lastSeq}.`)
    chain.push(r)
  }
  let searches = start ? [] : held!.data.searches.slice()
  let searchOrd = start ? 0 : held!.searchOrd
  for (const s of page.searches) {
    if (!Number.isInteger(s.ord) || s.ord < 1) throw new SyncError('A search in the answer has no valid order.')
    if (s.ord <= searchOrd) continue
    searches.unshift(s.search)
    searchOrd = s.ord
  }
  searches = searches.slice(0, RECENT_SEARCHES)
  const data: AppData = {
    schema: 2,
    seededAt: base.seededAt,
    rulesets: base.rulesets,
    activeVersion: base.activeVersion,
    properties: base.properties,
    propertiesVersion: base.propertiesVersion,
    suppliers: base.suppliers,
    searches,
    chain,
    staff: base.staff,
  }
  return {
    revision: page.revision,
    council: page.council,
    data,
    baseHash: page.baseHash,
    searchOrd,
    complete: !page.more,
    headSeq: page.head.seq,
  }
}

function baseOf(d: AppData): Base {
  return {
    seededAt: d.seededAt,
    rulesets: d.rulesets,
    activeVersion: d.activeVersion,
    properties: d.properties,
    propertiesVersion: d.propertiesVersion,
    suppliers: d.suppliers,
    staff: d.staff ?? [],
  }
}

/** Fetch one page for a cursor: a GET of the state, or the first answer to a command. */
export type FetchPage = (cursor: Cursor) => Promise<SyncPage>

export interface CatchUpOptions {
  /** Told after every page, for the loading state */
  onProgress?: (p: { records: number; of: number; searches: number; pages: number }) => void
  /** The first page, if already in hand (a command's answer) */
  first?: SyncPage
  /** Upper bound on pages before giving up (a guard against a loop, far above any real council) */
  maxPages?: number
}

/**
 * Ask until the copy is complete. A page that does not link (SyncError) makes
 * the browser start again from nothing, once; a second failure is thrown.
 */
export async function catchUp(held: Held | null, fetchPage: FetchPage, opts: CatchUpOptions = {}): Promise<Held> {
  let cur = held
  let restarted = false
  let pages = 0
  let page = opts.first ?? null
  const max = opts.maxPages ?? 5_000
  for (;;) {
    if (!page) page = await fetchPage(cursorOf(cur))
    pages++
    try {
      cur = mergePage(cur, page)
    } catch (e) {
      if (!(e instanceof SyncError) || restarted) throw e
      restarted = true
      cur = null
      page = null
      continue
    }
    opts.onProgress?.({ records: cur.data.chain.length, of: page.head.seq, searches: cur.data.searches.length, pages })
    if (cur.complete) return cur
    if (pages >= max) throw new Error('The council’s records did not finish loading. Reload the page to try again.')
    page = null
  }
}
