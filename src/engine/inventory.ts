import { formatDate } from './dates'
import { capacityFor, unitNoun, unitsOf, type OccupiedPeriod } from './occupancy'
import type { IsoDate, Issue, Property } from './types'

// What a change to the property list would do to the households already
// placed. Pure: the caller passes the occupancy at `now` and today's date.
// An import that would take a room away from under a hold, a booking or a
// household in residence is refused and says which property and when; a
// change of the supplier's availability dates under a live stay is allowed
// (the supplier's word is the supplier's) but flagged, and the placement's
// own "availability ending" task picks it up.

export type ImportMode = 'add' | 'replace'

export interface InventoryChange {
  /** The inventory after the change */
  next: Property[]
  added: string[]
  updated: string[]
  removed: string[]
}

/** The inventory after an import: "add" adds or updates by id; "replace" makes the file the whole inventory. */
export function applyImport(current: Property[], incoming: Property[], mode: ImportMode): InventoryChange {
  const ids = new Set(incoming.map(p => p.id))
  const had = new Set(current.map(p => p.id))
  const next = mode === 'replace' ? incoming : [...current.filter(p => !ids.has(p.id)), ...incoming]
  return {
    next,
    added: incoming.filter(p => !had.has(p.id)).map(p => p.id),
    updated: incoming.filter(p => had.has(p.id)).map(p => p.id),
    removed: mode === 'replace' ? current.filter(p => !ids.has(p.id)).map(p => p.id) : [],
  }
}

const count = (n: number, p: Pick<Property, 'unitType'> | undefined) => `${n} ${unitNoun(p, n)}`

/**
 * Errors for a change that would leave a placed household without its room;
 * warnings for availability dates moved under a live stay. Only holds,
 * bookings and stays from today on count: finished stays are history.
 */
export function validateInventoryChange(current: Property[], change: InventoryChange, occupancy: OccupiedPeriod[], today: IsoDate): Issue[] {
  const issues: Issue[] = []
  const live = occupancy.filter(o => o.kind !== 'past' && (o.to === null || o.to > today))
  const nextById = new Map(change.next.map(p => [p.id, p]))
  for (const before of current) {
    const periods = live.filter(o => o.propertyId === before.id)
    if (periods.length === 0) continue
    const after = nextById.get(before.id)
    const first = periods.map(o => (o.from > today ? o.from : today)).sort()[0]
    if (!after) {
      issues.push({
        path: 'csv',
        severity: 'error',
        message: `${before.label} (${before.id}) is not in the file, but ${count(periods.length, before)} ${periods.length === 1 ? 'is' : 'are'} held, booked or lived in from ${formatDate(first)}. Keep it in the file, or end those placements first.`,
      })
      continue
    }
    const units = unitsOf(after)
    if (units < unitsOf(before)) {
      // Refused only if more units are taken on some night than the file leaves.
      const over = capacityFor(live, before.id, units + 1, today, null)
      if (over.full)
        issues.push({
          path: 'csv',
          severity: 'error',
          message: `${before.label} (${before.id}): the file gives ${count(units, before)}, but ${count(over.peak, before)} ${over.peak === 1 ? 'is' : 'are'} held, booked or lived in on ${formatDate(over.fullRanges[0].from)}. Keep at least ${over.peak}, or end those placements first.`,
        })
    }
    const ends = periods.map(o => o.to)
    const lastEnd = ends.includes(null) ? null : (ends as string[]).sort().reverse()[0]
    if (after.availableUntil && (lastEnd === null || after.availableUntil < lastEnd) && after.availableUntil !== before.availableUntil)
      issues.push({
        path: 'csv',
        severity: 'warning',
        message: `${before.label} (${before.id}): availability would end on ${formatDate(after.availableUntil)}, before a placement there ends. The officer gets a task to arrange the move or agree an extension.`,
      })
    if (after.availableFrom > before.availableFrom && after.availableFrom > first)
      issues.push({
        path: 'csv',
        severity: 'warning',
        message: `${before.label} (${before.id}): availability would start on ${formatDate(after.availableFrom)}, after a placement there has started or is due to start (${formatDate(first)}). Check the date with the supplier.`,
      })
  }
  return issues
}
