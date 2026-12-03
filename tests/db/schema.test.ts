import { readFileSync } from 'node:fs'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { migrationFiles } from './global-setup'
import { harness, type Harness, type TestCouncil } from './harness'
import { household, search, decided } from './flows'

// The database itself: migrations, row-level security on every table, deny
// by default, and what each role may touch. The table list comes from the
// catalogue, so a table added later without being listed here (and given
// row-level security) fails.

/** Every table in the schema, with what placement_app may do to it. Add a new table here, deliberately. */
const EXPECTED: Record<string, { select: boolean; insert: boolean; update: boolean; delete: boolean }> = {
  councils: { select: true, insert: false, update: true, delete: false },
  members: { select: true, insert: true, update: true, delete: false },
  policy_versions: { select: true, insert: true, update: false, delete: false },
  suppliers: { select: true, insert: true, update: true, delete: false },
  properties: { select: true, insert: true, update: true, delete: true },
  searches: { select: true, insert: true, update: false, delete: false },
  chain_heads: { select: true, insert: false, update: false, delete: false },
  chain_records: { select: true, insert: true, update: false, delete: false },
  chain_anchors: { select: true, insert: false, update: false, delete: false },
  reminder_log: { select: true, insert: true, update: true, delete: false },
  travel_usage: { select: true, insert: true, update: true, delete: false },
  rate_limits: { select: true, insert: true, update: true, delete: true },
}

let h: Harness
let A: TestCouncil
let B: TestCouncil
let tables: string[]

beforeAll(async () => {
  h = await harness()
  A = await h.council('A')
  B = await h.council('B')
  // Data in every table for both councils.
  for (const c of [A, B]) {
    const s = await search(h, c.by.ta_officer, household())
    await decided(h, c.by.ta_officer, s.search, s.search.recommendedId)
    await h.owner.query(
      `insert into placement.reminder_log (council_id, task_id, recipient, step, outcome) values ($1, 'task-1', $2, 'due_soon', 'not_sent')`,
      [c.id, c.by.ta_officer.userId],
    )
    await h.owner.query(`insert into placement.travel_usage (council_id, day, requests) values ($1, current_date, 3)`, [c.id])
    await h.owner.query(`insert into placement.rate_limits (council_id, bucket, window_start, hits) values ($1, repeat('a', 64), now(), 1)`, [c.id])
  }
  const r = await h.call('anchor', null, {}, { method: 'GET', headers: { authorization: 'Bearer test-cron-secret' } })
  expect(r.status, r.text).toBe(200)
  tables = (await h.owner.query<{ t: string }>(`select tablename as t from pg_tables where schemaname = 'placement' order by 1`)).rows.map(r => r.t)
})
afterAll(() => h.close())

/** Run SQL as a role with claims, in a transaction that is rolled back. */
async function asRole<T>(role: string, claims: Record<string, unknown> | null, sql: string, params: unknown[] = []): Promise<T[]> {
  const c = await h.superuser.connect()
  try {
    await c.query('begin')
    await c.query(`set local role ${role}`)
    if (claims) await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)])
    const r = await c.query(sql, params)
    return r.rows as T[]
  } finally {
    await c.query('rollback').catch(() => undefined)
    c.release()
  }
}
const claimsOf = (userId: string, aal = 'aal2') => ({ sub: userId, role: 'authenticated', aal })
const councilColumn = (t: string) => (t === 'councils' ? 'id' : 'council_id')

describe('migrations', () => {
  it('applied to an empty database, twice, as a non-superuser owner (global setup); and once more here', async () => {
    const o = new pg.Client({ connectionString: inject('dbOwnerUrl') })
    await o.connect()
    const who = await o.query(`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`)
    expect(who.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false })
    for (const f of migrationFiles()) await o.query(readFileSync(f, 'utf8'))
    await o.end()
    const after = (await h.owner.query<{ t: string }>(`select tablename as t from pg_tables where schemaname = 'placement' order by 1`)).rows.map(r => r.t)
    expect(after).toEqual(tables)
  })

  it('applied on top of a database at the phase B state, with data in it: nothing lost, every later migration in force', async () => {
    const su = new URL(inject('dbSuperUrl'))
    const name = `${inject('dbName')}_from_b`
    const root = new pg.Client({ connectionString: su.toString() })
    await root.connect()
    await root.query(`drop database if exists ${name} with (force)`)
    await root.query(`create database ${name} owner placement_owner`)
    await root.end()
    const at = (u: URL) => Object.assign(new URL(u.toString()), { pathname: `/${name}` }).toString()
    const s = new pg.Client({ connectionString: at(su) })
    await s.connect()
    await s.query(readFileSync('tests/db/supabase-compat.sql', 'utf8'))
    await s.end()
    const o = new pg.Client({ connectionString: at(new URL(inject('dbOwnerUrl'))) })
    await o.connect()
    try {
      const [phaseB, ...later] = migrationFiles()
      expect(phaseB).toMatch(/20261202000100_placement_schema\.sql$/)
      await o.query(readFileSync(phaseB, 'utf8'))
      const { createCouncil } = await import('../../server/admin')
      const { SUPPLIERS } = await import('../../src/data/properties')
      const { id } = await createCouncil(o, { name: 'Phase B council', syntheticInventory: true })
      const before = (
        await o.query(
          `select (select count(*) from placement.properties where council_id = $1)::int as p, (select count(*) from placement.suppliers where council_id = $1)::int as s`,
          [id],
        )
      ).rows[0]
      expect(later.length).toBeGreaterThan(0)
      for (const f of later) await o.query(readFileSync(f, 'utf8'))
      for (const f of migrationFiles()) await o.query(readFileSync(f, 'utf8'))
      const after = (
        await o.query(
          `select (select count(*) from placement.properties where council_id = $1)::int as p, (select count(*) from placement.suppliers where council_id = $1)::int as s`,
          [id],
        )
      ).rows[0]
      expect(after).toEqual(before)
      expect(before.s).toBe(SUPPLIERS.length)
      const tablesThere = (await o.query<{ t: string }>(`select tablename as t from pg_tables where schemaname = 'placement' order by 1`)).rows.map(r => r.t)
      expect(tablesThere).toEqual(tables)
    } finally {
      await o.end()
      const r = new pg.Client({ connectionString: su.toString() })
      await r.connect()
      await r.query(`drop database if exists ${name} with (force)`)
      await r.end()
    }
  })

  it('every table is known to this test, so a new table must be added here with its policies', () => {
    expect(tables).toEqual(Object.keys(EXPECTED).sort())
  })
})

describe('row-level security', () => {
  it('is on for every table, with at least one policy and none for any other role', async () => {
    const r = await h.owner.query<{ t: string; rls: boolean }>(
      `select c.relname as t, c.relrowsecurity as rls from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'placement' and c.relkind = 'r'`,
    )
    for (const row of r.rows) expect(row.rls, row.t).toBe(true)
    const policies = await h.owner.query<{ t: string; roles: string[] }>(
      `select tablename as t, roles::text[] as roles from pg_policies where schemaname = 'placement'`,
    )
    for (const t of tables) expect(policies.rows.filter(p => p.t === t).length, `${t} has a policy`).toBeGreaterThan(0)
    for (const p of policies.rows) expect(p.roles, p.t).toEqual(['placement_app'])
  })

  it('denies by default: without claims, or with an unknown user, every table is empty', async () => {
    for (const t of tables) {
      expect(await asRole('placement_app', null, `select * from placement.${t}`), t).toEqual([])
      expect(await asRole('placement_app', claimsOf('00000000-0000-4000-8000-000000000000'), `select * from placement.${t}`), t).toEqual([])
    }
  })

  it('a member sees only their own council’s rows in every table, even with no filter in the query', async () => {
    for (const t of tables) {
      const col = councilColumn(t)
      const rows = await asRole<Record<string, string>>('placement_app', claimsOf(A.by.auditor.userId), `select ${col} as c from placement.${t}`)
      expect(rows.length, `${t}: A sees its own rows`).toBeGreaterThan(0)
      expect(new Set(rows.map(r => r.c)), t).toEqual(new Set([A.id]))
      const own = await h.owner.query(`select count(*)::int as n from placement.${t} where ${col} = $1`, [A.id])
      expect(rows.length, `${t}: all of A's rows`).toBe(own.rows[0].n)
    }
  })

  it('a member cannot see another council’s rows by asking for them by id', async () => {
    for (const t of tables) {
      const rows = await asRole('placement_app', claimsOf(A.by.admin.userId), `select * from placement.${t} where ${councilColumn(t)} = $1`, [B.id])
      expect(rows, t).toEqual([])
    }
  })

  it('a token without two-step verification, or a deactivated member, sees nothing', async () => {
    const off = await h.member(A.id, 'ta_officer', { active: false })
    for (const t of tables) {
      expect(await asRole('placement_app', claimsOf(A.by.auditor.userId, 'aal1'), `select * from placement.${t}`), t).toEqual([])
      expect(await asRole('placement_app', claimsOf(off.userId), `select * from placement.${t}`), t).toEqual([])
    }
  })

  it('a member cannot write another council’s rows: inserts are refused, updates and deletes touch nothing', async () => {
    const tryInsert = async (t: string, sql: string, params: unknown[]) => {
      await expect(asRole('placement_app', claimsOf(A.by.admin.userId), sql, params), t).rejects.toThrow(/row-level security|permission denied/)
    }
    await tryInsert('searches', `insert into placement.searches (council_id, id, created_by, body) values ($1, 'X', $2, '{}')`, [B.id, A.by.admin.userId])
    await tryInsert('properties', `insert into placement.properties (council_id, id, body) values ($1, 'X', '{}')`, [B.id])
    await tryInsert('policy_versions', `insert into placement.policy_versions (council_id, version, hash, body) values ($1, '9.9', repeat('a', 64), '{}')`, [
      B.id,
    ])
    await tryInsert(
      'chain_records',
      `insert into placement.chain_records (council_id, seq, prev_hash, row_hash, payload) values ($1, 99, repeat('0', 64), repeat('0', 64), '{}')`,
      [B.id],
    )
    await tryInsert('members', `insert into placement.members (user_id, council_id, email, name, role) values (gen_random_uuid(), $1, 'x@y.z', 'X', 'admin')`, [
      B.id,
    ])
    await tryInsert(
      'reminder_log',
      `insert into placement.reminder_log (council_id, task_id, recipient, step, outcome) values ($1, 't', gen_random_uuid(), 'due_soon', 'pending')`,
      [B.id],
    )
    await tryInsert('travel_usage', `insert into placement.travel_usage (council_id, day, requests) values ($1, current_date + 1, 1)`, [B.id])
    await tryInsert('rate_limits', `insert into placement.rate_limits (council_id, bucket, window_start, hits) values ($1, repeat('b', 64), now(), 1)`, [B.id])
    for (const [t, sql] of [
      ['properties', `update placement.properties set body = '{}' where council_id = $1 returning id`],
      ['properties', `delete from placement.properties where council_id = $1 returning id`],
      ['councils', `update placement.councils set revision = revision + 1 where id = $1 returning id`],
      ['members', `update placement.members set role = 'admin' where council_id = $1 returning user_id`],
      ['travel_usage', `update placement.travel_usage set requests = 0 where council_id = $1 returning day`],
      ['rate_limits', `update placement.rate_limits set hits = 0 where council_id = $1 returning bucket`],
      ['rate_limits', `delete from placement.rate_limits where council_id = $1 returning bucket`],
      ['reminder_log', `update placement.reminder_log set outcome = 'sent' where council_id = $1 returning id`],
      ['reminder_log', `select placement.record_reminder($1, id, 'sent', null, null) from placement.reminder_log where council_id = $1`],
    ] as const)
      expect(await asRole('placement_app', claimsOf(A.by.admin.userId), sql, [B.id]), t).toEqual([])
  })

  it('only an administrator may add or change staff, even if our code tried to', async () => {
    await expect(
      asRole(
        'placement_app',
        claimsOf(A.by.team_manager.userId),
        `insert into placement.members (user_id, council_id, email, name, role) values (gen_random_uuid(), $1, 'x@y.z', 'X', 'admin')`,
        [A.id],
      ),
    ).rejects.toThrow(/row-level security/)
    expect(
      await asRole('placement_app', claimsOf(A.by.team_manager.userId), `update placement.members set role = 'admin' where user_id = $1 returning user_id`, [
        A.by.team_manager.userId,
      ]),
    ).toEqual([])
    await expect(
      asRole('placement_app', claimsOf(A.by.admin.userId), `update placement.members set mfa_exempt = true where council_id = $1`, [A.id]),
    ).rejects.toThrow(/permission denied/)
    await expect(asRole('placement_app', claimsOf(A.by.admin.userId), `update placement.members set council_id = $1`, [B.id])).rejects.toThrow(
      /permission denied/,
    )
  })
})

describe('roles and privileges', () => {
  it('placement_app has exactly the privileges listed, table by table', async () => {
    for (const t of tables) {
      const r = await h.owner.query(
        `select has_table_privilege('placement_app', $1, 'SELECT') as select, has_any_column_privilege('placement_app', $1, 'INSERT') as insert,
                has_any_column_privilege('placement_app', $1, 'UPDATE') as update, has_table_privilege('placement_app', $1, 'DELETE') as delete,
                has_table_privilege('placement_app', $1, 'TRUNCATE') as truncate`,
        [`placement.${t}`],
      )
      expect(r.rows[0], t).toEqual({ ...EXPECTED[t], truncate: false })
    }
  })

  it('the API login role holds nothing itself, cannot log in as anything stronger, and Supabase’s data API roles reach nothing', async () => {
    const r = await h.owner.query(
      `select rolname, rolinherit, rolsuper, rolbypassrls from pg_roles where rolname in ('placement_api', 'placement_app', 'placement_anchor') order by 1`,
    )
    for (const row of r.rows) expect(row, row.rolname).toMatchObject({ rolinherit: false, rolsuper: false, rolbypassrls: false })
    for (const role of ['placement_api', 'anon', 'authenticated', 'service_role', 'placement_anchor']) {
      for (const t of tables) {
        const priv = await h.owner.query(`select has_table_privilege($1, $2, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') as any`, [role, `placement.${t}`])
        expect(priv.rows[0].any, `${role} on ${t}`).toBe(false)
      }
    }
    const usage = await h.owner.query(
      `select r as role, has_schema_privilege(r, 'placement', 'USAGE') as usage from unnest(array['anon', 'authenticated', 'service_role']) r`,
    )
    for (const row of usage.rows) expect(row.usage, row.role).toBe(false)
  })

  it('a user’s own token, used directly against the database as Supabase’s data API would, reaches nothing', async () => {
    for (const role of ['authenticated', 'anon', 'service_role']) {
      for (const t of tables)
        await expect(asRole(role, claimsOf(A.by.admin.userId), `select * from placement.${t}`), `${role} ${t}`).rejects.toThrow(/permission denied/)
      await expect(asRole(role, claimsOf(A.by.admin.userId), `select placement.lock_council()`), role).rejects.toThrow(/permission denied/)
    }
  })

  it('the API connection without SET ROLE can read nothing', async () => {
    const c = new pg.Client({ connectionString: inject('dbApiUrl') })
    await c.connect()
    try {
      for (const t of tables) await expect(c.query(`select * from placement.${t}`), t).rejects.toThrow(/permission denied/)
    } finally {
      await c.end()
    }
  })

  it('the council lock is only for members, and only ever their own council', async () => {
    await expect(asRole('placement_app', null, `select placement.lock_council()`)).rejects.toThrow(/not_a_member/)
    const r = await asRole<{ c: string }>('placement_app', claimsOf(B.by.ta_officer.userId), `select placement.lock_council() as c`)
    expect(r[0].c).toBe(B.id)
  })

  it('the anchor role can run the anchor and nothing else', async () => {
    const n = await asRole<{ n: number }>('placement_anchor', null, `select placement.anchor_heads() as n`)
    expect(n[0].n).toBeGreaterThanOrEqual(2)
    await expect(asRole('placement_anchor', null, `select * from placement.chain_heads`)).rejects.toThrow(/permission denied/)
    await expect(asRole('placement_app', claimsOf(A.by.admin.userId), `select placement.anchor_heads()`)).rejects.toThrow(/permission denied/)
  })

  it('the reminder role can call its four functions and nothing else; it can log only for an active member of that council', async () => {
    const job = (sql: string, p: unknown[] = []) => asRole<Record<string, unknown>>('placement_reminder', null, sql, p)
    expect((await job(`select placement.reminder_councils() as id`)).map(r => r.id)).toEqual(expect.arrayContaining([A.id, B.id]))
    const dump = (await job(`select placement.reminder_council($1) as c`, [A.id]))[0].c as { members: { email: string }[]; chain: unknown[] }
    expect(dump.members.length).toBeGreaterThan(0)
    expect(Object.keys(dump).sort()).toEqual([
      'activePolicyVersion',
      'chain',
      'createdAt',
      'id',
      'members',
      'name',
      'properties',
      'propertiesVersion',
      'rulesets',
      'synthetic',
    ])
    for (const t of tables) await expect(job(`select * from placement.${t} limit 1`), t).rejects.toThrow(/permission denied/)
    await expect(
      job(`insert into placement.reminder_log (council_id, task_id, recipient, step, outcome) values ($1, 'x', $2, 'due_soon', 'sent')`, [
        A.id,
        A.by.ta_officer.userId,
      ]),
    ).rejects.toThrow(/permission denied/)
    await expect(job(`select placement.claim_reminder($1, 'x', $2, 'due_soon', true)`, [A.id, A.by.ta_officer.userId])).rejects.toThrow(/permission denied/)
    await expect(job(`select placement.anchor_heads()`)).rejects.toThrow(/permission denied/)
    await expect(job(`select placement.lock_council()`)).rejects.toThrow(/permission denied/)
    // A member of B is not a recipient for A; an unknown id is nobody.
    expect((await job(`select placement.job_claim_reminder($1, 'schema-test', $2, 'due_soon', true) as id`, [A.id, B.by.ta_officer.userId]))[0].id).toBeNull()
    expect((await job(`select placement.job_claim_reminder($1, 'schema-test', gen_random_uuid(), 'due_soon', true) as id`, [A.id]))[0].id).toBeNull()
    const id = (await job(`select placement.job_claim_reminder($1, 'schema-test', $2, 'due_soon', true) as id`, [A.id, A.by.ta_officer.userId]))[0].id
    expect(id).not.toBeNull()
    // The application role cannot call the job's functions, and its own claim is limited to its own council.
    await expect(asRole('placement_app', claimsOf(A.by.admin.userId), `select placement.reminder_council($1)`, [B.id])).rejects.toThrow(/permission denied/)
    await expect(
      asRole('placement_app', claimsOf(A.by.admin.userId), `select placement.job_claim_reminder($1, 'x', $2, 'due_soon', true)`, [
        B.id,
        B.by.ta_officer.userId,
      ]),
    ).rejects.toThrow(/permission denied/)
    await expect(
      asRole('placement_app', claimsOf(A.by.admin.userId), `select placement.claim_reminder($1, 'x', $2, 'due_soon', true)`, [B.id, B.by.ta_officer.userId]),
    ).rejects.toThrow(/row-level security/)
  })
})
