import { canonicalize } from '../src/audit/canonical'
import { GENESIS, type ChainRecord } from '../src/audit/chain'
import { sha256Hex } from '../src/audit/hash'
import type { ChainPayload } from '../src/audit/snapshot'
import type { Property, SearchResult, Supplier } from '../src/engine/types'
import type { HashedRuleset } from '../src/store/data'
import { RECENT_SEARCHES, type Base, type Cursor, type SyncPage } from '../src/hosted/sync'
import type { Tx } from './db'
import { ApiError } from './errors'
import { StateError, staffUser, type CouncilRow } from './state'

// One page of a council's state for the browser (the protocol is described in
// src/hosted/sync.ts). Read straight from the tables, never through
// loadCouncil: a refresh reads only what the browser lacks, so neither the
// answer nor the work grows with the council's history. Every query names the
// council as well as relying on row-level security.

/** The response budget: about 1.5 MB of JSON before compression (Vercel refuses a response body over 4.5 MB). */
export const DEFAULT_PAGE_BYTES = 1_500_000
/** The smallest budget a local run may set (to exercise paging); production always uses the default. */
export const MIN_PAGE_BYTES = 20_000

/**
 * The most properties a council holds in hosted mode, for now. Every search and every decision record keeps every
 * option (about 6.6 KB and 7.8 KB per property, measured), and a record is sent whole: at 400 properties a decision
 * record is about 3.1 MB, under Vercel's 4.5 MB response limit with room for the rest of the answer; at about 520 it
 * would pass 4 MB and could not be sent at all. Imports that would go over are refused, before anything is saved.
 */
export const MAX_PROPERTIES = 400

export function checkInventorySize(count: number): void {
  if (count > MAX_PROPERTIES)
    throw new ApiError(
      400,
      'refused',
      `This would give your council ${count} properties. The service holds up to ${MAX_PROPERTIES} for now: every decision keeps a copy of each option, and a longer list would make records too large to send to your screen. Nothing was changed.`,
    )
}

/** What a record adds to the answer besides its payload: the field names, the seq and two hashes. */
const RECORD_OVERHEAD = 200
const SEARCH_OVERHEAD = 60
/** The envelope: ok, result wrapper, revision, council, head, flags. */
const ENVELOPE = 2_000
/** A result larger than this (an export's content) is not joined by a record that does not fit. */
const FORCE_ONE_UP_TO = 64_000

const HEX64 = /^[0-9a-f]{64}$/

const bad = (message: string): never => {
  throw new ApiError(400, 'bad_request', message)
}

function whole(v: unknown, name: string): number {
  const n = typeof v === 'string' && /^\d{1,10}$/.test(v) ? Number(v) : v
  return Number.isInteger(n) && (n as number) >= 0 && (n as number) < 2 ** 31 ? (n as number) : bad(`${name} must be a record number.`)
}

/**
 * The browser's cursor, from the query string (GET state) or the body (`have`,
 * on a command). Absent: the browser holds nothing. Malformed: refused. A
 * well-formed cursor is still only a hint (checked in pageFor).
 */
export function parseCursor(v: unknown): Cursor | null {
  if (v === undefined || v === null) return null
  if (typeof v !== 'object' || Array.isArray(v)) return bad('have must be an object.')
  const o = v as Record<string, unknown>
  const seq = whole(o.seq, 'seq')
  const hash = typeof o.hash === 'string' && HEX64.test(o.hash) ? o.hash : bad('hash must be a record hash.')
  const searches = whole(o.searches ?? 0, 'searches')
  const base = o.base === undefined || o.base === '' ? '' : typeof o.base === 'string' && HEX64.test(o.base) ? o.base : bad('base must be a fingerprint.')
  return { seq, hash, searches, base }
}

export function cursorFromQuery(q: URLSearchParams): Cursor | null {
  if (!q.has('seq') && !q.has('hash')) return null
  return parseCursor({ seq: q.get('seq'), hash: q.get('hash'), searches: q.get('searches') ?? '0', base: q.get('base') ?? '' })
}

/** The size of a value as the answer will carry it, in bytes of UTF-8. */
export const jsonBytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v) ?? '')

async function loadBase(tx: Tx, council: CouncilRow): Promise<Base> {
  const id = council.id
  const rulesets = await tx.query<{ body: string }>(`select body from placement.policy_versions where council_id = $1 order by ord`, [id])
  const properties = await tx.query<{ body: string }>(`select body::text as body from placement.properties where council_id = $1 order by id`, [id])
  const suppliers = await tx.query<{ body: string }>(`select body::text as body from placement.suppliers where council_id = $1 order by id`, [id])
  const staff = await tx.query(`select user_id, name, role, team from placement.members where council_id = $1 and active order by name, user_id`, [id])
  const rs = rulesets.rows.map(r => JSON.parse(r.body) as HashedRuleset)
  if (rs.length === 0) throw new StateError('This council has no policy version yet: create it with scripts/create-council.ts.')
  return {
    seededAt: council.createdAt,
    rulesets: rs,
    activeVersion: council.activePolicyVersion ?? rs[rs.length - 1].version,
    properties: properties.rows.map(r => JSON.parse(r.body) as Property),
    propertiesVersion: council.propertiesVersion,
    suppliers: suppliers.rows.map(r => JSON.parse(r.body) as Supplier),
    staff: staff.rows.map(m => staffUser({ userId: m.user_id, name: m.name, role: m.role, team: m.team })),
  }
}

/**
 * One page for this cursor, within `budget` bytes less `reserved` (the
 * command's own result). Always at least one whole record or search when any
 * is missing, so a single record larger than the budget still gets through.
 */
export async function pageFor(tx: Tx, council: CouncilRow, cursor: Cursor | null, opts: { budget: number; reserved?: number }): Promise<SyncPage> {
  const id = council.id
  let from = cursor
  // The cursor must name a record and a search this council has. If not (another council's, an old copy, a forgery), start from nothing.
  if (from && from.seq > 0) {
    const r = await tx.query<{ row_hash: string }>(`select row_hash from placement.chain_records where council_id = $1 and seq = $2`, [id, from.seq])
    if (r.rows[0]?.row_hash !== from.hash) from = null
  } else if (from && from.hash !== GENESIS) from = null
  if (from && from.searches > 0) {
    const r = await tx.query(`select 1 from placement.searches where council_id = $1 and ord = $2`, [id, from.searches])
    if (!r.rowCount) from = null
  }
  const reset = from === null
  const at: Cursor = from ?? { seq: 0, hash: GENESIS, searches: 0, base: '' }

  const headRow = await tx.query<{ seq: number; row_hash: string }>(`select seq, row_hash from placement.chain_heads where council_id = $1`, [id])
  const head = { seq: Number(headRow.rows[0]?.seq ?? 0), hash: headRow.rows[0]?.row_hash ?? GENESIS }

  const base = await loadBase(tx, council)
  const baseHash = await sha256Hex(canonicalize(base))
  const sendBase = reset || at.base !== baseHash
  let left = opts.budget - ENVELOPE - (opts.reserved ?? 0) - (sendBase ? jsonBytes(base) : 0)
  // At least one whole item, so a record larger than the budget still gets through: unless the command's own result is
  // already large (an export), when this answer carries the result alone and the browser fetches the rest page by page.
  // (`items` counts what this answer carries; starting it at 1 turns the guarantee off.)
  let items = (opts.reserved ?? 0) > FORCE_ONE_UP_TO ? 1 : 0

  // The chain: lengths first (cheap: Postgres knows a text's length without reading it), then whole records that fit.
  const sizes = await tx.query<{ seq: number; n: number }>(
    `select seq, octet_length(payload) as n from placement.chain_records where council_id = $1 and seq > $2 and seq <= $3 order by seq`,
    [id, at.seq, head.seq],
  )
  let lastSeq = at.seq
  for (const r of sizes.rows) {
    const n = Number(r.n) + RECORD_OVERHEAD
    if (items > 0 && n > left) break
    left -= n
    items++
    lastSeq = Number(r.seq)
  }
  const chainComplete = lastSeq >= head.seq
  const chain: ChainRecord[] =
    lastSeq > at.seq
      ? (
          await tx.query<{ seq: number; prev_hash: string; row_hash: string; payload: string }>(
            `select seq, prev_hash, row_hash, payload from placement.chain_records where council_id = $1 and seq > $2 and seq <= $3 order by seq`,
            [id, at.seq, lastSeq],
          )
        ).rows.map(r => ({ seq: Number(r.seq), prevHash: r.prev_hash, rowHash: r.row_hash, snapshot: JSON.parse(r.payload) as ChainPayload }))
      : []

  // Searches: only once the chain is complete; only the most recent RECENT_SEARCHES; after the browser's newest.
  let searches: SyncPage['searches'] = []
  let searchesComplete = true
  if (chainComplete) {
    const floor = await tx.query<{ ord: string }>(`select ord from placement.searches where council_id = $1 order by ord desc offset $2 limit 1`, [
      id,
      RECENT_SEARCHES - 1,
    ])
    const after = Math.max(at.searches, floor.rows[0] ? Number(floor.rows[0].ord) - 1 : 0)
    const rows = await tx.query<{ ord: string; n: number }>(
      `select ord, octet_length(body::text) as n from placement.searches where council_id = $1 and ord > $2 order by ord`,
      [id, after],
    )
    let last = after
    for (const r of rows.rows) {
      const n = Number(r.n) + SEARCH_OVERHEAD
      if (items > 0 && n > left) break
      left -= n
      items++
      last = Number(r.ord)
    }
    searchesComplete = rows.rows.length === 0 || last >= Number(rows.rows[rows.rows.length - 1].ord)
    if (last > after) {
      const bodies = await tx.query<{ ord: string; body: string }>(
        `select ord, body::text as body from placement.searches where council_id = $1 and ord > $2 and ord <= $3 order by ord`,
        [id, after, last],
      )
      searches = bodies.rows.map(r => ({ ord: Number(r.ord), search: JSON.parse(r.body) as SearchResult }))
    }
  }

  return {
    revision: council.revision,
    council: { id: council.id, name: council.name, synthetic: council.synthetic },
    reset,
    base: sendBase ? base : null,
    baseHash,
    head,
    chain,
    searches,
    more: !chainComplete || !searchesComplete,
  }
}
