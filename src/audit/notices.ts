import { formatDate, formatDateTime } from '../engine/dates'
import { hasChildren } from '../engine/decision'
import { endedWhy, type Placement } from '../engine/placement'
import { type ActorRef, type Household, type IsoDateTime, type NoticeKind, type StatutoryClock } from '../engine/types'
import type { ChainRecord, DecisionRecord } from './chain'
import { clocksNow, currentConsent, deciderOf, eventsAbout, placementOf, type ConsentView } from './records'

// The two notices the product drafts, and the deadlines table, as they stand
// at `now`. Pure: built from the sealed decision and the records after it.
// The product drafts; the officer sends. Nothing here decides the law: where
// the law is unclear (docs/LEGAL-REVIEW-PACK.md 9.x) the drafts take the
// cautious course and say so.

/** Deadlines whose point is the placement itself: they stop applying when it ends before anyone moves in. */
const PLACEMENT_DEADLINES = new Set(['s208', 's213aa', 'bnb-limit', 'availability-ends', 'consent-follow-up'])

export interface DeadlineView extends StatutoryClock {
  /** Set when the placement ended before anyone moved in: why the deadline no longer applies */
  noLongerApplies?: string
}

/** How a placement that ended before move-in ended, in one sentence with its record number; null if it did not. */
export function placementEnded(p: Placement | null): string | null {
  if (!p) return null
  if (p.state === 'refused') return `The household refused the offer (record #${p.refusal?.seq ?? '?'}).`
  if (p.state === 'cancelled')
    return p.cancellation?.byRejection
      ? `The exception was rejected, so the placement was cancelled (record #${p.cancellation.seq}).`
      : `The placement was cancelled (record #${p.cancellation?.seq ?? '?'}).`
  if (p.state === 'hold_expired') return `${capital(endedWhy('hold_expired'))}.`
  return null
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * The deadlines table as it stands. A placement that was refused, cancelled or
 * whose hold lapsed keeps its sealed deadlines, marked as no longer applying,
 * with the reason. The review window (s202) is left as sealed: whether it still
 * matters after a refusal is a question for the solicitor (pack item 10.1).
 */
export function deadlinesNow(chain: ChainRecord[], rec: DecisionRecord, now: IsoDateTime): DeadlineView[] {
  const ended = placementEnded(placementOf(chain, rec, now))
  return clocksNow(chain, rec).map(c => (ended && PLACEMENT_DEADLINES.has(c.key) ? { ...c, noLongerApplies: `No longer applies. ${ended}` } : c))
}

// ---------- Safeguarding: the new address ----------

/** Why the address is withheld from drafts by default, or empty when it is not. Never the reason behind a zone. */
export function safeguardingFlags(h: Household): string[] {
  const out: string[] = []
  if (h.flags.includes('domestic_abuse')) out.push('a domestic abuse flag')
  if (h.safeguardingZones.length > 0) out.push(`a safeguarding exclusion zone`)
  return out
}

export interface AddressRelease {
  seq: number
  at: IsoDateTime
  actor: ActorRef
  reason: string
}

/** The officer's recorded choice to include the address in a draft, per notice. */
export function addressReleases(chain: ChainRecord[], rec: DecisionRecord): Partial<Record<NoticeKind, AddressRelease>> {
  const out: Partial<Record<NoticeKind, AddressRelease>> = {}
  for (const e of eventsAbout(chain, rec.seq)) {
    const b = e.snapshot.event
    if (b.type === 'notice_address_released' && !out[b.notice]) out[b.notice] = { seq: e.seq, at: e.snapshot.at, actor: e.snapshot.actor, reason: b.reason }
  }
  return out
}

export const RELEASE_REASON_MIN_CHARS = 20

// ---------- The drafts ----------

export interface NoticeDraft {
  /** Stable id for the page: s208, s213aa-school-<n>, s213aa-gp, s213aa-hv */
  id: string
  notice: NoticeKind
  /** Who it is for, as the heading says */
  recipient: string
  text: string
  addressWithheld: boolean
}

export interface NoticesView {
  /** Set when the placement ended before move-in: no draft is offered */
  ended: string | null
  /** Why the address is withheld by default (empty: not withheld) */
  safeguarding: string[]
  releases: Partial<Record<NoticeKind, AddressRelease>>
  /** Which notices this placement has at all (before any ending) */
  applies: { s208: boolean; s213aa: boolean }
  /** Why no s213AA drafts are shown, from consent as it stands (null when they are shown, or it does not apply) */
  s213aaBlocked: string | null
  /** A note for the officer about recipients the product has no record of */
  s213aaNote: string | null
  drafts: NoticeDraft[]
}

/** Whether the s213AA notification can be drafted, from consent as it stands now. */
export function consentBlocks(v: ConsentView): string | null {
  if (v.kind === 'record' && v.consent.status === 'given') return null
  if (v.kind === 'legacy' && v.consented) return null
  if (v.kind === 'record' && v.consent.status === 'refused') return `Consent was refused by ${v.consent.givenBy}, so no notification is drafted.`
  if (v.kind === 'legacy')
    return 'No notification is drafted. Ask an adult in the household and record what they say below: the notification is drafted if they agree.'
  return 'Consent has not been asked yet. Record it below once you have asked, and the notification is drafted if they agree.'
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function noticesOf(chain: ChainRecord[], rec: DecisionRecord, now: IsoDateTime): NoticesView {
  const s = rec.snapshot
  const d = s.decision
  const h = s.search.household
  const prop = s.properties.find(p => p.id === d.chosenPropertyId)
  const clocks = clocksNow(chain, rec)
  const placement = placementOf(chain, rec, now)
  const ended = placementEnded(placement)
  const safeguarding = safeguardingFlags(h)
  const releases = addressReleases(chain, rec)
  const consent = currentConsent(chain, rec).now
  const applies = {
    s208: !!prop && clocks.some(c => c.key === 's208'),
    s213aa: !!prop && hasChildren(h),
  }
  const by = deciderOf(s)
  const council = s.ruleset.councilName
  const withheld = (notice: NoticeKind) => safeguarding.length > 0 && !releases[notice]
  const addressLine = (notice: NoticeKind, label: string) =>
    withheld(notice)
      ? `${label}: withheld. The household has a safeguarding flag, so the address is not included in this draft. To obtain it, contact ${by.name}, ${council}, quoting our reference ${h.caseRef}.`
      : `${label}: ${prop!.address}`
  const view: NoticesView = { ended, safeguarding, releases, applies, s213aaBlocked: null, s213aaNote: null, drafts: [] }
  if (!prop || ended) return view

  const adults = h.members.filter(m => m.role === 'adult')
  const children = h.members.filter(m => m.role === 'child')
  if (applies.s208)
    view.drafts.push({
      id: 's208',
      notice: 's208',
      recipient: `Housing Department, ${prop.district} Council`,
      addressWithheld: withheld('s208'),
      text: `To: Housing Department, ${prop.district} Council
Notice under section 208 of the Housing Act 1996

${council} has secured accommodation under Part 7 of the Housing Act 1996 for the household below, in your district.

Applicant: [name from the case system]
Household: ${plural(adults.length, 'adult', 'adults')}${children.length ? ` and ${plural(children.length, 'child', 'children')} (ages ${children.map(c => c.age).join(', ')})` : ''}
${addressLine('s208', 'Address')}
Accommodation made available from: ${formatDate(d.startDate)}
Function: interim / main housing duty (confirm from the case)
Our reference: ${h.caseRef}

Contact: ${by.name}, ${by.roleLabel}, ${council}`,
    })

  if (applies.s213aa) {
    view.s213aaBlocked = consentBlocks(consent)
    if (!view.s213aaBlocked) {
      const consentLine =
        consent.kind === 'record'
          ? `With the consent of ${consent.consent.givenBy} (an adult in the household), recorded ${formatDate(consent.consent.recordedAt)}`
          : 'With the consent recorded under an earlier version of this system (who gave it was not recorded)'
      const heading = 'Notification of a temporary accommodation placement (Housing Act 1996 s213AA)'
      const tail = (n: NoticeKind) => `${addressLine(n, 'New address')}
Our reference: ${h.caseRef}
Contact: ${by.name}, ${council}`
      const ages = (kids: typeof children) => kids.map(c => c.age).join(', ')
      // One draft per school, naming only that school's children (by age: the names are in the case system).
      const schools = new Map<string, { name: string; kids: typeof children }>()
      for (const dest of h.destinations) {
        if (dest.kind !== 'school') continue
        const child = children.find(c => c.id === dest.personId)
        if (!child) continue
        const key = dest.refId ?? dest.name
        const entry = schools.get(key) ?? { name: dest.name, kids: [] }
        if (!entry.kids.includes(child)) entry.kids.push(child)
        schools.set(key, entry)
      }
      let n = 0
      for (const { name, kids } of schools.values()) {
        n++
        view.drafts.push({
          id: `s213aa-school-${n}`,
          notice: 's213aa',
          recipient: name,
          addressWithheld: withheld('s213aa'),
          text: `To: ${name}
${heading}

${consentLine}, ${council} tells you that ${kids.length === 1 ? 'a pupil at your school has' : 'pupils at your school have'} been placed with their family in temporary accommodation from ${formatDate(d.startDate)}.
${kids.length === 1 ? 'Pupil' : 'Pupils'}: [${kids.length === 1 ? 'name' : 'names'} from the case system], aged ${ages(kids)}
${tail('s213aa')}`,
        })
      }
      const others: [string, string, string][] = [
        ['s213aa-gp', "The children's GP practice", "To: the children's GP practice [from the case system: not recorded here]"],
        ['s213aa-hv', 'The health visitor', 'To: the health visitor for the family [from the case system: not recorded here]'],
      ]
      for (const [id, recipient, to] of others)
        view.drafts.push({
          id,
          notice: 's213aa',
          recipient,
          addressWithheld: withheld('s213aa'),
          text: `${to}
${heading}

${consentLine}, ${council} tells you that the family has been placed in temporary accommodation from ${formatDate(d.startDate)}.
Children: [names from the case system], aged ${ages(children)}
${tail('s213aa')}`,
        })
      const unschooled = children.filter(c => ![...schools.values()].some(x => x.kids.includes(c)))
      const missing = [
        'This system records no GP practice or health visitor: find them from the case system.',
        unschooled.length
          ? `No school is recorded for ${unschooled.length === children.length ? 'the children' : `the child${unschooled.length === 1 ? '' : 'ren'} aged ${ages(unschooled)}`}: find ${unschooled.length === 1 ? 'it' : 'them'} from the case system if they attend one.`
          : '',
      ].filter(Boolean)
      view.s213aaNote = missing.join(' ')
    }
  }
  return view
}

/** One line for the officer's recorded choice, for the placement page. */
export function releaseText(r: AddressRelease): string {
  return `${r.actor.name} chose to include the address on ${formatDateTime(r.at)} (record #${r.seq}): “${r.reason}”`
}
