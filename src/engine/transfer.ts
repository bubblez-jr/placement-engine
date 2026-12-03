import { formatDate } from './dates'
import { LIVE, STATE_LABEL, type Placement } from './placement'
import type { FollowsLink, IsoDate, Issue, PlacementLink } from './types'

// Transfers: moving a household from one placement to another, the normal end
// of an emergency placement. Pure rules; the store runs them.
//
// - "Find a move" starts a search for the same case, linked to the placement
//   it would replace. That placement stays live, and keeps its room, until the
//   household has actually moved.
// - The decision seals the link. If the new placement is refused, cancelled or
//   its hold lapses, the old one is untouched.
// - Recording the move-in at the new placement also closes the old one as
//   moved out on the same date ("transferred"), pointing at the new record,
//   in one step. A stay in shared accommodation then stops its six-week
//   ladder at the real move date.
// - A search after a refused, cancelled or lapsed offer can be linked to it,
//   so the record shows what the officer did next.

export function linkTo(p: Placement, rowHash: string): PlacementLink {
  return { seq: p.seq, rowHash, propertyId: p.propertyId, propertyLabel: p.propertyLabel }
}

/** Live moves out of a placement: decisions linked to it as a transfer that are still held, booked or waiting for the move-in. */
export function movesFrom(placements: Placement[], seq: number): Placement[] {
  return placements.filter(x => x.transferFrom?.seq === seq && LIVE.includes(x.state) && x.state !== 'checked_in')
}

/** Every placement linked to this one as a move, whatever happened to it. */
export function allMovesFrom(placements: Placement[], seq: number): Placement[] {
  return placements.filter(x => x.transferFrom?.seq === seq)
}

/** Whether "Find a move" is open on this placement, and if not, why. */
export function canFindMove(p: Placement, placements: Placement[]): { ok: true } | { ok: false; reason: string } {
  if (p.state !== 'checked_in')
    return {
      ok: false,
      reason:
        p.state === 'moved_out'
          ? 'The household has moved out.'
          : LIVE.includes(p.state)
            ? 'The household has not moved in yet. To place them somewhere else instead, cancel this placement and search again.'
            : 'This placement has ended.',
    }
  const pending = movesFrom(placements, p.seq)[0]
  if (pending)
    return {
      ok: false,
      reason: `A move is already in progress: ${pending.propertyLabel}, decision #${pending.seq} (${STATE_LABEL[pending.state].toLowerCase()}). Carry that on, or cancel it to look again.`,
    }
  return { ok: true }
}

/** Ended without the household moving in: what a "search again" can follow. */
export const ENDED_BEFORE_MOVE_IN = ['refused', 'cancelled', 'hold_expired'] as const

/**
 * Consent to notify the school, GP and health visitor is about a move that is
 * happening. Once a placement ended without the household moving in there is
 * nothing to notify anyone of, so no change to consent is recorded on it.
 * Null if a change may be recorded.
 */
export function consentChangeBlock(p: Pick<Placement, 'state'> | null): string | null {
  if (!p || !(ENDED_BEFORE_MOVE_IN as readonly string[]).includes(p.state)) return null
  const how =
    p.state === 'refused'
      ? 'The household refused this placement'
      : p.state === 'cancelled'
        ? 'This placement was cancelled'
        : 'The hold on this placement lapsed'
  return `${how} and the household did not move in, so nobody is notified and consent can no longer be changed here. If the household is placed again, record consent on that decision.`
}

/**
 * Checks on a linked search, before it runs. Issue paths: `caseRef` (the field
 * the officer would change) and `link` (the banner that explains the link).
 */
export function validateSearchLinks(caseRef: string, links: { transferFrom?: Placement | null; follows?: Placement | null }, placements: Placement[]): Issue[] {
  const issues: Issue[] = []
  const error = (path: string, message: string) => issues.push({ path, message, severity: 'error' })
  const ref = caseRef.trim().toLowerCase()
  const src = links.transferFrom
  if (links.transferFrom === null) error('link', 'The placement this move would replace is not in this browser’s records. Start a search without the link.')
  if (src) {
    const ok = canFindMove(src, placements)
    if (!ok.ok) error('link', `A move cannot be found from ${src.propertyLabel}: ${ok.reason}`)
    if (src.caseRef.trim().toLowerCase() !== ref)
      error('caseRef', `A move keeps the case reference of the placement it replaces (${src.caseRef}). Start a separate search for another case.`)
  }
  const prev = links.follows
  if (links.follows === null) error('link', 'The placement this search follows is not in this browser’s records. Start a search without the link.')
  if (prev) {
    if (!(ENDED_BEFORE_MOVE_IN as readonly string[]).includes(prev.state))
      error(
        'link',
        `This search can follow only a placement that was refused, cancelled or lapsed; ${prev.propertyLabel} is ${STATE_LABEL[prev.state].toLowerCase()}.`,
      )
    if (prev.caseRef.trim().toLowerCase() !== ref)
      error('caseRef', `A search after a refusal keeps the case reference (${prev.caseRef}). Start a separate search for another case.`)
  }
  return issues
}

/** The follows link for a placement that ended before move-in. */
export function followsLink(p: Placement, rowHash: string): FollowsLink {
  return { ...linkTo(p, rowHash), endedAs: p.state as FollowsLink['endedAs'] }
}

/**
 * At the moment of decision: a move is still a move only while the household
 * is still in the placement it replaces, and only one move from it can be live.
 * Returns why not, or null.
 */
export function transferDecisionBlock(source: Placement | null, placements: Placement[]): string | null {
  if (!source) return 'The placement this move replaces is no longer in this browser’s records. Start a new search for the case.'
  if (source.state !== 'checked_in')
    return `The household is no longer at ${source.propertyLabel} (${STATE_LABEL[source.state].toLowerCase()}${source.movedOutOn ? ` on ${formatDate(source.movedOutOn)}` : ''}), so this is no longer a move. Start a new search for the case.`
  const pending = movesFrom(placements, source.seq)[0]
  if (pending)
    return `A move from ${source.propertyLabel} is already in progress (decision #${pending.seq}, ${STATE_LABEL[pending.state].toLowerCase()}). Carry that on, or cancel it first.`
  return null
}

/** The move-in date at the new placement closes the old one on that date, so it cannot be before the household moved in there. */
export function validateTransferMoveIn(source: Placement | null, movedInOn: IsoDate): Issue[] {
  if (!source || source.state !== 'checked_in' || !source.checkedInOn || movedInOn >= source.checkedInOn) return []
  return [
    {
      path: 'pl-checkedInOn',
      severity: 'error',
      message: `The move-in date cannot be before the household moved in at ${source.propertyLabel} (${formatDate(source.checkedInOn)}): that placement is closed on the date they move here.`,
    },
  ]
}
