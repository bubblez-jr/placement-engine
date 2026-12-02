import { expect } from 'vitest'
import { SCENARIOS } from '../../src/data/households'
import { addDays, ukDate } from '../../src/engine/dates'
import type { Household, SearchResult } from '../../src/engine/types'
import type { AppData } from '../../src/store/data'
import type { ApiReply, Harness, Member } from './harness'

// Officer journeys through the API, for the database suite.

export const today = () => ukDate(new Date().toISOString())

let n = 0
export function household(over: Partial<Household> = {}, scenario = 'dialysis'): Household {
  n++
  return { ...SCENARIOS.find(s => s.id === scenario)!.household(today()), caseRef: `HN-T-${String(n).padStart(5, '0')}`, ...over }
}

export const review = () => ({ resultsOpenedAt: new Date().toISOString(), propertiesOpened: [], comparisonOpened: false })

export function stateOf(r: ApiReply): AppData {
  return (r.body.state as { data: AppData }).data
}

export async function search(h: Harness, m: Member, hh: Household, links: { transferFrom?: number; follows?: number } = {}) {
  const r = await h.call('search', m.token, { household: hh, ...links })
  expect(r.status, r.text).toBe(200)
  const id = (r.body.result as { searchId: string }).searchId
  const s = stateOf(r).searches.find(x => x.id === id) as SearchResult
  return { id, search: s, revision: (r.body.state as { revision: number }).revision }
}

export function decideInput(s: SearchResult, propertyId: string | null, startDate = s.household.needFrom) {
  const accepted = propertyId === s.recommendedId
  return {
    outcome: propertyId === null ? 'no_suitable' : accepted ? 'accepted' : 'override',
    chosenPropertyId: propertyId,
    ...(accepted || propertyId === null ? {} : { overrideReason: 'household_preference' }),
    reasonText: accepted ? '' : 'The household asked for this one; it is near family support.',
    startDate,
    confirmedFullListReviewed: true,
  }
}

export function decide(h: Harness, m: Member, s: SearchResult, propertyId: string | null, startDate?: string, basis?: number) {
  return h.call('decide', m.token, { searchId: s.id, input: decideInput(s, propertyId, startDate), review: review() }, { basis })
}

export async function decided(h: Harness, m: Member, s: SearchResult, propertyId: string | null, startDate?: string): Promise<{ seq: number; data: AppData }> {
  const r = await decide(h, m, s, propertyId, startDate)
  expect(r.status, r.text).toBe(200)
  return { seq: (r.body.result as { seq: number }).seq, data: stateOf(r) }
}

/** Provider confirmation, offer, acceptance and move-in on the placement's start date. */
export async function moveIn(h: Harness, m: Member, seq: number, on: string): Promise<AppData> {
  let last: ApiReply | null = null
  for (const input of [
    { action: 'confirm_provider', contactName: 'Front desk', providerReference: `REF-${seq}` },
    { action: 'offer', method: 'phone' },
    { action: 'accept' },
    { action: 'check_in', checkedInOn: on },
  ]) {
    last = await h.call('transition', m.token, { seq, input })
    expect(last.status, last.text).toBe(200)
  }
  return stateOf(last!)
}

export const eligible = (s: SearchResult) => s.candidates.filter(c => c.eligible).sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))

export { addDays }
