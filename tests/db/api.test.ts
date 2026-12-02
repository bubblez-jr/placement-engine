import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { verifyChain } from '../../src/audit/chain'
import { SCENARIOS } from '../../src/data/households'
import { ukDate } from '../../src/engine/dates'
import type { AppData } from '../../src/store/data'
import { harness, type Harness, type TestCouncil } from './harness'

// The hosted API end to end against Postgres: the same commands as the demo,
// run on the server under the caller's identity.

let h: Harness
let A: TestCouncil
beforeAll(async () => {
  h = await harness()
  A = await h.council('A')
})
afterAll(() => h.close())

const today = () => ukDate(new Date().toISOString())
const household = (id = 'brief', caseRef = 'HN-API-1') => ({ ...SCENARIOS.find(s => s.id === id)!.household(today()), caseRef })

describe('hosted API', () => {
  it('says who is signed in, from the membership table', async () => {
    const r = await h.call('session', A.by.ta_officer.token)
    expect(r.status).toBe(200)
    expect(r.body.user).toEqual({ id: A.by.ta_officer.userId, name: A.by.ta_officer.name, role: 'ta_officer', team: 'Placements' })
    expect((r.body.council as { id: string }).id).toBe(A.id)
  })

  it('loads the council state, and says when nothing changed', async () => {
    const r = await h.call('state', A.by.auditor.token)
    expect(r.status).toBe(200)
    const st = r.body.state as { revision: number; data: AppData }
    expect(st.data.properties.length).toBeGreaterThan(10)
    expect(st.data.staff!.map(s => s.id)).toContain(A.by.ta_officer.userId)
    const again = await h.call('state', A.by.auditor.token, {}, { query: `&known=${st.revision}` })
    expect(again.body).toEqual({ ok: true, unchanged: true, revision: st.revision })
  })

  it('searches on the server, decides, and the chain verifies through the database', async () => {
    const s = await h.call('search', A.by.ta_officer.token, { household: household() })
    expect(s.status).toBe(200)
    const searchId = (s.body.result as { searchId: string }).searchId
    const st = s.body.state as { data: AppData }
    const search = st.data.searches.find(x => x.id === searchId)!
    expect(search.searchedBy?.userId).toBe(A.by.ta_officer.userId)
    const d = await h.call('decide', A.by.ta_officer.token, {
      searchId,
      input: {
        outcome: 'accepted',
        chosenPropertyId: search.recommendedId,
        reasonText: '',
        startDate: search.household.needFrom,
        confirmedFullListReviewed: true,
        consent: { status: 'given', givenBy: 'Adult 1', method: 'in_person' },
      },
      review: { resultsOpenedAt: new Date().toISOString(), propertiesOpened: [], comparisonOpened: false },
    })
    expect(d.status, d.text).toBe(200)
    const data = (d.body.state as { data: AppData }).data
    expect((await verifyChain(data.chain)).ok).toBe(true)
    const v = await h.call('verify', A.by.auditor.token)
    expect(v.body.result).toEqual({ ok: true, checked: data.chain.length })
  })
})
