import { readFileSync } from 'node:fs'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { canonicalize } from '../../src/audit/canonical'
import { appendRecord, verifyChain, GENESIS, type ChainRecord } from '../../src/audit/chain'
import { sha256Hex } from '../../src/audit/hash'
import type { ChainPayload, PlacementEvent } from '../../src/audit/snapshot'
import type { AppData } from '../../src/store/data'
import { harness, type Harness, type TestCouncil } from './harness'
import { stateOf } from './flows'

// The chain in the database is evidence: no application role can change or
// remove a record, sequence numbers can neither repeat nor skip, and a hash
// verifies against exactly the text that was hashed, whatever Postgres does
// with JSON. Old records (browser exports, the fixtures) still verify.

let h: Harness
let A: TestCouncil
beforeAll(async () => {
  h = await harness()
  A = await h.council('A', { roles: ['ta_officer', 'auditor', 'admin'] })
  // A few records through the API.
  for (let i = 0; i < 3; i++)
    expect((await h.call('export', A.by.auditor.token, { req: { format: 'placements_csv', delivery: 'clipboard' } })).status).toBe(200)
  await h.call('anchor', null, {}, { method: 'GET', headers: { authorization: 'Bearer test-cron-secret' } })
})
afterAll(() => h.close())

const claims = (userId: string) => ({ sub: userId, role: 'authenticated', aal: 'aal2' })

async function as<T = Record<string, unknown>>(role: string | null, sql: string, params: unknown[] = [], userId = A.by.admin.userId): Promise<T[]> {
  const c = await h.superuser.connect()
  try {
    await c.query('begin')
    if (role === 'owner') await c.query('set local role placement_owner')
    else if (role) await c.query(`set local role ${role}`)
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims(userId))])
    return (await c.query(sql, params)).rows as T[]
  } finally {
    await c.query('rollback').catch(() => undefined)
    c.release()
  }
}

const head = async (councilId = A.id) =>
  (await h.owner.query(`select seq, row_hash from placement.chain_heads where council_id = $1`, [councilId])).rows[0] as { seq: number; row_hash: string }

describe('insert-only, for every role the application uses (and the owner)', () => {
  const roles = ['placement_app', 'placement_api', 'placement_anchor', 'anon', 'authenticated', 'service_role', 'owner']
  for (const table of ['chain_records', 'policy_versions', 'chain_anchors']) {
    for (const role of roles) {
      it(`${role}: no update, delete or truncate on ${table}`, async () => {
        for (const sql of [
          `update placement.${table} set council_id = council_id`,
          `delete from placement.${table}`,
          `truncate placement.${table}`,
          `truncate placement.${table} cascade`,
        ]) {
          await expect(as(role, sql), `${role}: ${sql}`).rejects.toThrow(/insert-only|permission denied/)
        }
      })
    }
  }
  it('the records are all still there', async () => {
    expect((await head()).seq).toBe(3)
    expect((await h.owner.query(`select count(*)::int as n from placement.chain_records where council_id = $1`, [A.id])).rows[0].n).toBe(3)
  })
})

describe('gapless sequence and checked hashes', () => {
  /** A correctly hashed record for any seq and prev hash. */
  async function record(seq: number, prevHash: string, note = 'test') {
    const payload: PlacementEvent = {
      schema: 'placement-event/1',
      at: new Date().toISOString(),
      actor: { userId: A.by.admin.userId, name: 'x', role: 'admin', roleLabel: 'System administrator' },
      caseRef: null,
      about: null,
      event: { type: 'task_cancelled', taskId: 't', title: 't', reason: note },
      notes: [],
    }
    const text = canonicalize(payload)
    return { seq, prevHash, rowHash: await sha256Hex(`${seq}|${prevHash}|${text}`), text }
  }
  const insert = (r: { seq: number; prevHash: string; rowHash: string; text: string }) =>
    as('placement_app', `insert into placement.chain_records (council_id, seq, prev_hash, row_hash, payload) values ($1, $2, $3, $4, $5) returning seq`, [
      A.id,
      r.seq,
      r.prevHash,
      r.rowHash,
      r.text,
    ])

  it('refuses a skipped, repeated or unlinked sequence number, and a hash that does not match the text', async () => {
    const hd = await head()
    await expect(insert(await record(hd.seq + 2, hd.row_hash)), 'skip').rejects.toThrow(/chain_conflict: expected record/)
    await expect(insert(await record(hd.seq, hd.row_hash)), 'repeat').rejects.toThrow(/chain_conflict/)
    await expect(insert(await record(hd.seq + 1, GENESIS)), 'unlinked').rejects.toThrow(/does not link/)
    const ok = await record(hd.seq + 1, hd.row_hash)
    await expect(insert({ ...ok, text: ok.text.replace('"test"', '"edited"') }), 'edited text').rejects.toThrow(/chain_hash_mismatch/)
    await expect(insert({ ...ok, rowHash: 'f'.repeat(64) }), 'made-up hash').rejects.toThrow(/chain_hash_mismatch/)
    await expect(insert({ ...ok, text: 'not json' }), 'not JSON').rejects.toThrow()
    // A correct record goes in (inside the rolled-back transaction); the head never moved for the refused ones.
    expect(await insert(ok)).toEqual([{ seq: hd.seq + 1 }])
    expect(await head()).toEqual(hd)
  })

  it(`stays gapless when many commands append at once`, async () => {
    const before = (await head()).seq
    const N = 25
    const rs = await Promise.all(
      Array.from({ length: N }, () => h.call('export', A.by.auditor.token, { req: { format: 'placements_csv', delivery: 'clipboard' } })),
    )
    expect(rs.map(r => r.status)).toEqual(Array(N).fill(200))
    const seqs = rs.map(r => (r.body.result as { seq: number }).seq).sort((a, b) => a - b)
    expect(seqs).toEqual(Array.from({ length: N }, (_, i) => before + i + 1))
    const all = (await h.owner.query(`select seq from placement.chain_records where council_id = $1 order by seq`, [A.id])).rows.map(r => r.seq)
    expect(all).toEqual(Array.from({ length: before + N }, (_, i) => i + 1))
    const v = await h.call('verify', A.by.auditor.token)
    expect(v.body.result).toEqual({ ok: true, checked: before + N })
  })
})

describe('hashes verify against exactly the text that was hashed', () => {
  const tricky = [
    'café £ — “curly quotes” and "straight" \\ backslash',
    'nul \u0000 byte',
    'line separators     and \t tab \n newline',
    'emoji 🏠👪 and a lone surrogate \ud800',
    'right-to-left ‮ text',
  ]

  it('Postgres computes the same SHA-256 as the browser for the stored text, including awkward characters and numbers', async () => {
    const c = await h.council('T', { roles: ['admin'] })
    let chain: ChainRecord[] = []
    for (const [i, s] of tricky.entries()) {
      const payload = {
        schema: 'placement-event/1',
        at: '2026-12-02T10:00:00.000Z',
        actor: { userId: c.by.admin.userId, name: s, role: 'admin', roleLabel: 'x' },
        caseRef: null,
        about: null,
        event: { type: 'task_cancelled', taskId: `t${i}`, title: s, reason: s },
        notes: [
          s,
          { n: 1e21, small: 1e-7, neg: -0, big: 9007199254740991, frac: 0.1 + 0.2, z: { b: 1, a: [2, null, { y: true, x: false }] } } as unknown as string,
        ],
      } as unknown as ChainPayload
      chain = [...chain, await appendRecord(chain, payload)]
    }
    for (const r of chain)
      await h.owner.query(`insert into placement.chain_records (council_id, seq, prev_hash, row_hash, payload) values ($1, $2, $3, $4, $5)`, [
        c.id,
        r.seq,
        r.prevHash,
        r.rowHash,
        canonicalize(r.snapshot),
      ])
    // What comes back, through the API, verifies with the browser's own code; the stored text is the canonical text.
    const st = stateOf(await h.call('state', c.by.admin.token))
    expect((await verifyChain(st.chain)).ok).toBe(true)
    const stored = (await h.owner.query(`select seq, payload from placement.chain_records where council_id = $1 order by seq`, [c.id])).rows
    for (const [i, row] of stored.entries()) expect(row.payload).toBe(canonicalize(chain[i].snapshot))
    const db = await h.owner.query(
      `select bool_and(row_hash = encode(sha256(convert_to(seq::text || '|' || prev_hash || '|' || payload, 'UTF8')), 'hex')) as ok from placement.chain_records where council_id = $1`,
      [c.id],
    )
    expect(db.rows[0].ok).toBe(true)
    expect((await h.call('verify', c.by.admin.token)).body.result).toEqual({ ok: true, checked: tricky.length })
  })

  for (const fixture of ['schema1-localstorage.json', 'schema2-localstorage.json']) {
    it(`records sealed by earlier versions (${fixture}) load into the database and still verify`, async () => {
      const old = JSON.parse(readFileSync(`tests/fixtures/${fixture}`, 'utf8')) as AppData
      expect((await verifyChain(old.chain)).ok).toBe(true)
      const c = await h.council(`F${fixture.slice(6, 7)}`, { roles: ['auditor'] })
      for (const r of old.chain)
        await h.owner.query(`insert into placement.chain_records (council_id, seq, prev_hash, row_hash, payload) values ($1, $2, $3, $4, $5)`, [
          c.id,
          r.seq,
          r.prevHash,
          r.rowHash,
          canonicalize(r.snapshot),
        ])
      const st = stateOf(await h.call('state', c.by.auditor.token))
      expect(st.chain).toEqual(old.chain)
      expect((await verifyChain(st.chain)).ok).toBe(true)
      expect((await h.call('verify', c.by.auditor.token)).body.result).toEqual({ ok: true, checked: old.chain.length })
    })
  }

  it('a record edited in the database behind the application’s back is caught by verification', async () => {
    const c = await h.council('E', { roles: ['auditor'] })
    expect((await h.call('export', c.by.auditor.token, { req: { format: 'placements_csv', delivery: 'clipboard' } })).status).toBe(200)
    // Only a superuser can do this, by switching the triggers off: the drill a database administrator could run.
    const s = new pg.Client({ connectionString: inject('dbSuperUrl') })
    await s.connect()
    try {
      await s.query('begin')
      await s.query(`set local session_replication_role = replica`)
      await s.query(`update placement.chain_records set payload = replace(payload, 'csv', 'CSV') where council_id = $1`, [c.id])
      await s.query('commit')
    } finally {
      await s.end()
    }
    const v = await h.call('verify', c.by.auditor.token)
    expect(v.body.result).toMatchObject({ ok: false, brokenAt: 1, reason: 'Record 1 has been changed since it was saved' })
  })
})

describe('the daily anchor', () => {
  it('copies every council’s head, refuses without the cron secret, and the copies cannot be changed', async () => {
    expect((await h.call('anchor', null, {}, { method: 'GET' })).status).toBe(401)
    expect((await h.call('anchor', null, {}, { method: 'GET', headers: { authorization: 'Bearer wrong' } })).status).toBe(401)
    expect((await h.call('anchor', A.by.admin.token, {}, { method: 'GET' })).status).toBe(401)
    const r = await h.call('anchor', null, {}, { method: 'GET', headers: { authorization: 'Bearer test-cron-secret' } })
    expect(r.status).toBe(200)
    const hd = await head()
    const latest = await h.owner.query(`select seq, row_hash from placement.chain_anchors where council_id = $1 order by anchored_at desc limit 1`, [A.id])
    expect(latest.rows[0]).toEqual(hd)
  })
})
