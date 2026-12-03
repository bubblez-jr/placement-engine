import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { handleApi } from '../../server/handler'
import { failedAuthCounter, retryAfter } from '../../server/limits'
import { harness, type Harness, type TestCouncil } from './harness'
import { household } from './flows'

// D.1: request limits, shared by every function instance through Postgres
// (placement.rate_limits), with low limits so they can be reached.

let h: Harness
let A: TestCouncil
let B: TestCouncil
const LOW = { memberPerMinute: 8, addressPerMinute: 12, heavyPerMinute: 3, failedAuthPerMinute: 4 }

beforeAll(async () => {
  h = await harness({ config: { rateLimits: LOW } })
  A = await h.council('A', { roles: ['ta_officer', 'team_manager', 'auditor', 'admin'] })
  B = await h.council('B', { roles: ['ta_officer'] })
})
afterAll(() => h.close())

/** A fixed clock inside one minute (`minute` minutes from now, while the test sessions are still valid), so a test never straddles two windows. */
const base = Math.floor(Date.now() / 60_000) * 60_000
function at(minute: number, second = 5) {
  return { ...h.deps, now: () => new Date(base + minute * 60_000 + second * 1000) }
}
async function call(deps: typeof h.deps, op: string, token: string | null, opts: { address?: string; method?: string; body?: unknown } = {}) {
  const method = opts.method ?? (['session', 'state', 'travel', 'my-reminders', 'verify', 'staff'].includes(op) ? 'GET' : 'POST')
  const res = await handleApi(
    new Request(`http://local/api/v1?op=${op}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        'x-forwarded-for': opts.address ?? '203.0.113.7',
        ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
      },
      body: method === 'POST' ? JSON.stringify({ input: opts.body ?? {} }) : undefined,
    }),
    deps,
  )
  return { status: res.status, retry: res.headers.get('retry-after'), body: (await res.json()) as { code?: string; message?: string } }
}

describe('request limits (phase D)', () => {
  it('a member over the per-minute limit is refused with 429 and Retry-After, and is let back in the next minute', async () => {
    const d = at(1)
    const m = A.by.auditor
    const seen: number[] = []
    for (let i = 0; i < LOW.memberPerMinute + 2; i++) seen.push((await call(d, 'session', m.token, { address: `198.51.100.${i}` })).status)
    expect(seen.slice(0, LOW.memberPerMinute).every(s => s === 200)).toBe(true)
    const over = await call(d, 'session', m.token, { address: '198.51.100.99' })
    expect(over.status).toBe(429)
    expect(over.body.code).toBe('rate_limited')
    expect(over.body.message).toMatch(/Wait a minute/)
    expect(Number(over.retry)).toBeGreaterThan(0)
    // Another member is not affected.
    expect((await call(d, 'session', A.by.admin.token, { address: '198.51.100.98' })).status).toBe(200)
    // The next minute, in.
    expect((await call(at(2), 'session', m.token, { address: '198.51.100.97' })).status).toBe(200)
  })

  it('the expensive routes have a tighter limit per member; a refused one is still counted, and nothing runs once over', async () => {
    const d = at(3)
    const m = A.by.ta_officer
    const before = (await h.owner.query(`select count(*)::int as n from placement.searches where council_id = $1`, [A.id])).rows[0].n
    const results: number[] = []
    for (let i = 0; i < LOW.heavyPerMinute + 2; i++)
      results.push((await call(d, 'search', m.token, { address: `192.0.2.${i}`, body: { household: household() } })).status)
    expect(results.slice(0, LOW.heavyPerMinute).every(s => s === 200)).toBe(true)
    expect(results.slice(LOW.heavyPerMinute).every(s => s === 429)).toBe(true)
    const after = (await h.owner.query(`select count(*)::int as n from placement.searches where council_id = $1`, [A.id])).rows[0].n
    expect(after - before).toBe(LOW.heavyPerMinute)
    // Light routes still work for that member in the same minute.
    expect((await call(d, 'session', m.token, { address: '192.0.2.200' })).status).toBe(200)
  })

  it('one address within a council: every member from it together', async () => {
    const d = at(5)
    const members = [A.by.ta_officer, A.by.team_manager, A.by.auditor, A.by.admin]
    const statuses: number[] = []
    for (let i = 0; i < LOW.addressPerMinute + 1; i++)
      statuses.push((await call(d, 'session', members[i % members.length].token, { address: '203.0.113.50' })).status)
    expect(statuses.slice(0, LOW.addressPerMinute).every(s => s === 200)).toBe(true)
    expect(statuses[LOW.addressPerMinute]).toBe(429)
    // The same address in another council has its own count; another address in this council is not affected.
    expect((await call(d, 'session', B.by.ta_officer.token, { address: '203.0.113.50' })).status).toBe(200)
    expect((await call(d, 'session', A.by.admin.token, { address: '203.0.113.51' })).status).toBe(200)
  })

  it('counts are kept per council under row-level security, and stored as fingerprints, not addresses or user ids', async () => {
    const rows = await h.owner.query<{ council_id: string; bucket: string }>(
      `select council_id, bucket from placement.rate_limits where council_id = any($1)`,
      [[A.id, B.id]],
    )
    expect(rows.rows.length).toBeGreaterThan(0)
    for (const r of rows.rows) {
      expect([A.id, B.id]).toContain(r.council_id)
      expect(r.bucket).toMatch(/^[0-9a-f]{64}$/)
    }
    const text = JSON.stringify(rows.rows)
    for (const x of ['203.0.113', A.by.ta_officer.userId]) expect(text).not.toContain(x)
  })

  it('old windows are removed as new ones are counted', async () => {
    await h.owner.query(
      `insert into placement.rate_limits (council_id, bucket, window_start, hits) values ($1, repeat('c', 64), now() - interval '3 hours', 5)`,
      [A.id],
    )
    await call(at(12), 'session', A.by.admin.token, { address: '203.0.113.60' })
    const old = await h.owner.query(
      `select count(*)::int as n from placement.rate_limits where council_id = $1 and window_start < now() - interval '2 hours'`,
      [A.id],
    )
    expect(old.rows[0].n).toBe(0)
  })

  it('fails closed: if the count cannot be taken, the request is refused and nothing runs', async () => {
    const broken = { ...h.deps, db: { connect: () => Promise.reject(new Error('database unavailable')) } as unknown as typeof h.deps.db }
    const r = await call(broken, 'session', A.by.admin.token)
    expect(r.status).toBe(500)
    expect(r.body.message).toBe('Something went wrong on the server. Nothing was saved.')
  })

  it('failed sign-ins from one address are turned away before any database work, per instance', async () => {
    const counter = failedAuthCounter(LOW.failedAuthPerMinute)
    let connects = 0
    const db = new Proxy(h.deps.db, { get: (t, k) => (k === 'connect' ? () => (connects++, t.connect()) : Reflect.get(t, k)) })
    const d = { ...h.deps, db, failedAuth: counter }
    for (let i = 0; i < LOW.failedAuthPerMinute; i++) expect((await call(d, 'session', 'a.b.c', { address: '198.18.0.1' })).status).toBe(401)
    const blocked = await call(d, 'session', A.by.admin.token, { address: '198.18.0.1' })
    expect(blocked.status).toBe(429)
    expect(connects).toBe(0)
    // Another address is not affected, and a good session from it works.
    expect((await call(d, 'session', A.by.admin.token, { address: '198.18.0.2' })).status).toBe(200)
  })

  it('Retry-After counts down to the end of the window', () => {
    expect(retryAfter(Date.UTC(2030, 0, 1, 10, 0, 5))).toBe(55)
    expect(retryAfter(Date.UTC(2030, 0, 1, 10, 0, 59))).toBe(1)
  })
})
