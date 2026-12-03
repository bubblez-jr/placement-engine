import type pg from 'pg'
import { canonicalize } from '../src/audit/canonical'
import { GENESIS } from '../src/audit/chain'
import { sha256Hex } from '../src/audit/hash'
import { hashRuleset } from '../src/audit/ruleset'
import type { Ruleset } from '../src/engine/types'

// Backups that do not depend on the database to be believed: each council's
// state and chain, with every record's exact hashed text, written to one JSON
// file; and a check of such a file, end to end, with no database at all.
// Run by the database owner (scripts/backup-export.mjs, backup-verify.mjs).

export const BACKUP_FORMAT = 'placement-backup/1'

export interface CouncilBackup {
  council: { id: string; name: string; synthetic: boolean; activePolicyVersion: string | null; propertiesVersion: string; revision: number; createdAt: string }
  policyVersions: { version: string; hash: string; body: string; publishedAt: string }[]
  suppliers: { id: string; body: string }[]
  properties: { id: string; body: string }[]
  searches: { id: string; createdAt: string; createdBy: string; body: string }[]
  members: { userId: string; email: string; name: string; role: string; team: string; active: boolean; createdAt: string; updatedAt: string }[]
  chain: { seq: number; prevHash: string; rowHash: string; payload: string; recordedAt: string; recordedBy: string | null }[]
  head: { seq: number; rowHash: string }
  anchors: { anchoredAt: string; seq: number; rowHash: string }[]
}

export interface Backup {
  format: typeof BACKUP_FORMAT
  exportedAt: string
  councils: CouncilBackup[]
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v))

/** Everything, every council, read in one consistent snapshot. Needs the owner's connection (it reads past row-level security). */
export async function exportBackup(owner: pg.ClientBase, now = new Date().toISOString()): Promise<Backup> {
  await owner.query('begin isolation level repeatable read read only')
  try {
    const q = async (sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows
    const councils: CouncilBackup[] = []
    for (const c of await q(`select * from placement.councils order by created_at, id`)) {
      const id = c.id
      const head = (await q(`select seq, row_hash from placement.chain_heads where council_id = $1`, [id]))[0]
      councils.push({
        council: {
          id,
          name: c.name,
          synthetic: c.synthetic,
          activePolicyVersion: c.active_policy_version,
          propertiesVersion: c.properties_version,
          revision: Number(c.revision),
          createdAt: iso(c.created_at),
        },
        policyVersions: (await q(`select version, hash, body, published_at from placement.policy_versions where council_id = $1 order by ord`, [id])).map(
          r => ({
            version: r.version,
            hash: r.hash,
            body: r.body,
            publishedAt: iso(r.published_at),
          }),
        ),
        suppliers: (await q(`select id, body::text as body from placement.suppliers where council_id = $1 order by id`, [id])).map(r => ({
          id: r.id,
          body: r.body,
        })),
        properties: (await q(`select id, body::text as body from placement.properties where council_id = $1 order by id`, [id])).map(r => ({
          id: r.id,
          body: r.body,
        })),
        searches: (
          await q(`select id, created_at, created_by, body::text as body from placement.searches where council_id = $1 order by created_at, id`, [id])
        ).map(r => ({
          id: r.id,
          createdAt: iso(r.created_at),
          createdBy: r.created_by,
          body: r.body,
        })),
        members: (await q(`select * from placement.members where council_id = $1 order by created_at, user_id`, [id])).map(r => ({
          userId: r.user_id,
          email: r.email,
          name: r.name,
          role: r.role,
          team: r.team,
          active: r.active,
          createdAt: iso(r.created_at),
          updatedAt: iso(r.updated_at),
        })),
        chain: (await q(`select * from placement.chain_records where council_id = $1 order by seq`, [id])).map(r => ({
          seq: r.seq,
          prevHash: r.prev_hash,
          rowHash: r.row_hash,
          payload: r.payload,
          recordedAt: iso(r.recorded_at),
          recordedBy: r.recorded_by,
        })),
        head: { seq: head?.seq ?? 0, rowHash: head?.row_hash ?? GENESIS },
        anchors: (await q(`select anchored_at, seq, row_hash from placement.chain_anchors where council_id = $1 order by anchored_at`, [id])).map(r => ({
          anchoredAt: iso(r.anchored_at),
          seq: r.seq,
          rowHash: r.row_hash,
        })),
      })
    }
    await owner.query('commit')
    return { format: BACKUP_FORMAT, exportedAt: now, councils }
  } catch (e) {
    await owner.query('rollback').catch(() => undefined)
    throw e
  }
}

export interface CouncilCheck {
  councilId: string
  name: string
  ok: boolean
  records: number
  problems: string[]
}

/**
 * Check a backup with no database: every record links to the one before and
 * hashes to its row hash over exactly the stored text; that text is the
 * canonical form of what it says; the head is the last record; every anchor
 * names a record that is in the chain with the same hash; every policy version
 * hashes to its recorded hash.
 */
export async function verifyBackup(b: Backup): Promise<{ ok: boolean; councils: CouncilCheck[] }> {
  if (b.format !== BACKUP_FORMAT)
    return { ok: false, councils: [{ councilId: '', name: '', ok: false, records: 0, problems: [`Not a ${BACKUP_FORMAT} file.`] }] }
  const councils: CouncilCheck[] = []
  for (const c of b.councils) {
    const problems: string[] = []
    let prev = GENESIS
    c.chain.forEach((r, i) => {
      if (r.seq !== i + 1) problems.push(`Record ${r.seq} is out of sequence (expected ${i + 1}).`)
      if (r.prevHash !== prev) problems.push(`Record ${r.seq} does not link to record ${r.seq - 1}.`)
      prev = r.rowHash
    })
    for (const r of c.chain) {
      if ((await sha256Hex(`${r.seq}|${r.prevHash}|${r.payload}`)) !== r.rowHash)
        problems.push(`Record ${r.seq} does not match its hash: changed since it was sealed.`)
      try {
        if (canonicalize(JSON.parse(r.payload)) !== r.payload) problems.push(`Record ${r.seq} is not stored in canonical form.`)
      } catch {
        problems.push(`Record ${r.seq} is not valid JSON.`)
      }
    }
    const last = c.chain[c.chain.length - 1]
    if ((last?.seq ?? 0) !== c.head.seq || (last?.rowHash ?? GENESIS) !== c.head.rowHash) problems.push('The chain head does not match the last record.')
    const bySeq = new Map(c.chain.map(r => [r.seq, r.rowHash]))
    for (const a of c.anchors)
      if (a.seq > 0 && bySeq.get(a.seq) !== a.rowHash)
        problems.push(`The anchor of ${a.anchoredAt} (record ${a.seq}) does not match the chain: records were changed after it was anchored.`)
    for (const p of c.policyVersions) {
      const rs = JSON.parse(p.body) as Ruleset & { hash: string }
      if (rs.hash !== p.hash || (await hashRuleset(rs)).hash !== p.hash) problems.push(`Policy version ${p.version} does not match its hash.`)
    }
    councils.push({ councilId: c.council.id, name: c.council.name, ok: problems.length === 0, records: c.chain.length, problems })
  }
  return { ok: councils.every(c => c.ok), councils }
}
