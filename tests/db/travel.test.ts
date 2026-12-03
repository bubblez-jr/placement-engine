import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { handleApi, type Deps } from '../../server/handler'
import { serverTravel } from '../../server/travel'
import type { SearchResult } from '../../src/engine/types'
import { harness, type Harness, type Member, type TestCouncil } from './harness'
import type { SyncPage } from '../../src/hosted/sync'
import { household } from './flows'

// C.2: in hosted mode TravelTime is called from the server, behind sign-in,
// with a daily cap per council recorded in travel_usage. TravelTime itself is
// a stand-in here (no network); it answers every journey with 20 minutes.

let h: Harness
let A: TestCouncil
let B: TestCouncil
const vendorCalls: string[] = []

/** A stand-in for TravelTime's time-filter endpoint: every journey 20 minutes, 4 km. */
const standIn: typeof fetch = async (input, init) => {
  vendorCalls.push(String(input))
  const req = JSON.parse(String(init?.body)) as { arrival_searches: { id: string; departure_location_ids: string[] }[] }
  return new Response(
    JSON.stringify({
      results: req.arrival_searches.map(s => ({
        search_id: s.id,
        locations: s.departure_location_ids.map(id => ({ id, properties: [{ travel_time: 1200, distance: 4000 }] })),
        unreachable: [],
      })),
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )
}

const ENV = { TRAVELTIME_APP_ID: 'test-app', TRAVELTIME_API_KEY: 'test-key', TRAVELTIME_DAILY_CAP_PER_COUNCIL: '2' }
let deps: Deps

async function call(op: string, m: Member, input: Record<string, unknown> = {}, method: 'GET' | 'POST' = 'POST') {
  const res = await handleApi(
    new Request(`http://local/api/v1?op=${op}`, {
      method,
      headers: { authorization: `Bearer ${m.token}`, 'content-type': 'application/json' },
      body: method === 'POST' ? JSON.stringify({ input }) : undefined,
    }),
    deps,
  )
  const text = await res.text()
  return { status: res.status, body: JSON.parse(text), text }
}

async function searchAs(m: Member): Promise<SearchResult> {
  const r = await call('search', m, { household: household() })
  expect(r.status, r.text).toBe(200)
  const id = (r.body.result as { searchId: string }).searchId
  // A small council: the whole state, the new search included, fits in the command's first page.
  return (r.body.sync as SyncPage).searches.find(s => s.search.id === id)!.search
}

beforeAll(async () => {
  h = await harness()
  A = await h.council('A')
  B = await h.council('B')
  deps = { ...h.deps, travel: serverTravel(ENV, { fetch: standIn }) }
})
afterAll(() => h.close())

const usage = async (c: TestCouncil) =>
  (await h.owner.query<{ requests: number }>(`select coalesce(sum(requests), 0)::int as requests from placement.travel_usage where council_id = $1`, [c.id]))
    .rows[0].requests

describe('journey times in hosted mode', () => {
  it('a search calls TravelTime from the server and counts the request against the council', async () => {
    const s = await searchAs(A.by.ta_officer)
    expect(s.travelProvider.outcome).toBe('measured')
    expect(vendorCalls.length).toBe(1)
    expect(await usage(A)).toBe(1)
    const t = await call('travel', A.by.ta_officer, {}, 'GET')
    expect(t.body.result).toEqual({ configured: true, dailyCap: 2, usedToday: 1 })
  })

  it('at the cap, searches fall back to the labelled estimate and say why; no further call is made', async () => {
    await searchAs(A.by.ta_officer)
    expect(await usage(A)).toBe(2)
    const before = vendorCalls.length
    const s = await searchAs(A.by.ta_officer)
    expect(vendorCalls.length).toBe(before)
    expect(s.travelProvider.outcome).toBe('estimated')
    expect(s.travelProvider.fallback).toMatchObject({
      code: 'daily_cap',
      message: 'Your council’s daily allowance of real journey times is used up until midnight',
    })
    expect(await usage(A)).toBe(2)
  })

  it('one council’s cap is its own: council B still gets TravelTime, and sees only its own use', async () => {
    const s = await searchAs(B.by.ta_officer)
    expect(s.travelProvider.outcome).toBe('measured')
    expect(await usage(B)).toBe(1)
    expect((await call('travel', B.by.ta_officer, {}, 'GET')).body.result).toEqual({ configured: true, dailyCap: 2, usedToday: 1 })
    expect(await usage(A)).toBe(2)
  })

  it('fails closed: if the count cannot be taken, no call is made and the search still completes with the estimate', async () => {
    await h.superuser.query(`revoke update (requests) on placement.travel_usage from placement_app`)
    try {
      const before = vendorCalls.length
      const s = await searchAs(B.by.officer2)
      expect(vendorCalls.length).toBe(before)
      expect(s.travelProvider.fallback?.code).toBe('status_unavailable')
    } finally {
      await h.superuser.query(`grant update (requests) on placement.travel_usage to placement_app`)
    }
  })

  it('without keys, nothing is counted and the estimate says TravelTime is not switched on', async () => {
    const off = { ...h.deps, travel: serverTravel({}, { fetch: standIn }) }
    const before = vendorCalls.length
    const res = await handleApi(
      new Request('http://local/api/v1?op=search', {
        method: 'POST',
        headers: { authorization: `Bearer ${B.by.ta_officer.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: { household: household() } }),
      }),
      off,
    )
    const body = JSON.parse(await res.text())
    const s = (body.sync as SyncPage).searches.find(x => x.search.id === body.result.searchId)!.search
    expect(s.travelProvider.fallback?.code).toBe('not_configured')
    expect(vendorCalls.length).toBe(before)
  })
})
