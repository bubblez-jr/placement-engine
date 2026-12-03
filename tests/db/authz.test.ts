import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { handleApi } from '../../server/handler'
import { CRON_OPS, ROUTES, routeFor, type RouteName } from '../../server/routes'
import { harness, makeKeys, signToken, type ApiReply, type Harness, type TestCouncil } from './harness'
import { decided, household, search } from './flows'

// D.1: authorisation over every route the API has, from the route table
// itself, so a route added to server/routes.ts is attacked here without
// anyone remembering to add it. Every way in without a good session is
// refused the same way on every route, reveals nothing, and changes nothing.
// The scheduled jobs take only their own secret, and that secret opens
// nothing else. The database's own functions are checked as the roles that
// can call them.
//
// Elsewhere: each role against each route (tests/db/routes.test.ts), another
// council's ids on every route (tests/db/separation.test.ts), the token cases
// in detail (tests/db/tokens.test.ts), the limits (tests/db/limits.test.ts).

let h: Harness
let A: TestCouncil
let B: TestCouncil

beforeAll(async () => {
  h = await harness()
  A = await h.council('A')
  B = await h.council('B', { roles: ['ta_officer', 'admin'] })
  const s = await search(h, A.by.ta_officer, household())
  await decided(h, A.by.ta_officer, s.search, s.search.recommendedId)
})
afterAll(() => h.close())

const snapshotOf = async (councilId: string) =>
  (
    await h.owner.query(
      `select (select revision from placement.councils where id = $1) as revision,
              (select seq from placement.chain_heads where council_id = $1) as head,
              (select count(*)::int from placement.searches where council_id = $1) as searches,
              (select count(*)::int from placement.members where council_id = $1) as members,
              (select count(*)::int from placement.reminder_log where council_id = $1) as reminders,
              (select coalesce(sum(requests), 0)::int from placement.travel_usage where council_id = $1) as travel,
              (select md5(coalesce(string_agg(id || body::text, '|' order by id), '')) from placement.properties where council_id = $1) as properties`,
      [councilId],
    )
  ).rows[0]

const leaks = (r: ApiReply) =>
  [A.marker, B.marker, A.id, B.id, A.by.admin.userId, A.by.ta_officer.userId]
    .filter(x => r.text.includes(x))
    .concat(/at .*\.ts:\d+|stack|select |placement\./i.test(r.text) ? ['internals'] : [])

type Case = { name: string; token: () => Promise<string | null>; status: number; code: string; headers?: Record<string, string> }

describe('every route refuses every way in without a good session', () => {
  const CASES: Case[] = [
    { name: 'no token', token: async () => null, status: 401, code: 'no_token' },
    { name: 'not a token', token: async () => 'Basic abc', status: 401, code: 'no_token' },
    { name: 'the cron secret as a session', token: async () => 'test-cron-secret', status: 401, code: 'no_token' },
    {
      name: 'expired',
      token: () => signToken(h.keys, { sub: A.by.admin.userId }, { expiresIn: Math.floor(Date.now() / 1000) - 60 }),
      status: 401,
      code: 'expired',
    },
    {
      name: 'forged (signed with another key under the project’s key id)',
      token: async () => signToken(await makeKeys(h.keys.kid), { sub: A.by.admin.userId }),
      status: 401,
      code: 'invalid_token',
    },
    {
      name: 'another issuer',
      token: () => signToken(h.keys, { sub: A.by.admin.userId }, { issuer: 'https://other.supabase.co/auth/v1' }),
      status: 401,
      code: 'invalid_token',
    },
    { name: 'password only (aal1)', token: () => signToken(h.keys, { sub: A.by.admin.userId, aal: 'aal1' }), status: 401, code: 'mfa_required' },
    { name: 'a real sign-in that is not a member anywhere', token: () => signToken(h.keys, { sub: randomUUID() }), status: 403, code: 'not_member' },
  ]

  for (const c of CASES)
    it(`${c.name}: refused on every route, nothing revealed, nothing changed`, async () => {
      const before = await snapshotOf(A.id)
      const token = await c.token()
      let n = 0
      for (const op of Object.keys(ROUTES) as RouteName[]) {
        // A body that would do something if it got through: every write route is sent something plausible.
        const r = await h.call(
          op,
          null,
          { seq: 1, taskId: 'x', propertyId: 'P01', text: 'id\nP01', mode: 'add', household: household() },
          {
            headers: token ? { authorization: token.startsWith('Basic') ? token : `Bearer ${token}` } : {},
          },
        )
        expect(r.status, `${op} (${c.name}): ${r.text}`).toBe(c.status)
        expect(r.body.code, op).toBe(c.code)
        expect(leaks(r), op).toEqual([])
        n++
      }
      expect(n).toBe(Object.keys(ROUTES).length)
      expect(await snapshotOf(A.id)).toEqual(before)
    })

  it('a deactivated member is refused on every route; so is a member switched off between two requests', async () => {
    const off = await h.member(A.id, 'admin', { active: false })
    const later = await h.member(A.id, 'head_of_service')
    expect((await h.call('session', later.token)).status).toBe(200)
    await h.owner.query(`update placement.members set active = false where user_id = $1`, [later.userId])
    const before = await snapshotOf(A.id)
    for (const op of Object.keys(ROUTES) as RouteName[])
      for (const m of [off, later]) {
        const r = await h.call(op, m.token, {})
        expect(r.status, `${op}: ${r.text}`).toBe(403)
        expect(r.body.code).toBe('not_member')
        expect(leaks(r)).toEqual([])
      }
    expect(await snapshotOf(A.id)).toEqual(before)
  })

  it('a member of council B, signed in properly, never reaches council A (B’s own state only)', async () => {
    const r = await h.call('state', B.by.admin.token)
    expect(r.status).toBe(200)
    expect(r.text).not.toContain(A.marker)
    expect(r.text).not.toContain(A.id)
  })

  it('only names in the route table and the two scheduled jobs are operations; anything else is unknown', async () => {
    for (const op of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'Anchor', 'anchor ', 'STATE', 'state/../staff', '', 'tamper', 'reset']) {
      expect(routeFor(op), op).toBeNull()
      if ((CRON_OPS as readonly string[]).includes(op)) continue
      const r = await h.call(op, A.by.admin.token, {}, { method: 'GET' })
      expect(r.status, `"${op}"`).toBe(404)
    }
    for (const op of CRON_OPS) expect(Object.keys(ROUTES)).not.toContain(op)
  })
})

describe('what every answer carries', () => {
  it('never cached, never sniffed, never framed; success, refusal and unknown route alike', async () => {
    const reqs = [
      new Request('http://local/api/v1?op=state', { headers: { authorization: `Bearer ${A.by.auditor.token}` } }),
      new Request('http://local/api/v1?op=state'),
      new Request('http://local/api/v1?op=nope'),
      new Request('http://local/api/v1?op=anchor'),
    ]
    for (const req of reqs) {
      const res = await handleApi(req, h.deps)
      expect(res.headers.get('cache-control'), req.url).toBe('no-store')
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'")
      expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
    }
    const off = await handleApi(new Request('http://local/api/v1?op=state'), { missing: ['DATABASE_URL'] })
    expect(off.headers.get('cache-control')).toBe('no-store')
  })
})

describe('the scheduled jobs: their own secret, and nothing else', () => {
  const cron = (op: string, authorization: string | null, method: 'GET' | 'POST' = 'GET') =>
    h.call(op, null, {}, { method, headers: authorization === null ? {} : { authorization } })

  it('each job refuses no secret, a wrong one, a near miss, a member’s session and the wrong method', async () => {
    for (const op of CRON_OPS) {
      const before = await h.owner.query(`select count(*)::int as n from placement.chain_anchors`)
      for (const auth of [null, 'Bearer ', 'Bearer wrong', 'bearer test-cron-secret', 'Bearer test-cron-secretX', 'test-cron-secret']) {
        const r = await cron(op, auth)
        expect(r.status, `${op} with ${JSON.stringify(auth)}`).toBe(401)
        expect(r.body.code).toBe('invalid_token')
      }
      expect((await cron(op, `Bearer ${A.by.admin.token}`)).status, `${op} with a member's session`).toBe(401)
      expect((await cron(op, 'Bearer test-cron-secret', 'POST')).status, `${op} by POST`).toBe(405)
      expect((await h.owner.query(`select count(*)::int as n from placement.chain_anchors`)).rows[0].n, op).toBe(before.rows[0].n)
    }
  })

  it('with no secret configured, the jobs refuse everyone, even an empty secret', async () => {
    const deps = { ...h.deps, config: { ...h.deps.config, cronSecret: null } }
    for (const op of CRON_OPS)
      for (const auth of ['Bearer ', 'Bearer null', 'Bearer undefined']) {
        const res = await handleApi(new Request(`http://local/api/v1?op=${op}`, { headers: { authorization: auth } }), deps)
        expect(res.status, `${op} ${auth}`).toBe(401)
      }
  })

  it('the cron secret opens no member route', async () => {
    for (const op of Object.keys(ROUTES)) {
      const r = await h.call(op, null, {}, { headers: { authorization: 'Bearer test-cron-secret' } })
      expect(r.status, op).toBe(401)
      expect(r.body.code).toBe('no_token')
    }
  })

  it('what each job answers: counts, record numbers and hashes; never an address, a name or a case detail', async () => {
    const a = await cron('anchor', 'Bearer test-cron-secret')
    expect(a.status, a.text).toBe(200)
    expect(Object.keys(a.body).sort()).toEqual(['anchored', 'anchors', 'emailed', 'ok'])
    for (const x of a.body.anchors as Record<string, unknown>[]) expect(Object.keys(x).sort()).toEqual(['anchoredAt', 'councilId', 'line', 'rowHash', 'seq'])
    const r = await cron('reminders', 'Bearer test-cron-secret')
    expect(r.status, r.text).toBe(200)
    for (const res of [a, r]) {
      expect(res.text).not.toContain(A.marker)
      expect(res.text).not.toContain('@example.test')
    }
  })
})

/** Run SQL as a role, with claims, in a transaction that is rolled back. */
async function asRole<T>(role: string, claims: Record<string, unknown> | null, sql: string, params: unknown[] = []): Promise<T[]> {
  const c = await h.superuser.connect()
  try {
    await c.query('begin')
    await c.query(`set local role ${role}`)
    if (claims) await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)])
    return (await c.query(sql, params)).rows as T[]
  } finally {
    await c.query('rollback').catch(() => undefined)
    c.release()
  }
}
const claimsOf = (userId: string, aal = 'aal2') => ({ sub: userId, role: 'authenticated', aal })

describe('the database’s own functions', () => {
  /** Who may call each function in the schema. A new function must be added here, deliberately. Trigger functions: nobody. */
  const EXECUTE: Record<string, string[]> = {
    'anchor_heads()': ['placement_anchor'],
    'anchor_now()': ['placement_anchor'],
    'chain_insert()': [],
    'chain_scope()': ['placement_app'],
    'claim_reminder(uuid,text,uuid,text,boolean)': ['placement_app'],
    'claims()': ['placement_app'],
    'council_created()': [],
    'current_council()': ['placement_app'],
    'job_claim_reminder(uuid,text,uuid,text,boolean)': ['placement_reminder'],
    'job_record_reminder(uuid,bigint,text,text,text)': ['placement_reminder'],
    'lock_council()': ['placement_app'],
    'member_role()': ['placement_app'],
    'rate_take(text[],integer[],integer,timestamp with time zone)': ['placement_app'],
    'record_reminder(uuid,bigint,text,text,text)': ['placement_app'],
    'refuse_change()': [],
    'reminder_council(uuid)': ['placement_reminder'],
    'reminder_councils()': ['placement_reminder'],
    'search_ord()': [],
  }
  const ROLES = ['placement_app', 'placement_anchor', 'placement_reminder', 'placement_api', 'anon', 'authenticated', 'service_role', 'public_probe']

  const functions = async () =>
    (
      await h.owner.query<{ sig: string; definer: boolean; config: string[] | null; oid: number }>(
        `select p.oid, p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as sig, p.prosecdef as definer, p.proconfig as config
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'placement' order by 2`,
      )
    ).rows.map(r => ({
      ...r,
      sig: r.sig.replace(/\b[a-z_]+ (uuid|text|boolean|bigint|integer|timestamp with time zone|integer\[\]|text\[\])/g, '$1').replace(/, /g, ','),
    }))

  it('every function is known here, and pins its search path (security definer or not)', async () => {
    const fs = await functions()
    expect(fs.map(f => f.sig).sort()).toEqual(Object.keys(EXECUTE).sort())
    for (const f of fs) expect(f.config ?? [], f.sig).toContain('search_path=""')
  })

  it('each function can be called by exactly the roles listed, and by nobody through PUBLIC', async () => {
    await h.superuser.query(
      `do $$ begin if not exists (select 1 from pg_roles where rolname = 'public_probe') then create role public_probe nologin; end if; end $$`,
    )
    for (const f of await functions())
      for (const role of ROLES) {
        const r = await h.owner.query<{ ok: boolean }>(`select has_function_privilege($1, $2::oid, 'EXECUTE') as ok`, [role, f.oid])
        expect(r.rows[0].ok, `${role} on ${f.sig}`).toBe(EXECUTE[f.sig].includes(role))
      }
  })

  it('the lock and the council lookup are for active members with two-step verification only, and only their own council', async () => {
    const off = await h.member(A.id, 'ta_officer', { active: false })
    for (const claims of [null, claimsOf(randomUUID()), claimsOf(off.userId), claimsOf(A.by.admin.userId, 'aal1'), { sub: 'not-a-uuid' }]) {
      expect(
        (await asRole<{ c: string | null }>('placement_app', claims, `select placement.current_council() as c`).catch(() => [{ c: null }]))[0].c,
      ).toBeNull()
      await expect(asRole('placement_app', claims, `select placement.lock_council()`)).rejects.toThrow(/not_a_member|invalid input syntax/)
    }
    const r = await asRole<{ c: string }>('placement_app', claimsOf(A.by.admin.userId), `select placement.lock_council() as c`)
    expect(r[0].c).toBe(A.id)
  })

  it('the request count only ever counts for the caller’s own council, and counts nothing for a non-member', async () => {
    const take = (claims: Record<string, unknown> | null) =>
      asRole<{ over: number; rows: string }>(
        'placement_app',
        claims,
        `with t as (select placement.rate_take(array['member:probe'], array[1], 60, now()) as over)
         select t.over, (select string_agg(distinct council_id::text, ',') from placement.rate_limits) as rows from t`,
      )
    expect(await take(null)).toEqual([{ over: 0, rows: null }])
    expect(await take(claimsOf(randomUUID()))).toEqual([{ over: 0, rows: null }])
    const mine = await take(claimsOf(A.by.ta_officer.userId))
    expect(mine[0].rows).toBe(A.id)
    // Bad arguments are refused, not stretched.
    await expect(asRole('placement_app', claimsOf(A.by.ta_officer.userId), `select placement.rate_take(array['a','b'], array[1], 60, now())`)).rejects.toThrow(
      /bad arguments/,
    )
    await expect(asRole('placement_app', claimsOf(A.by.ta_officer.userId), `select placement.rate_take(array['a'], array[1], 0, now())`)).rejects.toThrow(
      /bad arguments/,
    )
    // What is stored is a fingerprint of the bucket, never the user id or address itself.
    const stored = await h.owner.query(`select bucket from placement.rate_limits`)
    for (const row of stored.rows) expect(row.bucket).toMatch(/^[0-9a-f]{64}$/)
  })

  it('the anchor role: anchors and hands back hashes, reads nothing, writes nothing else', async () => {
    const rows = await asRole<Record<string, unknown>>('placement_anchor', null, `select * from placement.anchor_now()`)
    expect(rows.length).toBeGreaterThanOrEqual(2)
    expect(Object.keys(rows[0]).sort()).toEqual(['anchor_email', 'anchored_at', 'council_id', 'council_name', 'row_hash', 'seq'])
    for (const sql of [
      `select * from placement.chain_records limit 1`,
      `select * from placement.members limit 1`,
      `select placement.reminder_council(gen_random_uuid())`,
      `select placement.lock_council()`,
      `insert into placement.chain_anchors (council_id, seq, row_hash) values (gen_random_uuid(), 1, repeat('0', 64))`,
      `update placement.councils set anchor_email = 'x@y.z'`,
    ])
      await expect(asRole('placement_anchor', null, sql), sql).rejects.toThrow(/permission denied/)
  })

  it('the reminder job’s functions: a recipient must be an active member of that council; a record changes only a row being sent, to a known outcome', async () => {
    const job = <T>(sql: string, p: unknown[] = []) => asRole<T>('placement_reminder', null, sql, p)
    const off = await h.member(A.id, 'ta_officer', { active: false })
    expect(
      (await job<{ id: string | null }>(`select placement.job_claim_reminder($1, 'authz', $2, 'due_soon', true) as id`, [A.id, off.userId]))[0].id,
    ).toBeNull()
    expect(
      (await job<{ id: string | null }>(`select placement.job_claim_reminder($1, 'authz', $2, 'due_soon', true) as id`, [B.id, A.by.ta_officer.userId]))[0].id,
    ).toBeNull()
    expect((await job<{ c: unknown }>(`select placement.reminder_council(gen_random_uuid()) as c`))[0].c).toBeNull()
    // A row already sent cannot be changed by the job, and an outcome must be one of the four.
    const sent = await h.owner.query<{ id: string }>(
      `insert into placement.reminder_log (council_id, task_id, recipient, step, outcome) values ($1, 'authz-sent', $2, 'due_soon', 'sent') returning id`,
      [A.id, A.by.ta_officer.userId],
    )
    const id = sent.rows[0].id
    await job(`select placement.job_record_reminder($1, $2, 'failed', 'x', null)`, [A.id, id])
    const pend = await h.owner.query<{ id: string }>(
      `insert into placement.reminder_log (council_id, task_id, recipient, step, outcome) values ($1, 'authz-pending', $2, 'due_soon', 'pending') returning id`,
      [A.id, A.by.ta_officer.userId],
    )
    await job(`select placement.job_record_reminder($1, $2, 'deleted', null, null)`, [A.id, pend.rows[0].id])
    const after = await h.owner.query(`select task_id, outcome from placement.reminder_log where id in ($1, $2) order by task_id`, [id, pend.rows[0].id])
    expect(after.rows).toEqual([
      { task_id: 'authz-pending', outcome: 'pending' },
      { task_id: 'authz-sent', outcome: 'sent' },
    ])
  })
})
