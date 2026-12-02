import { formatShortDate, formatUkTimeOn, ukDate } from './dates'
import type { Placement } from './placement'
import type { IsoDate, IsoDateTime, Property, UnitType } from './types'

// Who occupies which property, and when, derived from placements. Nothing is
// stored: refused, cancelled and expired placements simply stop counting.
// Periods are nights, as half-open date ranges [from, to): a household that
// leaves on the 10th and one that arrives on the 10th do not overlap.
// Availability is the supplier's statement; occupancy is ours.

export type OccupancyKind = 'hold' | 'booked' | 'in_residence' | 'past'

export interface OccupiedPeriod {
  propertyId: string
  /** The decision record (the placement's identity) */
  seq: number
  caseRef: string
  kind: OccupancyKind
  from: IsoDate
  /** First free night; null while a household is still in residence past its planned end */
  to: IsoDate | null
  /** For a hold: when it ends */
  holdUntil?: IsoDateTime
  /** The room or unit reference the provider gave when it confirmed, if any */
  unitReference?: string
}

/** Occupancy at `now`. A hold counts until it expires; a household in residence counts until it moves out. */
export function occupancyOf(placements: Placement[], now: IsoDateTime): OccupiedPeriod[] {
  const today = ukDate(now)
  const out: OccupiedPeriod[] = []
  for (const p of placements) {
    const base = { propertyId: p.propertyId, seq: p.seq, caseRef: p.caseRef, ...(p.unitReference ? { unitReference: p.unitReference } : {}) }
    switch (p.state) {
      case 'held':
        out.push({ ...base, kind: 'hold', from: p.startDate, to: p.currentEnd, holdUntil: p.holdUntil })
        break
      case 'provider_confirmed':
      case 'offered':
      case 'accepted':
        out.push({ ...base, kind: 'booked', from: p.startDate, to: p.currentEnd })
        break
      case 'checked_in': {
        const from = p.checkedInOn ?? p.startDate
        // Past the planned end and still there: open-ended until a move-out is recorded.
        out.push({ ...base, kind: 'in_residence', from, to: today < p.currentEnd ? p.currentEnd : null })
        break
      }
      case 'moved_out':
        out.push({ ...base, kind: 'past', from: p.checkedInOn ?? p.startDate, to: p.movedOutOn ?? p.currentEnd })
        break
      default:
        break
    }
  }
  return out
}

/** Whether two night ranges share a night. `to` null means open-ended. */
export function overlaps(a: { from: IsoDate; to: IsoDate | null }, b: { from: IsoDate; to: IsoDate | null }): boolean {
  const aEndsAfterBStarts = a.to === null || a.to > b.from
  const bEndsAfterAStarts = b.to === null || b.to > a.from
  return aEndsAfterBStarts && bEndsAfterAStarts
}

/** Periods on a property that overlap the requested nights, other than the placement named in `exceptSeq`. `to` null means open-ended. */
export function conflictsFor(periods: OccupiedPeriod[], propertyId: string, from: IsoDate, to: IsoDate | null, exceptSeq?: number): OccupiedPeriod[] {
  return periods.filter(o => o.propertyId === propertyId && o.seq !== exceptSeq && overlaps(o, { from, to }))
}

// ---------- Room and unit quantities ----------
//
// A property can stand for several identical rooms or flats (`units`, absent
// means 1). Which room a household is in is not tracked: the rooms are the
// same, so occupancy is a count over time. A property is full on a night when
// as many placements hold or occupy it that night as it has units, and a stay
// can be booked only if no night of it is full. Stays that each overlap the
// requested dates but never all at once do not fill it: what matters is the
// most held or occupied on any one night.

/** The most units a property row may stand for. More than this is a typing error, not a hotel. */
export const MAX_UNITS = 200

/** How many identical units a property stands for. Data from before room quantities has none: it is one unit. */
export function unitsOf(p: Pick<Property, 'units'> | undefined | null): number {
  const n = p?.units
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : 1
}

/** "room" for B&B, hostel and shared annex rooms; "unit" for flats and houses. */
export function unitNoun(p: Pick<Property, 'unitType'> | undefined, n = 1): string {
  const room = (['bnb', 'annex_shared', 'council_hostel'] as UnitType[]).includes(p?.unitType ?? 'self_contained_nightly')
  return `${room ? 'room' : 'unit'}${n === 1 ? '' : 's'}`
}

export interface NightRange {
  from: IsoDate
  /** First night after the range; null when it has no end yet */
  to: IsoDate | null
}

export interface Capacity {
  units: number
  /** The most units held or occupied on any one night of the requested stay */
  peak: number
  /** Every period that shares at least one night with the requested stay */
  overlapping: OccupiedPeriod[]
  /** True when every unit is taken on at least one night of the stay */
  full: boolean
  /** The nights of the stay on which every unit is taken, as ranges in date order */
  fullRanges: NightRange[]
}

/**
 * How many units are taken, night by night, over the requested nights
 * [from, to), not counting the placement named in `exceptSeq`. `to` null asks
 * about every night from `from` on.
 */
export function capacityFor(periods: OccupiedPeriod[], propertyId: string, units: number, from: IsoDate, to: IsoDate | null, exceptSeq?: number): Capacity {
  const overlapping = conflictsFor(periods, propertyId, from, to, exceptSeq)
  // A sweep over the nights where the count changes. Ends sort before starts
  // on the same date: a household leaving on the 10th frees the room for one
  // arriving on the 10th.
  const changes: { at: IsoDate; d: 1 | -1 }[] = []
  for (const o of overlapping) {
    changes.push({ at: o.from > from ? o.from : from, d: 1 })
    const end = o.to === null ? to : to === null || o.to < to ? o.to : to
    if (end !== null) changes.push({ at: end, d: -1 })
  }
  changes.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.d - b.d))
  let count = 0
  let peak = 0
  const fullRanges: NightRange[] = []
  for (const c of changes) {
    const wasFull = count >= units
    count += c.d
    peak = Math.max(peak, count)
    const isFull = count >= units
    if (!wasFull && isFull) fullRanges.push({ from: c.at, to: null })
    if (wasFull && !isFull) fullRanges[fullRanges.length - 1].to = c.at
  }
  // Ranges that touch (one ends the day the next starts) read as one.
  const merged: NightRange[] = []
  for (const r of fullRanges) {
    const last = merged[merged.length - 1]
    if (last && last.to === r.from) last.to = r.to
    else merged.push({ ...r })
  }
  return { units, peak, overlapping, full: peak >= units, fullRanges: merged }
}

/** Units free on one night, for "3 of 5 free today". */
export function freeUnitsOn(
  periods: OccupiedPeriod[],
  property: Pick<Property, 'id' | 'units'>,
  night: IsoDate,
): { free: number; units: number; taken: OccupiedPeriod[] } {
  const units = unitsOf(property)
  const taken = conflictsFor(periods, property.id, night, addOneNight(night))
  return { free: Math.max(0, units - taken.length), units, taken }
}

function addOneNight(d: IsoDate): IsoDate {
  const x = new Date(`${d}T00:00:00Z`)
  x.setUTCDate(x.getUTCDate() + 1)
  return x.toISOString().slice(0, 10)
}

function rangeText(r: NightRange): string {
  return r.to === null ? `from ${formatShortDate(r.from)}, with no end date yet` : `from ${formatShortDate(r.from)} to ${formatShortDate(r.to)}`
}

/**
 * What the officer is told about a property that is full for some of the
 * stay. Dates and counts only: nothing about the other households. A
 * one-unit property keeps the messages it always had ("Booked 3 Nov to 2 May").
 */
export function capacityMessage(c: Capacity, property: Pick<Property, 'unitType'> | undefined, forCaseRef?: string): string {
  if (c.units === 1) return c.overlapping.map(o => occupancyMessage(o, forCaseRef)).join('; ')
  if (!c.full)
    return c.peak === 0 ? 'Not held or booked for these dates' : `${c.units - c.peak} of ${c.units} ${unitNoun(property, c.units)} free for the whole stay`
  const first = c.fullRanges[0]
  const frees = first.to ? `; one frees up on ${formatShortDate(first.to)}` : ''
  const holdEnds = c.overlapping
    .filter(o => o.kind === 'hold' && o.holdUntil && o.from < (first.to ?? '9999-12-31') && (o.to === null || o.to > first.from))
    .map(o => o.holdUntil!)
    .sort()[0]
  const ownHold = forCaseRef && c.overlapping.some(o => o.caseRef === forCaseRef) ? '; one of them is held for this case' : ''
  return `All ${c.units} ${unitNoun(property, c.units)} are taken ${c.fullRanges.map(rangeText).join(' and ')}${frees}${holdEnds ? `, or sooner if a hold ends unconfirmed at ${formatUkTimeOn(holdEnds)}` : ''}${ownHold}`
}

/**
 * What the officer is told about a conflict. Dates only: nothing about the
 * other household. `forCaseRef` lets the message say when the hold is this
 * case's own earlier one.
 */
export function occupancyMessage(o: OccupiedPeriod, forCaseRef?: string): string {
  const whose = forCaseRef && forCaseRef === o.caseRef ? 'for this case' : 'for another case'
  if (o.kind === 'hold') return `Held ${whose} until ${formatUkTimeOn(o.holdUntil!)}`
  if (o.kind === 'in_residence' && o.to === null) return `Occupied since ${formatShortDate(o.from)}, past its planned end, with no move-out recorded`
  if (o.kind === 'in_residence') return `Occupied ${formatShortDate(o.from)} to ${formatShortDate(o.to!)}`
  return `Booked ${formatShortDate(o.from)} to ${formatShortDate(o.to!)}`
}

/** Thrown when a property was taken between the search and the decision (or an extension). */
export class OccupancyConflictError extends Error {
  readonly conflicts: OccupiedPeriod[]
  constructor(message: string, conflicts: OccupiedPeriod[]) {
    super(message)
    this.name = 'OccupancyConflictError'
    this.conflicts = conflicts
  }
}
