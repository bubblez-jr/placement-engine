import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GRANTS, ROLES } from '../../src/engine/permissions'
import type { StaffRole } from '../../src/engine/types'
import { handleApi } from '../../server/handler'
import { ROUTES, routeFor, type RouteName } from '../../server/routes'
import { supabaseStaffAdmin } from '../../server/staff'
import { harness, type Harness, type TestCouncil } from './harness'
import { decide, decided, household, moveIn, search, stateOf, today } from './flows'

// The route table, the permission matrix through the API, commands built on
// stale screens, and staff administration.

let h: Harness
let A: TestCouncil
beforeAll(async () => {
  h = await harness()
  A = await h.council('A')
})
afterAll(() => h.close())

/** POST routes that carry a body but change nothing (a file to read or preview): they take no lock. */
const READ_ONLY_POSTS = ['import-household', 'import-preview', 'supplier-preview']

describe('the route table', () => {
  it('has no route for the demo-only actions: in hosted mode they do not exist', () => {
    for (const [op, r] of Object.entries(ROUTES)) {
      expect(r.permission, op).not.toBe('run_tamper_demo')
      expect(r.permission, op).not.toBe('reset_demo')
      expect(op).not.toMatch(/tamper|reset/)
    }
    expect(routeFor('tamper')).toBeNull()
    expect(routeFor('reset')).toBeNull()
    expect(routeFor('__proto__')).toBeNull()
    expect(routeFor('constructor')).toBeNull()
  })

  it('every write route takes the council lock; reads never write', () => {
    for (const [op, r] of Object.entries(ROUTES)) expect(r.write, op).toBe(r.method === 'POST' && !READ_ONLY_POSTS.includes(op))
  })

  it('answers 503 for every route when hosted mode is not configured, and reads nothing', async () => {
    for (const op of [...Object.keys(ROUTES), 'anchor']) {
      const res = await handleApi(new Request(`http://local/api/v1?op=${op}`, { method: 'POST', headers: { authorization: `Bearer ${A.by.admin.token}` } }), {
        missing: ['DATABASE_URL'],
      })
      expect(res.status, op).toBe(503)
      expect((await res.json()).code).toBe('not_configured')
    }
  })

  it('refuses unknown routes, the wrong method, bodies that are too large or not JSON', async () => {
    expect((await h.call('nope', A.by.admin.token)).status).toBe(404)
    expect((await h.call('decide', A.by.admin.token, {}, { method: 'GET' })).status).toBe(405)
    expect((await h.call('state', A.by.admin.token, {}, { method: 'POST' })).status).toBe(405)
    const big = await handleApi(
      new Request('http://local/api/v1?op=search', {
        method: 'POST',
        headers: { authorization: `Bearer ${A.by.ta_officer.token}` },
        body: 'x'.repeat(4_100_000),
      }),
      h.deps,
    )
    expect(big.status).toBe(413)
    // No Content-Length (or a false one): the body is read a piece at a time and abandoned once it passes the limit.
    let pulled = 0
    const streamed = await handleApi(
      new Request('http://local/api/v1?op=search', {
        method: 'POST',
        headers: { authorization: `Bearer ${A.by.ta_officer.token}` },
        body: new ReadableStream({
          pull(c) {
            pulled++
            if (pulled > 1_000) c.close()
            else c.enqueue(new TextEncoder().encode('x'.repeat(100_000)))
          },
        }),
        duplex: 'half',
      } as RequestInit),
      h.deps,
    )
    expect(streamed.status).toBe(413)
    expect(pulled).toBeLessThan(50)
    const junk = await handleApi(
      new Request('http://local/api/v1?op=search', { method: 'POST', headers: { authorization: `Bearer ${A.by.ta_officer.token}` }, body: '{nope' }),
      h.deps,
    )
    expect(junk.status).toBe(400)
  })

  it('logs only the route, status, an outcome code and the time taken', async () => {
    const lines: Record<string, unknown>[] = []
    const deps = { ...h.deps, log: (event: string, fields: Record<string, unknown>) => lines.push({ event, ...fields }) }
    await handleApi(new Request('http://local/api/v1?op=state', { headers: { authorization: `Bearer ${A.by.ta_officer.token}` } }), deps)
    await handleApi(new Request('http://local/api/v1?op=state'), deps)
    for (const l of lines) expect(Object.keys(l).sort()).toEqual(['code', 'event', 'ms', 'op', 'status'])
    expect(JSON.stringify(lines)).not.toContain(A.marker)
  })
})

describe('every route as each role: the permission matrix through the API', () => {
  const READS: RouteName[] = ['session', 'state']
  it('is enforced before anything is loaded; permitted roles get past it (to the input checks)', async () => {
    let checked = 0
    for (const [op, r] of Object.entries(ROUTES) as [RouteName, (typeof ROUTES)[RouteName]][]) {
      for (const role of ROLES as StaffRole[]) {
        const res = await h.call(op, A.by[role].token, {})
        const allowed = r.permission === null || GRANTS[role].has(r.permission)
        if (allowed) expect(res.status, `${op} as ${role}: ${res.text.slice(0, 200)}`).not.toBe(403)
        else {
          expect(res.status, `${op} as ${role}`).toBe(403)
          expect(res.body.code).toBe('forbidden')
        }
        expect(res.status, `${op} as ${role}: ${res.text.slice(0, 200)}`).not.toBe(500)
        if (READS.includes(op)) expect(res.status).toBe(200)
        checked++
      }
    }
    expect(checked).toBe(Object.keys(ROUTES).length * ROLES.length)
  })

  it('context rules hold on the server: nobody approves their own decision', async () => {
    const s = await search(h, A.by.team_manager, household())
    const other = s.search.candidates.find(c => c.eligible && c.propertyId !== s.search.recommendedId)!
    const d = await decided(h, A.by.team_manager, s.search, other.propertyId)
    const own = await h.call('approval', A.by.team_manager.token, { seq: d.seq, input: { outcome: 'approved', reason: 'Approving my own override.' } })
    expect(own.status).toBe(403)
    expect(own.body.message).toBe('Nobody can approve their own decision.')
    const ok = await h.call('approval', A.by.head_of_service.token, {
      seq: d.seq,
      input: { outcome: 'approved', reason: 'Agreed: the household’s reasons stand.' },
    })
    expect(ok.status, ok.text).toBe(200)
  })

  it('a decision names the signed-in person from the membership table, whatever the body says', async () => {
    const s = await search(h, A.by.ta_officer, household())
    const r = await h.call('decide', A.by.ta_officer.token, {
      searchId: s.id,
      input: {
        outcome: 'accepted',
        chosenPropertyId: s.search.recommendedId,
        reasonText: '',
        startDate: s.search.household.needFrom,
        confirmedFullListReviewed: true,
        decidedBy: { userId: A.by.head_of_service.userId, name: 'Someone else', role: 'head_of_service' },
      },
      review: { resultsOpenedAt: new Date().toISOString(), propertiesOpened: [], comparisonOpened: false },
      user: { id: A.by.admin.userId, role: 'admin' },
    })
    expect(r.status, r.text).toBe(200)
    const rec = stateOf(r).chain.find(x => x.seq === (r.body.result as { seq: number }).seq)!
    expect((rec.snapshot as { decision: { decidedBy: { userId: string; name: string } } }).decision.decidedBy).toMatchObject({
      userId: A.by.ta_officer.userId,
      name: A.by.ta_officer.name,
    })
  })

  it('an imported household names the officer signed in as the importer, not who the browser said', async () => {
    const hh = household({
      importedFrom: {
        format: 'placement-household/1',
        importedBy: { userId: 'u-forged', name: 'Forged Name', role: 'head_of_service', roleLabel: 'x' },
        importedAt: '2099-01-01T00:00:00.000Z',
      },
    })
    const s = await search(h, A.by.ta_officer, hh)
    expect(s.search.household.importedFrom!.importedBy.userId).toBe(A.by.ta_officer.userId)
    expect(Date.parse(s.search.household.importedFrom!.importedAt)).toBeLessThanOrEqual(Date.now())
  })
})

describe('B.5 commands built on a stale screen are refused cleanly', () => {
  it('a decision after someone else took the room: the plain message, marked stale', async () => {
    const a = await search(h, A.by.ta_officer, household())
    const b = await search(h, A.by.officer2, household())
    const target = a.search.recommendedId!
    await h.owner.query(`update placement.properties set body = (body::jsonb - 'units')::json where council_id = $1 and id = $2`, [A.id, target])
    expect((await decide(h, A.by.ta_officer, a.search, target)).status).toBe(200)
    const late = await decide(h, A.by.officer2, b.search, target, undefined, b.revision)
    expect(late.status).toBe(409)
    expect(late.body).toMatchObject({ code: 'taken', stale: true })
  })

  it('the same placement step twice, a task done twice, and a step on a cancelled placement', async () => {
    const s = await search(h, A.by.ta_officer, household())
    const d = await decided(h, A.by.ta_officer, s.search, s.search.recommendedId)
    const basis = (stateOf(await h.call('state', A.by.ta_officer.token)) && (await h.call('state', A.by.ta_officer.token)).body.state) as { revision: number }
    const confirm = { action: 'confirm_provider', contactName: 'Front desk', providerReference: 'REF-STALE-1' }
    expect((await h.call('transition', A.by.ta_officer.token, { seq: d.seq, input: confirm }, { basis: basis.revision })).status).toBe(200)
    const twice = await h.call('transition', A.by.officer2.token, { seq: d.seq, input: confirm }, { basis: basis.revision })
    expect(twice.status).toBe(422)
    expect(twice.body.stale).toBe(true)
    // Cancelled by one officer; the other's screen still offers the next step.
    const before = ((await h.call('state', A.by.officer2.token)).body.state as { revision: number }).revision
    expect(
      (
        await h.call('transition', A.by.ta_officer.token, {
          seq: d.seq,
          input: { action: 'cancel', reason: 'The household found somewhere to stay with family.' },
        })
      ).status,
    ).toBe(200)
    const offer = await h.call('transition', A.by.officer2.token, { seq: d.seq, input: { action: 'offer', method: 'phone' } }, { basis: before })
    expect([400, 422]).toContain(offer.status)
    expect(offer.body.stale).toBe(true)
    const extend = await h.call('extend', A.by.officer2.token, { seq: d.seq, input: { newEnd: '2027-12-01', reason: 'Needs longer.' } }, { basis: before })
    expect([400, 422]).toContain(extend.status)
    expect(extend.body.stale).toBe(true)
  })

  it('a task completed by someone else meanwhile', async () => {
    const st = stateOf(await h.call('state', A.by.compliance_officer.token))
    const rev = ((await h.call('state', A.by.compliance_officer.token)).body.state as { revision: number }).revision
    const { tasksFrom } = await import('../../src/audit/records')
    const { activeRulesetOf } = await import('../../src/store/data')
    const task = tasksFrom(st.chain, st.properties, activeRulesetOf(st), new Date().toISOString()).find(t => t.status === 'open' && t.id.startsWith('cert:'))!
    const input = { taskId: task.id, input: { evidence: 'New certificate received from the supplier.', reference: 'GAS-2026-1' } }
    expect((await h.call('task-complete', A.by.compliance_officer.token, input, { basis: rev })).status).toBe(200)
    const again = await h.call('task-complete', A.by.team_manager.token, input, { basis: rev })
    expect(again.status).toBe(400)
    expect(again.body).toMatchObject({ code: 'refused', stale: true, message: 'This task is already done.' })
  })

  it('a policy change made from a version someone has since replaced', async () => {
    const st = stateOf(await h.call('state', A.by.head_of_service.token))
    const draft = st.rulesets[st.rulesets.length - 1]
    const note = 'Weights reviewed with the equality lead; no group is disadvantaged by this change.'
    const first = await h.call('publish-policy', A.by.head_of_service.token, { draft: { ...draft, costTieBreakBand: 4 }, equalityNote: note })
    expect(first.status, first.text).toBe(200)
    const second = await h.call('publish-policy', A.by.admin.token, { draft: { ...draft, costTieBreakBand: 2 }, equalityNote: note })
    expect(second.status).toBe(409)
    expect(second.body.code).toBe('stale')
    expect(stateOf(await h.call('state', A.by.admin.token)).rulesets.at(-1)!.costTieBreakBand).toBe(4)
  })

  it('a decision on a search someone else already decided', async () => {
    const s = await search(h, A.by.ta_officer, household())
    expect((await decide(h, A.by.ta_officer, s.search, s.search.recommendedId)).status).toBe(200)
    const again = await decide(h, A.by.officer2, s.search, s.search.recommendedId, undefined, s.revision)
    expect(again.status).toBe(400)
    expect(again.body.message).toMatch(/already sealed/)
    expect(again.body.stale).toBe(true)
  })
})

describe('staff administration', () => {
  it('an administrator invites, changes a role, deactivates and reactivates; each change is sealed', async () => {
    const inv = await h.call('staff-invite', A.by.admin.token, {
      email: 'New.Officer@Council.example',
      name: 'New Officer',
      role: 'ta_officer',
      team: 'Placements',
    })
    expect(inv.status, inv.text).toBe(200)
    expect(h.invited).toContain('new.officer@council.example')
    const userId = (inv.body.result as { userId: string }).userId
    const dup = await h.call('staff-invite', A.by.admin.token, { email: 'new.officer@council.example', name: 'Again', role: 'ta_officer' })
    expect(dup.status).toBe(409)
    const role = await h.call('staff-update', A.by.admin.token, { userId, role: 'team_manager' })
    expect(role.status, role.text).toBe(200)
    const off = await h.call('staff-update', A.by.admin.token, { userId, active: false })
    expect(off.status).toBe(200)
    const st = stateOf(off)
    expect(st.staff!.some(s => s.id === userId)).toBe(false)
    const events = st.chain.map(r => r.snapshot).filter(p => p.schema === 'placement-event/1' && p.event.type === 'staff_changed')
    expect(events.map(e => (e as { event: { change: string } }).event.change).slice(-3)).toEqual(['invited', 'role_changed', 'deactivated'])
    expect(JSON.stringify(events)).not.toContain('council.example')
    const back = await h.call('staff-update', A.by.admin.token, { userId, active: true })
    expect(back.status).toBe(200)
    const list = await h.call('staff', A.by.admin.token)
    expect(
      (list.body.result as { members: { userId: string; role: string; active: boolean; email: string }[] }).members.find(m => m.userId === userId),
    ).toMatchObject({
      role: 'team_manager',
      active: true,
      email: 'new.officer@council.example',
    })
  })

  it('a deactivated member is refused on their very next request; a role change takes effect at once', async () => {
    const m = await h.member(A.id, 'ta_officer')
    expect((await h.call('search', m.token, { household: household() })).status).toBe(200)
    expect((await h.call('staff-update', A.by.admin.token, { userId: m.userId, role: 'auditor' })).status).toBe(200)
    expect((await h.call('search', m.token, { household: household() })).status).toBe(403)
    expect((await h.call('staff-update', A.by.admin.token, { userId: m.userId, active: false })).status).toBe(200)
    expect((await h.call('state', m.token)).status).toBe(403)
  })

  it('nobody changes their own access, and only administrators manage staff', async () => {
    expect((await h.call('staff-update', A.by.admin.token, { userId: A.by.admin.userId, active: false })).status).toBe(400)
    expect((await h.call('staff-invite', A.by.head_of_service.token, { email: 'x@y.example', name: 'X', role: 'admin' })).status).toBe(403)
    expect((await h.call('staff', A.by.team_manager.token)).status).toBe(403)
  })

  it('without the service key, invitations are refused and nothing is saved', async () => {
    const deps = { ...h.deps, staffAdmin: supabaseStaffAdmin({ supabaseUrl: 'http://127.0.0.1:1', serviceRoleKey: null }) }
    const before = ((await h.call('state', A.by.admin.token)).body.state as { revision: number }).revision
    const res = await handleApi(
      new Request('http://local/api/v1?op=staff-invite', {
        method: 'POST',
        headers: { authorization: `Bearer ${A.by.admin.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: { email: 'later@council.example', name: 'Later', role: 'ta_officer' } }),
      }),
      deps,
    )
    expect(res.status).toBe(502)
    expect((await res.json()).message).toMatch(/not switched on/)
    expect(((await h.call('state', A.by.admin.token)).body.state as { revision: number }).revision).toBe(before)
  })

  it('the invitation request to Supabase Auth: the admin endpoint, the service key, the email', async () => {
    const seen: { url: string; init: RequestInit }[] = []
    const fake = (status: number, body: unknown): typeof fetch =>
      (async (url: string, init: RequestInit) => {
        seen.push({ url, init })
        return new Response(JSON.stringify(body), { status })
      }) as unknown as typeof fetch
    const admin = supabaseStaffAdmin({
      supabaseUrl: 'https://abc.supabase.co',
      serviceRoleKey: 'service-key',
      fetch: fake(200, { id: 'AB0E6B37-1F0C-4C4B-9E5A-3B1F1A2D9C10' }),
    })
    expect(await admin.invite('a@b.example')).toBe('ab0e6b37-1f0c-4c4b-9e5a-3b1f1a2d9c10')
    expect(seen[0].url).toBe('https://abc.supabase.co/auth/v1/invite')
    expect(seen[0].init.headers).toMatchObject({ apikey: 'service-key', Authorization: 'Bearer service-key' })
    expect(JSON.parse(String(seen[0].init.body))).toEqual({ email: 'a@b.example' })
    await expect(
      supabaseStaffAdmin({ supabaseUrl: 'https://x', serviceRoleKey: 'k', fetch: fake(422, { msg: 'exists' }) }).invite('a@b.example'),
    ).rejects.toThrow(/already has a sign-in/)
    await expect(supabaseStaffAdmin({ supabaseUrl: 'https://x', serviceRoleKey: 'k', fetch: fake(200, {}) }).invite('a@b.example')).rejects.toThrow(
      /could not be sent/,
    )
  })
})

describe('placements through the API', () => {
  it('a full journey: search, decide, move in, move out', async () => {
    const s = await search(h, A.by.ooh_officer, household({ needFrom: today() }))
    const d = await decided(h, A.by.ooh_officer, s.search, s.search.recommendedId, today())
    await moveIn(h, A.by.ooh_officer, d.seq, today())
    const out = await h.call('transition', A.by.ooh_officer.token, {
      seq: d.seq,
      input: { action: 'move_out', movedOutOn: today(), reason: 'Moved to a private rented home.', destination: 'settled_home' },
    })
    expect(out.status, out.text).toBe(200)
  })
})
