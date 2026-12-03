import { canonicalize } from '../src/audit/canonical'
import type { ChainRecord } from '../src/audit/chain'
import type { ChainPayload } from '../src/audit/snapshot'
import type { Property, SearchResult, StaffRole, StaffUser, Supplier } from '../src/engine/types'
import type { AppData, HashedRuleset } from '../src/store/data'
import type { Tx } from './db'

// A council's state, loaded into the same AppData the demo keeps in the
// browser, and written back after a command: exactly what changed, nothing
// else. Every query names the council as well, although row-level security
// already limits every table to the caller's council.

/** How many recent searches a client holds, as in the demo store. */
export const RECENT_SEARCHES = 40

export interface CouncilRow {
  id: string
  name: string
  synthetic: boolean
  activePolicyVersion: string | null
  propertiesVersion: string
  revision: number
  createdAt: string
}

export interface MemberRow {
  userId: string
  councilId: string
  email: string
  name: string
  role: StaffRole
  team: string
  active: boolean
  mfaExempt: boolean
  createdAt: string
  updatedAt: string
}

/** What the browser receives: the council's data and the revision it reflects. */
export interface HostedState {
  revision: number
  council: { id: string; name: string; synthetic: boolean }
  data: AppData
}

export class StateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StateError'
  }
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v))

export async function councilRow(tx: Tx, councilId: string): Promise<CouncilRow | null> {
  const r = await tx.query(
    `select id, name, synthetic, active_policy_version, properties_version, revision, created_at from placement.councils where id = $1`,
    [councilId],
  )
  const c = r.rows[0]
  if (!c) return null
  return {
    id: c.id,
    name: c.name,
    synthetic: c.synthetic,
    activePolicyVersion: c.active_policy_version,
    propertiesVersion: c.properties_version,
    revision: Number(c.revision),
    createdAt: iso(c.created_at),
  }
}

const memberOf = (m: Record<string, unknown>): MemberRow => ({
  userId: String(m.user_id),
  councilId: String(m.council_id),
  email: String(m.email),
  name: String(m.name),
  role: m.role as StaffRole,
  team: String(m.team ?? ''),
  active: Boolean(m.active),
  mfaExempt: Boolean(m.mfa_exempt),
  createdAt: iso(m.created_at),
  updatedAt: iso(m.updated_at),
})

/** The caller's own membership row, as row-level security lets them see it (none if inactive or without aal2). */
export async function memberRow(tx: Tx, userId: string): Promise<MemberRow | null> {
  const r = await tx.query(`select * from placement.members where user_id = $1`, [userId])
  return r.rows[0] ? memberOf(r.rows[0]) : null
}

export async function membersOf(tx: Tx, councilId: string): Promise<MemberRow[]> {
  const r = await tx.query(`select * from placement.members where council_id = $1 order by active desc, name, user_id`, [councilId])
  return r.rows.map(memberOf)
}

export function staffUser(m: Pick<MemberRow, 'userId' | 'name' | 'role' | 'team'>): StaffUser {
  return { id: m.userId, name: m.name, role: m.role, team: m.team }
}

function parse<T>(text: string): T {
  return JSON.parse(text) as T
}

/** Load everything the commands work from. `searchIds` are loaded even if older than the recent ones. */
export async function loadCouncil(tx: Tx, council: CouncilRow, opts: { searchIds?: string[] } = {}): Promise<AppData> {
  const id = council.id
  // One client runs one query at a time: these run in turn, in the same transaction (one snapshot for a read).
  const rulesets = await tx.query<{ body: string }>(`select body from placement.policy_versions where council_id = $1 order by ord`, [id])
  const properties = await tx.query<{ body: string }>(`select body::text as body from placement.properties where council_id = $1 order by id`, [id])
  const suppliers = await tx.query<{ body: string }>(`select body::text as body from placement.suppliers where council_id = $1 order by id`, [id])
  const recent = await tx.query<{ id: string; body: string }>(
    `select id, body::text as body from placement.searches where council_id = $1 and (id = any($3::text[]) or id in (select id from placement.searches where council_id = $1 order by created_at desc, id desc limit $2)) order by created_at desc, id desc`,
    [id, RECENT_SEARCHES, opts.searchIds ?? []],
  )
  const chain = await tx.query<{ seq: number; prev_hash: string; row_hash: string; payload: string }>(
    `select seq, prev_hash, row_hash, payload from placement.chain_records where council_id = $1 order by seq`,
    [id],
  )
  const staff = await tx.query(`select user_id, name, role, team from placement.members where council_id = $1 and active order by name, user_id`, [id])
  const rs = rulesets.rows.map(r => parse<HashedRuleset>(r.body))
  if (rs.length === 0) throw new StateError('This council has no policy version yet: create it with scripts/create-council.ts.')
  return {
    schema: 2,
    seededAt: council.createdAt,
    rulesets: rs,
    activeVersion: council.activePolicyVersion ?? rs[rs.length - 1].version,
    properties: properties.rows.map(r => parse<Property>(r.body)),
    propertiesVersion: council.propertiesVersion,
    suppliers: suppliers.rows.map(r => parse<Supplier>(r.body)),
    searches: recent.rows.map(r => parse<SearchResult>(r.body)),
    chain: chain.rows.map(r => ({ seq: r.seq, prevHash: r.prev_hash, rowHash: r.row_hash, snapshot: parse<ChainPayload>(r.payload) })),
    staff: staff.rows.map(m => staffUser({ userId: m.user_id, name: m.name, role: m.role, team: m.team })),
  }
}

/**
 * Write back what a command changed. The chain only grows; searches and
 * policy versions are only added; properties are added, changed or removed;
 * suppliers and the staff list cannot change through a command. Anything
 * else is a bug, and refuses the whole transaction.
 */
export async function persistChange(
  tx: Tx,
  councilId: string,
  actorId: string,
  before: AppData,
  after: AppData,
  opts: { staffChange?: boolean; supplierChange?: boolean } = {},
): Promise<{ records: number }> {
  if (after.tamperBackup) throw new StateError('The tamper demonstration does not exist in hosted mode.')
  if (!opts.supplierChange && canonicalize(after.suppliers) !== canonicalize(before.suppliers))
    throw new StateError('Suppliers cannot change through this command.')
  if (!opts.staffChange && canonicalize(after.staff ?? []) !== canonicalize(before.staff ?? []))
    throw new StateError('Staff cannot change through this command.')

  // The chain: the loaded records unchanged, then new ones.
  if (after.chain.length < before.chain.length) throw new StateError('The chain cannot shrink.')
  const last = before.chain.length - 1
  if (last >= 0 && (after.chain[last].rowHash !== before.chain[last].rowHash || after.chain[last].seq !== before.chain[last].seq))
    throw new StateError('A sealed record cannot change.')
  const added = after.chain.slice(before.chain.length) as ChainRecord[]
  for (const r of added) {
    await tx.query(`insert into placement.chain_records (council_id, seq, prev_hash, row_hash, payload, recorded_by) values ($1, $2, $3, $4, $5, $6)`, [
      councilId,
      r.seq,
      r.prevHash,
      r.rowHash,
      canonicalize(r.snapshot),
      actorId,
    ])
  }

  // Searches: new ones only (a search is never edited; the demo's cap of 40 is a view, not a deletion).
  const known = new Set(before.searches.map(s => s.id))
  for (const s of after.searches.filter(s => !known.has(s.id))) {
    await tx.query(`insert into placement.searches (council_id, id, created_at, created_by, body) values ($1, $2, $3, $4, $5)`, [
      councilId,
      s.id,
      s.createdAt,
      actorId,
      JSON.stringify(s),
    ])
  }

  // Policy versions: appended, never edited.
  if (after.rulesets.length < before.rulesets.length) throw new StateError('A policy version cannot be removed.')
  for (let i = 0; i < before.rulesets.length; i++)
    if (after.rulesets[i].hash !== before.rulesets[i].hash) throw new StateError('A published policy version cannot change.')
  for (const rs of after.rulesets.slice(before.rulesets.length)) {
    await tx.query(`insert into placement.policy_versions (council_id, version, hash, body) values ($1, $2, $3, $4)`, [
      councilId,
      rs.version,
      rs.hash,
      canonicalize(rs),
    ])
  }

  // Suppliers (the supplier import only): added or updated by id, never deleted.
  if (opts.supplierChange) {
    const had = new Map(before.suppliers.map(x => [x.id, canonicalize(x)]))
    if (before.suppliers.some(x => !after.suppliers.some(y => y.id === x.id))) throw new StateError('A supplier cannot be removed.')
    for (const x of after.suppliers) {
      if (!had.has(x.id)) await tx.query(`insert into placement.suppliers (council_id, id, body) values ($1, $2, $3)`, [councilId, x.id, JSON.stringify(x)])
      else if (had.get(x.id) !== canonicalize(x))
        await tx.query(`update placement.suppliers set body = $3 where council_id = $1 and id = $2`, [councilId, x.id, JSON.stringify(x)])
    }
  }

  // Properties: compared by content.
  const was = new Map(before.properties.map(p => [p.id, canonicalize(p)]))
  const now = new Map(after.properties.map(p => [p.id, p]))
  for (const [id, p] of now) {
    const text = JSON.stringify(p)
    if (!was.has(id)) await tx.query(`insert into placement.properties (council_id, id, body) values ($1, $2, $3)`, [councilId, id, text])
    else if (was.get(id) !== canonicalize(p))
      await tx.query(`update placement.properties set body = $3, updated_at = now() where council_id = $1 and id = $2`, [councilId, id, text])
  }
  for (const id of was.keys()) if (!now.has(id)) await tx.query(`delete from placement.properties where council_id = $1 and id = $2`, [councilId, id])

  const councilChanged = after.activeVersion !== before.activeVersion || after.propertiesVersion !== before.propertiesVersion
  await tx.query(
    `update placement.councils set revision = revision + 1${councilChanged ? ', active_policy_version = $2, properties_version = $3' : ''} where id = $1`,
    councilChanged ? [councilId, after.activeVersion, after.propertiesVersion] : [councilId],
  )
  return { records: added.length }
}
