import { appendRecord, type ChainRecord, type DecisionRecord } from '../audit/chain'
import { approvalOf, currentConsent, decisionRecords, placementOf, placementsFrom, SEEDED_NOTE, tasksFrom } from '../audit/records'
import { hashRuleset } from '../audit/ruleset'
import { canonicalize } from '../audit/canonical'
import { isDecisionSnapshot, type ChainPayload, type DecisionSnapshotV2, type PlacementEvent, type PlacementEventBody } from '../audit/snapshot'
import { statutoryClocks } from '../engine/clocks'
import { addDays, addHours, inWorkingHours, nextWorkingDayAt } from '../engine/dates'
import {
  buildConsentRecord,
  exceptionsFor,
  hasChildren,
  sixWeekRuleApplies,
  validateConsent,
  validateDecision,
  type ConsentInput,
  type DecisionInput,
} from '../engine/decision'
import { capacityFor, capacityMessage, occupancyOf, OccupancyConflictError, unitsOf } from '../engine/occupancy'
import {
  LIVE,
  placementId,
  TARGET,
  transitionDetails,
  validateApproval,
  validateDeferral,
  validateExtension,
  validateTransition,
  type Placement,
  type TransitionInput,
} from '../engine/placement'
import { actorRef, assertCan, can } from '../engine/permissions'
import { bnbLimitDays, placementPolicyOf } from '../engine/policy'
import { runSearch } from '../engine/search'
import { validateCancel, validateCompletion, validateReassign, type Task } from '../engine/tasks'
import type {
  Issue,
  DecisionTerms,
  DecisionV2,
  EmergencyReason,
  Household,
  MoveOnRoute,
  IsoDateTime,
  Property,
  Ruleset,
  SearchResult,
  StaffChange,
  StaffMemberRef,
  StaffRole,
  StaffUser,
  TaskOwner,
} from '../engine/types'
import { RefusedError, ValidationError, type OpenCase } from '../engine/validate'
import { brmaCounts, validateSubsidyImport, type SubsidyImportInput } from '../engine/subsidyTable'
import { parseHouseholdImport, type HouseholdImport } from '../engine/householdImport'
import { validateHousehold } from '../engine/validate'
import { caseNoteText, decisionJson, exportFileName, placementsCsv } from '../audit/exports'
import { noticesOf, RELEASE_REASON_MIN_CHARS } from '../audit/notices'
import { SYNTHETIC_DECISION_NOTE, SYNTHETIC_NOTE } from '../audit/labels'
import { sha256Hex } from '../audit/hash'
import { consentChangeBlock, followsLink, linkTo, transferDecisionBlock, validateSearchLinks, validateTransferMoveIn } from '../engine/transfer'
import { parsePropertiesCsv, parseSuppliersCsv } from '../data/csv'
import {
  FactsChangedError,
  previewBody,
  previewSummary,
  propertyImportPreview,
  rulesetChanges,
  supplierImportPreview,
  type ImportPreview,
} from '../engine/referenceImport'
import { applyImport, validateInventoryChange, type ImportMode } from '../engine/inventory'
import type { TravelProvider } from '../travel/provider'
import { activeRulesetOf, staffOf, type AppData, type HashedRuleset, type ReviewLog } from './data'

// Every change to app data goes through one of these. Each takes the actor
// from the signed-in session (never from a form field), checks the
// permission matrix first, and returns new data; nothing is changed in place.
// The React store (app.tsx) only wires them to state and storage.

export interface CommandCtx {
  user: StaffUser | null
  /** Full ISO timestamp */
  now: string
  /** The officer's calendar date, YYYY-MM-DD */
  today: string
  /** Set only by the demo seed: every record it seals says so */
  seeded?: boolean
  /**
   * Hosted mode, for a council that has agreed real data may go in: records
   * are then not labelled synthetic. Absent (the demo, and every council until
   * then): every record says it is synthetic.
   */
  liveData?: boolean
  /** Hosted mode (set by the server): a synthetic council's records say "trial data", not "demo data" */
  hosted?: boolean
}

const SYNTHETIC = 'synthetic'
const SYNTHETIC_DECISION = 'synthetic-decision'
function notesFor(ctx: CommandCtx, notes: string[]): string[] {
  const mode = ctx.hosted ? 'hosted' : 'demo'
  const labelled = notes
    .filter(n => !(ctx.liveData && (n === SYNTHETIC || n === SYNTHETIC_DECISION)))
    .map(n => (n === SYNTHETIC ? SYNTHETIC_NOTE[mode] : n === SYNTHETIC_DECISION ? SYNTHETIC_DECISION_NOTE[mode] : n))
  return ctx.seeded ? [...labelled, `${SEEDED_NOTE}: synthetic, sealed when the demo data was loaded, through the same commands as live use.`] : labelled
}

/** People a move-on plan or a task can be given to: everyone who acts on placements. */
export function placementOwners(d: Pick<AppData, 'staff'>): StaffUser[] {
  return staffOf(d).filter(u => can(u, 'act_on_placement'))
}

export const EQUALITY_NOTE_MIN_CHARS = 30

/** Open work per case reference, so the form can point out a duplicate: open searches and live placements. */
export function openCases(d: AppData, now: IsoDateTime): OpenCase[] {
  const decided = new Set(decisionRecords(d.chain).map(r => r.snapshot.search.id))
  const out: OpenCase[] = d.searches
    .filter(s => !decided.has(s.id))
    .map(s => ({ caseRef: s.household.caseRef, kind: 'search' as const, at: s.createdAt, searchId: s.id }))
  for (const p of placementsFrom(d.chain, now)) {
    if (LIVE.includes(p.state)) out.push({ caseRef: p.caseRef, kind: 'placement', at: p.decidedAt, seq: p.seq })
  }
  return out
}

/** Holds, bookings and households in residence at `now`. */
export function occupancyNow(d: AppData, now: IsoDateTime) {
  return occupancyOf(placementsFrom(d.chain, now), now)
}

function decisionAt(d: AppData, seq: number): DecisionRecord {
  const rec = decisionRecords(d.chain).find(r => r.seq === seq)
  if (!rec) throw new RefusedError(`Decision #${seq} not found.`)
  return rec
}

function livePlacement(d: AppData, seq: number, now: IsoDateTime): { rec: DecisionRecord; p: Placement } {
  const rec = decisionAt(d, seq)
  const p = placementOf(d.chain, rec, now)
  if (!p) throw new RefusedError(`Decision #${seq} placed nobody, so there is no placement to act on.`)
  return { rec, p }
}

async function appendEvent(
  d: AppData,
  ctx: CommandCtx,
  about: { rec: DecisionRecord } | { propertyId: string } | null,
  body: PlacementEventBody,
): Promise<{ data: AppData; record: ChainRecord<PlacementEvent> }> {
  const event: PlacementEvent = {
    schema: 'placement-event/1',
    at: ctx.now,
    actor: actorRef(ctx.user!),
    caseRef: about && 'rec' in about ? about.rec.snapshot.search.household.caseRef : null,
    about: about && 'rec' in about ? { seq: about.rec.seq, rowHash: about.rec.rowHash } : null,
    ...(about && 'propertyId' in about ? { propertyId: about.propertyId } : {}),
    event: body,
    notes: notesFor(ctx, [SYNTHETIC]),
  }
  const record = await appendRecord(d.chain, event)
  return { data: { ...d, chain: [...d.chain, record] }, record }
}

/** Where the household's places came from, for the search's data line: synthetic examples, postcode lookups, an imported file. */
function placesReference(h: Household): string {
  const kinds = new Set(h.destinations.map(x => x.placeSource ?? 'example'))
  const parts = [
    kinds.has('example') && 'synthetic example places v1',
    kinds.has('postcode') && 'places located from their postcodes (postcodes.io)',
    kinds.has('import') && 'places from an imported file',
  ].filter(Boolean)
  return parts.length ? parts.join('; ') : 'no places recorded'
}

export async function cmdSearch(
  d: AppData,
  ctx: CommandCtx,
  household: Household,
  opts: { id: string; travel: TravelProvider; transferFrom?: number; follows?: number },
): Promise<{ data: AppData; result: SearchResult }> {
  assertCan(ctx.user, 'run_search')
  const actor = actorRef(ctx.user!)
  // A linked search: a move from a live placement, or a new search after an offer ended.
  const placements = placementsFrom(d.chain, ctx.now)
  const linked = (seq: number | undefined) => (seq === undefined ? undefined : (placements.find(p => p.seq === seq) ?? null))
  const source = linked(opts.transferFrom)
  const previous = linked(opts.follows)
  const linkIssues = validateSearchLinks(household.caseRef ?? '', { transferFrom: source, follows: previous }, placements)
  if (linkIssues.length) throw new ValidationError(linkIssues)
  const hashOf = (seq: number) => decisionAt(d, seq).rowHash
  // The access answers in a search are the searching officer's: every answer is
  // stamped from the session here, whatever stamp it arrived with (a form, an
  // example household, an import), so no one can be named by form data.
  const stamped: Household = {
    ...household,
    accessAssessments: (household.accessAssessments ?? []).map(a => ({ ...a, answeredBy: actor, answeredAt: ctx.now })),
  }
  const rs = activeRulesetOf(d)
  const found = await runSearch({
    household: stamped,
    properties: d.properties,
    suppliers: d.suppliers,
    ruleset: rs,
    travel: opts.travel,
    now: ctx.now,
    today: ctx.today,
    dataVersions: { properties: d.propertiesVersion, reference: placesReference(stamped) },
    id: opts.id,
    // The placement a move replaces is expected to be live: it is not a duplicate.
    context: { openCases: openCases(d, ctx.now).filter(o => !(source && o.kind === 'placement' && o.seq === source.seq)) },
    searchedBy: actor,
    occupancy: occupancyNow(d, ctx.now),
  })
  const result: SearchResult = {
    ...found,
    ...(source ? { transferFrom: linkTo(source, hashOf(source.seq)) } : {}),
    ...(previous ? { follows: followsLink(previous, hashOf(previous.seq)) } : {}),
  }
  return { data: { ...d, searches: [result, ...d.searches].slice(0, 40) }, result }
}

export async function cmdDecide(
  d: AppData,
  ctx: CommandCtx,
  searchId: string,
  input: DecisionInput,
  review: ReviewLog,
): Promise<{ data: AppData; record: ChainRecord<DecisionSnapshotV2> }> {
  assertCan(ctx.user, 'record_decision')
  const search = d.searches.find(s => s.id === searchId)
  if (!search) throw new RefusedError('This search is no longer held in this browser. Run the search again.')
  const already = decisionRecords(d.chain).find(r => r.snapshot.search.id === searchId)
  if (already)
    throw new RefusedError(`A decision for this search is already sealed as record #${already.seq}. A later fact is a new record, not a second decision.`)
  const rs = d.rulesets.find(r => r.hash === search.rulesetHash) ?? d.rulesets.find(r => r.version === search.rulesetVersion)
  if (!rs) throw new RefusedError('The policy version this search used is no longer held. Run the search again.')
  const chosen = input.chosenPropertyId ? d.properties.find(p => p.id === input.chosenPropertyId) : undefined
  const issues = validateDecision(search, input, { property: chosen, ruleset: rs, owners: placementOwners(d) })
  if (issues.some(i => i.severity === 'error')) throw new ValidationError(issues)
  if (input.outcome !== 'no_suitable' && !chosen) throw new RefusedError('This property is no longer in the inventory. Run the search again.')

  // A move is still a move only while the household is where it was, and only one move can be live.
  if (search.transferFrom && input.outcome !== 'no_suitable') {
    const placements = placementsFrom(d.chain, ctx.now)
    const blocked = transferDecisionBlock(placements.find(p => p.seq === search.transferFrom!.seq) ?? null, placements)
    if (blocked) throw new RefusedError(blocked)
  }

  // The search may be minutes old: check the property is still free right now.
  const plannedEnd = addDays(input.startDate, search.household.expectedNights)
  if (chosen && input.outcome !== 'no_suitable') {
    const cap = capacityFor(occupancyNow(d, ctx.now), chosen.id, unitsOf(chosen), input.startDate, plannedEnd)
    if (cap.full)
      throw new OccupancyConflictError(
        `${chosen.label} was taken after this search ran (${capacityMessage(cap, chosen, search.household.caseRef)}). Run the search again to see what is free now.`,
        cap.overlapping,
      )
  }

  const actor = actorRef(ctx.user!)
  const placing = input.outcome !== 'no_suitable'
  const policy = placementPolicyOf(rs)
  const exceptions = exceptionsFor(search, input, chosen, rs)
  const sixWeek = placing && sixWeekRuleApplies(search.household, chosen)
  const owner = sixWeek ? placementOwners(d).find(u => u.id === input.moveOnPlan!.ownerUserId)! : null
  const terms: DecisionTerms = {
    exceptions,
    approvalRequired: exceptions.length > 0,
    placement: placing
      ? {
          holdHours: policy.holdHours,
          holdUntil: addHours(ctx.now, policy.holdHours),
          plannedEnd,
          sixWeekRule: sixWeek,
          limitDays: bnbLimitDays(rs),
          ...(sixWeek
            ? {
                emergency: { reasonCode: input.emergency!.reasonCode as EmergencyReason, reasonText: input.emergency!.reasonText!.trim() },
                moveOnPlan: {
                  targetDate: input.moveOnPlan!.targetDate!,
                  route: input.moveOnPlan!.route as MoveOnRoute,
                  ...(input.moveOnPlan!.routeNote?.trim() ? { routeNote: input.moveOnPlan!.routeNote.trim() } : {}),
                  owner: { userId: owner!.id, name: owner!.name, role: owner!.role },
                },
              }
            : {}),
        }
      : null,
  }
  if (search.transferFrom) terms.transferFrom = search.transferFrom
  if (search.follows) terms.follows = search.follows
  const decision: DecisionV2 = {
    outcome: input.outcome,
    chosenPropertyId: placing ? input.chosenPropertyId : null,
    ...(input.outcome === 'override' ? { overrideReason: input.overrideReason } : {}),
    reasonText: input.reasonText.trim(),
    decidedBy: actor,
    decidedAt: ctx.now,
    reviewed: {
      resultsOpenedAt: review.resultsOpenedAt,
      propertiesOpened: [...review.propertiesOpened],
      comparisonOpened: review.comparisonOpened,
      confirmedFullListReviewed: input.confirmedFullListReviewed,
    },
    startDate: input.startDate,
    consent: placing && hasChildren(search.household) ? buildConsentRecord(input.consent!, actor, ctx.now) : null,
  }
  const snapshot: DecisionSnapshotV2 = {
    schema: 'placement-decision/2',
    frozenAt: ctx.now,
    councilName: rs.councilName,
    search,
    ruleset: rs,
    properties: d.properties.filter(p => search.candidates.some(c => c.propertyId === p.id)),
    decision,
    clocks: chosen ? statutoryClocks(search.household, chosen, rs, decision) : [],
    terms,
    notes: notesFor(ctx, [SYNTHETIC_DECISION, search.travelProvider.disclaimer, rs.subsidy.source]),
  }
  const record = await appendRecord(d.chain, snapshot)
  return { data: { ...d, chain: [...d.chain, record] }, record }
}

/** Record a later consent answer as a new chain event. The decision record is not touched. */
export async function cmdUpdateConsent(
  d: AppData,
  ctx: CommandCtx,
  seq: number,
  input: ConsentInput,
): Promise<{ data: AppData; record: ChainRecord<PlacementEvent> }> {
  assertCan(ctx.user, 'record_consent')
  const rec = decisionRecords(d.chain).find(r => r.seq === seq)
  if (!rec) throw new RefusedError(`Decision #${seq} not found.`)
  const h = rec.snapshot.search.household
  if (!rec.snapshot.decision.chosenPropertyId || !hasChildren(h))
    throw new RefusedError('Consent to notify school and health services applies only to a placement of a household with children.')
  const ended = consentChangeBlock(placementOf(d.chain, rec, ctx.now))
  if (ended) throw new RefusedError(ended)
  const issues = validateConsent(input, h)
  if (issues.some(i => i.severity === 'error')) throw new ValidationError(issues)
  const actor = actorRef(ctx.user!)
  const { now } = currentConsent(d.chain, rec)
  return appendEvent(
    d,
    ctx,
    { rec },
    {
      type: 'consent_updated',
      consent: buildConsentRecord(input, actor, ctx.now),
      previous: now.kind === 'record' ? now.consent : now.kind === 'legacy' ? { legacyConsentToNotify: now.consented } : null,
    },
  )
}

// ---------- Placements ----------

/** One step of the placement lifecycle, sealed as a new record. */
export async function cmdTransition(
  d: AppData,
  ctx: CommandCtx,
  seq: number,
  input: TransitionInput,
): Promise<{ data: AppData; record: ChainRecord<PlacementEvent>; closed?: ChainRecord<PlacementEvent> }> {
  assertCan(ctx.user, 'act_on_placement')
  const { rec, p } = livePlacement(d, seq, ctx.now)
  // A move-in at a transfer's new placement also closes the old one, on the same date.
  const source = input.action === 'check_in' && p.transferFrom ? (placementsFrom(d.chain, ctx.now).find(x => x.seq === p.transferFrom!.seq) ?? null) : null
  const issues = [
    ...validateTransition(p, input, ctx.now),
    ...(source && hasRealMoveInDate(input) ? validateTransferMoveIn(source, (input.checkedInOn ?? '').trim()) : []),
  ]
  if (issues.length) throw new ValidationError(issues)
  const details = transitionDetails(input)
  const moved = await appendEvent(d, ctx, { rec }, { type: 'placement_transition', placementId: p.id, from: p.state, to: TARGET[input.action], details })
  if (!source || source.state !== 'checked_in' || details.action !== 'check_in') return moved
  const closed = await appendEvent(
    moved.data,
    ctx,
    { rec: decisionAt(moved.data, source.seq) },
    {
      type: 'placement_transition',
      placementId: source.id,
      from: 'checked_in',
      to: 'moved_out',
      details: {
        action: 'move_out',
        movedOutOn: details.checkedInOn,
        reason: `Transferred to ${p.propertyLabel} (decision #${p.seq})`,
        destination: 'other_ta',
        transferredTo: { seq: p.seq, rowHash: rec.rowHash, propertyLabel: p.propertyLabel },
      },
    },
  )
  return { ...closed, record: moved.record, closed: closed.record }
}

/** The transfer check needs a real move-in date; a missing one is already reported by the step's own rules. */
function hasRealMoveInDate(input: TransitionInput): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test((input.checkedInOn ?? '').trim())
}

/** Change the planned end of a live stay, after checking nobody else holds the property for the new dates. */
export async function cmdExtendStay(d: AppData, ctx: CommandCtx, seq: number, input: { newEnd?: string; reason?: string }) {
  assertCan(ctx.user, 'act_on_placement')
  const { rec, p } = livePlacement(d, seq, ctx.now)
  const newEnd = (input.newEnd ?? '').trim()
  const issues = validateExtension(p, input, { today: ctx.today, occupancy: occupancyNow(d, ctx.now), property: d.properties.find(x => x.id === p.propertyId) })
  if (issues.some(i => i.severity === 'error')) throw new ValidationError(issues)
  return appendEvent(d, ctx, { rec }, { type: 'stay_extended', placementId: placementId(seq), previousEnd: p.currentEnd, newEnd, reason: input.reason!.trim() })
}

/**
 * Put the new address into a draft notice for a household with a safeguarding
 * flag. The drafts withhold it by default; this is the officer's deliberate,
 * recorded choice, per notice, with their reason. It does not send anything.
 */
export async function cmdReleaseNoticeAddress(d: AppData, ctx: CommandCtx, seq: number, input: { notice?: string; reason?: string }) {
  assertCan(ctx.user, 'act_on_placement')
  const rec = decisionAt(d, seq)
  const view = noticesOf(d.chain, rec, ctx.now)
  const notice = input.notice === 's208' || input.notice === 's213aa' ? input.notice : null
  const error = (message: string, path = 'release-reason') => new ValidationError([{ path, severity: 'error', message }])
  if (!notice) throw error('Choose which notice the address goes into.', 'release-notice')
  if (!view.applies[notice])
    throw error(notice === 's208' ? 'This placement has no notice to another council.' : 'This placement has no school and health notification.')
  if (view.ended) throw error(`No notice is drafted for this placement. ${view.ended}`)
  if (view.safeguarding.length === 0) throw error('The address is already in the draft: the household has no safeguarding flag.')
  if (view.releases[notice]) throw error(`The address is already included, record #${view.releases[notice]!.seq}.`)
  if ((input.reason ?? '').trim().length < RELEASE_REASON_MIN_CHARS)
    throw error(`Say why the recipient needs the address, and how you checked it is safe to send (at least ${RELEASE_REASON_MIN_CHARS} characters).`)
  return appendEvent(d, ctx, { rec }, { type: 'notice_address_released', notice, reason: input.reason!.trim() })
}

// ---------- Approvals ----------

/** A manager or head of service approves or rejects a decision's exceptions. Never the person who decided. */
export async function cmdDecideApproval(d: AppData, ctx: CommandCtx, seq: number, input: { outcome?: 'approved' | 'rejected'; reason?: string }) {
  const rec = decisionAt(d, seq)
  const dec = rec.snapshot.decision
  assertCan(ctx.user, 'approve_exception', { decidedByUserId: 'decidedBy' in dec ? dec.decidedBy.userId : undefined })
  const approval = approvalOf(d.chain, rec)
  const issues = validateApproval(approval, input, placementOf(d.chain, rec, ctx.now))
  if (issues.length) throw new ValidationError(issues)
  return appendEvent(d, ctx, { rec }, { type: 'approval', outcome: input.outcome!, exceptions: approval.exceptions, reason: input.reason!.trim() })
}

/**
 * "Placed out of hours, approval to follow": the one route past a missing
 * approval, for a household that cannot wait. It unblocks the placement and
 * puts an urgent approval in the managers' queue for the next working day.
 */
export async function cmdPlaceOutOfHours(d: AppData, ctx: CommandCtx, seq: number, input: { reason?: string }) {
  assertCan(ctx.user, 'act_on_placement')
  const { rec, p } = livePlacement(d, seq, ctx.now)
  const issues = validateDeferral(p.approval, p, input)
  if (issues.length) throw new ValidationError(issues)
  const policy = placementPolicyOf(rec.snapshot.ruleset)
  return appendEvent(
    d,
    ctx,
    { rec },
    {
      type: 'approval_deferred',
      exceptions: p.approval.exceptions,
      reason: input.reason!.trim(),
      approveBy: nextWorkingDayAt(ctx.now, policy.outOfHoursApprovalBy),
      duringWorkingHours: inWorkingHours(ctx.now),
    },
  )
}

// ---------- Tasks ----------

function openTask(d: AppData, ctx: CommandCtx, taskId: string): Task {
  const task = tasksFrom(d.chain, d.properties, activeRulesetOf(d), ctx.now).find(t => t.id === taskId)
  if (!task) throw new RefusedError('This task no longer exists: what triggered it has changed.')
  if (task.status !== 'open') throw new RefusedError(`This task is already ${task.status === 'done' ? 'done' : 'cancelled'}.`)
  return task
}

function taskAbout(d: AppData, task: Task): { rec: DecisionRecord } | { propertyId: string } {
  if (task.seq !== undefined) return { rec: decisionAt(d, task.seq) }
  return { propertyId: task.propertyId! }
}

/** Complete a task with evidence of what was done. */
export async function cmdCompleteTask(d: AppData, ctx: CommandCtx, taskId: string, input: { evidence?: string; reference?: string }) {
  const task = openTask(d, ctx, taskId)
  assertCan(ctx.user, 'complete_task', task.owner.kind === 'user' ? { taskOwnerUserId: task.owner.userId } : { taskOwnerRole: task.owner.role })
  if (task.closesBy === 'approval') throw new RefusedError('This task closes when a manager approves or rejects the exception.')
  const issues = validateCompletion(input)
  if (issues.length) throw new ValidationError(issues)
  return appendEvent(d, ctx, taskAbout(d, task), {
    type: 'task_completed',
    taskId,
    title: task.title,
    evidence: input.evidence!.trim(),
    reference: input.reference!.trim(),
  })
}

/** People and role queues a task can be given to: anyone who can complete tasks. */
export function taskOwnerChoices(d: Pick<AppData, 'staff'>): TaskOwner[] {
  const staff = staffOf(d)
  const users = staff.filter(u => can(u, 'complete_task')).map(u => ({ kind: 'user' as const, userId: u.id, name: u.name, role: u.role }))
  const roles = [...new Set(staff.filter(u => can(u, 'complete_task')).map(u => u.role))].map(role => ({ kind: 'role' as const, role }))
  return [...users, ...roles]
}

export async function cmdReassignTask(d: AppData, ctx: CommandCtx, taskId: string, input: { to?: TaskOwner | null; note?: string }) {
  assertCan(ctx.user, 'reassign_task')
  const task = openTask(d, ctx, taskId)
  const to = input.to ? (taskOwnerChoices(d).find(o => JSON.stringify(o) === JSON.stringify(input.to)) ?? null) : null
  const issues =
    input.to && !to
      ? [{ path: 'task-to', severity: 'error' as const, message: 'That person or queue cannot take tasks.' }]
      : validateReassign(task, to, input.note)
  if (issues.length) throw new ValidationError(issues)
  return appendEvent(d, ctx, taskAbout(d, task), { type: 'task_reassigned', taskId, title: task.title, from: task.owner, to: to!, note: input.note!.trim() })
}

export async function cmdCancelTask(d: AppData, ctx: CommandCtx, taskId: string, input: { reason?: string }) {
  assertCan(ctx.user, 'cancel_task')
  const task = openTask(d, ctx, taskId)
  if (task.closesBy === 'approval') throw new RefusedError('An approval cannot be cancelled: approve or reject the exception.')
  const issues = validateCancel(input.reason)
  if (issues.length) throw new ValidationError(issues)
  return appendEvent(d, ctx, taskAbout(d, task), { type: 'task_cancelled', taskId, title: task.title, reason: input.reason!.trim() })
}

// ---------- Staff (hosted mode) ----------

/**
 * Seal a change to someone's access. Hosted mode only: the server changes the
 * membership table and appends this record in the same transaction, so the
 * chain shows who gave or took away access, and when.
 */
export async function cmdRecordStaffChange(
  d: AppData,
  ctx: CommandCtx,
  input: { change: StaffChange; member: StaffMemberRef; previousRole?: StaffRole },
): Promise<{ data: AppData; record: ChainRecord<PlacementEvent> }> {
  assertCan(ctx.user, 'manage_staff')
  const { change, member, previousRole } = input
  return appendEvent(d, ctx, null, {
    type: 'staff_changed',
    change,
    member: { userId: member.userId, name: member.name, role: member.role, team: member.team },
    ...(previousRole ? { previousRole } : {}),
  })
}

export function nextVersion(v: string): string {
  const [maj, min] = v.split('.').map(Number)
  return `${maj}.${(min ?? 0) + 1}`
}

/** Seal a new policy version: the signed-in person signs it off, with an equality note. Shared by both publish routes. */
async function publishVersion(d: AppData, ctx: CommandCtx, draft: Ruleset, equalityNote: string): Promise<{ data: AppData; ruleset: HashedRuleset }> {
  if (equalityNote.trim().length < EQUALITY_NOTE_MIN_CHARS)
    throw new ValidationError([
      {
        path: 'equality',
        severity: 'error',
        message: `Record the equality assessment for this change (at least ${EQUALITY_NOTE_MIN_CHARS} characters): weights decide who gets placed where.`,
      },
    ])
  const actor = actorRef(ctx.user!)
  const latest = d.rulesets[d.rulesets.length - 1]
  const next = await hashRuleset({
    ...draft,
    version: nextVersion(latest.version),
    effectiveFrom: ctx.today,
    signOff: { by: actor.name, role: actor.roleLabel, at: ctx.now, equalityNote: equalityNote.trim(), actor },
    hash: undefined,
  })
  return { data: { ...d, rulesets: [...d.rulesets, next], activeVersion: next.version }, ruleset: next }
}

/**
 * Publish changed weights and rules. The subsidy table is not changed this
 * way: it changes only through `cmdPublishSubsidyTable`, with its checks and
 * citation, so no edited draft can label figures as official.
 */
export async function cmdPublishRuleset(d: AppData, ctx: CommandCtx, draft: Ruleset, equalityNote: string): Promise<{ data: AppData; ruleset: HashedRuleset }> {
  assertCan(ctx.user, 'publish_policy')
  if (canonicalize(draft.subsidy) !== canonicalize(activeRulesetOf(d).subsidy))
    throw new ValidationError([
      { path: 'subsidy', severity: 'error', message: 'The subsidy table changes only by importing it, with its source: it cannot be edited here.' },
    ])
  return sealPolicy(ctx, activeRulesetOf(d), await publishVersion(d, ctx, draft, equalityNote), 'policy')
}

/**
 * Hosted mode: a new policy version is also a sealed record in the council's
 * chain (who, when, which version replaced which, a short list of what
 * changed and, for the subsidy table, the file's fingerprint). The demo keeps
 * its behaviour: the signed version alone.
 */
async function sealPolicy(
  ctx: CommandCtx,
  before: HashedRuleset,
  r: { data: AppData; ruleset: HashedRuleset },
  kind: 'policy' | 'subsidy',
  fileSha256?: string,
): Promise<{ data: AppData; ruleset: HashedRuleset }> {
  if (!ctx.hosted) return r
  const changes = rulesetChanges(before as unknown as Record<string, unknown>, r.ruleset as unknown as Record<string, unknown>)
  const sealed = await appendEvent(r.data, ctx, null, {
    type: 'reference_data_changed',
    kind,
    summary: `Version ${r.ruleset.version} replaces ${before.version}.`,
    version: r.ruleset.version,
    previousVersion: before.version,
    rulesetHash: r.ruleset.hash!,
    changes,
    ...(fileSha256 ? { fileSha256 } : {}),
  })
  return { data: sealed.data, ruleset: r.ruleset }
}

/**
 * Load the official DWP January 2011 LHA table as a new signed policy
 * version. The same checks as the preview run here, so a table that fails
 * them is never published, whatever the screen did.
 */
export async function cmdPublishSubsidyTable(
  d: AppData,
  ctx: CommandCtx,
  input: SubsidyImportInput & { equalityNote?: string },
): Promise<{ data: AppData; ruleset: HashedRuleset }> {
  assertCan(ctx.user, 'publish_policy')
  const { issues, parsed } = validateSubsidyImport(input, ctx.today, brmaCounts(d.properties))
  if (issues.some(i => i.severity === 'error') || !parsed?.table) throw new ValidationError(issues)
  const active = activeRulesetOf(d)
  const citation = input.citation!.trim()
  const draft: Ruleset = {
    ...active,
    subsidy: {
      ...active.subsidy,
      lhaJan2011Weekly: parsed.table,
      status: 'official',
      citation,
      sourceDate: input.sourceDate!,
      loadedOn: ctx.today,
      source: `Official DWP January 2011 LHA rates: ${citation} (dated ${input.sourceDate}), loaded on ${ctx.today} by ${ctx.user!.name}.`,
    },
  }
  return sealPolicy(ctx, active, await publishVersion(d, ctx, draft, input.equalityNote ?? ''), 'subsidy', await sha256Hex(input.csv ?? ''))
}

export interface PropertyImportResult {
  data: AppData
  added: string[]
  updated: string[]
  removed: string[]
  /** Things to check that did not stop the import */
  warnings: string[]
}

/**
 * Change the inventory. Refused as a whole (nothing changes) if the new list
 * would take a room away from a hold, a booking or a household living there,
 * or has two properties with one id. Moving the supplier's availability dates
 * under a live stay is allowed, with a warning.
 */
export function cmdReplaceProperties(d: AppData, ctx: CommandCtx, props: Property[], mode: ImportMode, fileWarnings: string[] = []): PropertyImportResult {
  assertCan(ctx.user, 'edit_properties')
  if (mode !== 'add' && mode !== 'replace') throw new ValidationError([{ path: 'csv', severity: 'error', message: 'Choose whether to add or replace.' }])
  const seen = new Set<string>()
  const dup = props.find(p => (seen.has(p.id) ? true : (seen.add(p.id), false)))
  if (dup) throw new ValidationError([{ path: 'csv', severity: 'error', message: `Property id ${dup.id} appears more than once.` }])
  if (props.length === 0 && mode === 'replace')
    throw new ValidationError([{ path: 'csv', severity: 'error', message: 'Replacing the inventory with an empty list would remove every property.' }])
  const change = applyImport(d.properties, props, mode)
  const issues = validateInventoryChange(d.properties, change, occupancyNow(d, ctx.now), ctx.today)
  if (issues.some(i => i.severity === 'error')) throw new ValidationError(issues)
  const unknownSupplier = props.filter(p => !d.suppliers.some(s => s.id === p.supplierId))
  const warnings = [
    ...fileWarnings,
    ...issues.map(i => i.message),
    ...unknownSupplier.map(
      p => `${p.label} (${p.id}): supplier ${p.supplierId} is not on the supplier list, so the property is ruled out of searches until it is.`,
    ),
  ]
  return {
    data: { ...d, properties: change.next, propertiesVersion: `inventory ${ctx.now.slice(0, 16).replace('T', ' ')} (import by ${ctx.user!.name})` },
    added: change.added,
    updated: change.updated,
    removed: change.removed,
    warnings,
  }
}

/** Import a property list from CSV text. Every row is checked; any error refuses the whole file, with row numbers. */
export function cmdImportProperties(d: AppData, ctx: CommandCtx, input: { text: string; mode: ImportMode }): PropertyImportResult {
  assertCan(ctx.user, 'edit_properties')
  const r = parsePropertiesCsv(input.text ?? '', ctx.now, `${ctx.user!.name} (import)`)
  if (r.errors.length) throw new ValidationError(r.errors.map(message => ({ path: 'csv', severity: 'error' as const, message })))
  return cmdReplaceProperties(d, ctx, r.properties, input.mode, r.warnings)
}

// ---------- The council's shared reference data (hosted mode): preview, then apply exactly that ----------

async function sealed(p: Omit<ImportPreview, 'previewSha256'>): Promise<ImportPreview> {
  return { ...p, previewSha256: await sha256Hex(canonicalize(previewBody(p))) }
}

/** What importing this property file would do now. Changes nothing. */
export async function cmdPreviewPropertyImport(d: AppData, ctx: CommandCtx, input: { text: string; mode: ImportMode }): Promise<ImportPreview> {
  assertCan(ctx.user, 'edit_properties')
  if (input.mode !== 'add' && input.mode !== 'replace')
    throw new ValidationError([{ path: 'csv', severity: 'error', message: 'Choose whether to add or replace.' }])
  const text = input.text ?? ''
  const r = parsePropertiesCsv(text, ctx.now, `${ctx.user!.name} (import)`)
  return sealed(
    propertyImportPreview({
      current: d.properties,
      incoming: r.properties,
      mode: input.mode,
      rowErrors: r.errors,
      rowWarnings: r.warnings,
      occupancy: occupancyNow(d, ctx.now),
      today: ctx.today,
      suppliers: d.suppliers,
      fileSha256: await sha256Hex(text),
      rows: Math.max(0, text.split(/\r?\n/).filter(l => l.trim()).length - 1),
    }),
  )
}

function confirmMatches(now: ImportPreview, previewSha256: string | undefined) {
  if (!previewSha256 || !/^[0-9a-f]{64}$/.test(previewSha256))
    throw new ValidationError([{ path: 'csv', severity: 'error', message: 'Preview the import first, then confirm what the preview showed.' }])
  if (now.previewSha256 !== previewSha256)
    throw new FactsChangedError(
      `Nothing was imported: the data changed after your preview (now: ${previewSummary(now)}${now.refused.length ? ` ${now.refused.length} problem${now.refused.length === 1 ? '' : 's'}.` : ''}). Preview the file again and check what it would do.`,
    )
  if (now.refused.length) throw new ValidationError(now.refused.map(message => ({ path: 'csv', severity: 'error' as const, message })))
}

/**
 * Apply a property import the officer previewed. The preview is worked out
 * again on the data as it is now (under the council's lock in hosted mode);
 * if it is not exactly what was shown, nothing changes. The import is sealed
 * with who, when, the file's fingerprint and what changed.
 */
export async function cmdApplyPropertyImport(
  d: AppData,
  ctx: CommandCtx,
  input: { text: string; mode: ImportMode; previewSha256?: string },
): Promise<{ data: AppData; preview: ImportPreview; record: ChainRecord<PlacementEvent> }> {
  const preview = await cmdPreviewPropertyImport(d, ctx, input)
  confirmMatches(preview, input.previewSha256)
  const applied = cmdImportProperties(d, ctx, input)
  const record = await appendEvent(applied.data, ctx, null, {
    type: 'reference_data_changed',
    kind: 'properties',
    summary: previewSummary(preview),
    fileSha256: preview.fileSha256,
    mode: input.mode,
    added: preview.added.map(x => x.id),
    changed: preview.changed.map(x => x.id),
    removed: preview.removed.map(x => x.id),
    unchanged: preview.unchanged.length,
  })
  return { data: record.data, preview, record: record.record }
}

/** What importing this supplier file would do now. Changes nothing. */
export async function cmdPreviewSupplierImport(d: AppData, ctx: CommandCtx, input: { text: string }): Promise<ImportPreview> {
  assertCan(ctx.user, 'edit_properties')
  const text = input.text ?? ''
  const r = parseSuppliersCsv(text)
  return sealed(
    supplierImportPreview({
      current: d.suppliers,
      incoming: r.suppliers,
      rowErrors: r.errors,
      rowWarnings: r.warnings,
      properties: d.properties,
      fileSha256: await sha256Hex(text),
      rows: Math.max(0, text.split(/\r?\n/).filter(l => l.trim()).length - 1),
    }),
  )
}

/** Apply a supplier import exactly as previewed: added or updated by id, never deleted; sealed like a property import. */
export async function cmdApplySupplierImport(
  d: AppData,
  ctx: CommandCtx,
  input: { text: string; previewSha256?: string },
): Promise<{ data: AppData; preview: ImportPreview; record: ChainRecord<PlacementEvent> }> {
  const preview = await cmdPreviewSupplierImport(d, ctx, input)
  confirmMatches(preview, input.previewSha256)
  const incoming = parseSuppliersCsv(input.text).suppliers
  const ids = new Set(incoming.map(x => x.id))
  const suppliers = [...d.suppliers.filter(x => !ids.has(x.id)), ...incoming].sort((a, b) => a.id.localeCompare(b.id))
  const record = await appendEvent({ ...d, suppliers }, ctx, null, {
    type: 'reference_data_changed',
    kind: 'suppliers',
    summary: previewSummary(preview),
    fileSha256: preview.fileSha256,
    mode: 'add',
    added: preview.added.map(x => x.id),
    changed: preview.changed.map(x => x.id),
    unchanged: preview.unchanged.length,
  })
  return { data: record.data, preview, record: record.record }
}

export function cmdConfirmAvailability(d: AppData, ctx: CommandCtx, propertyId: string): AppData {
  assertCan(ctx.user, 'confirm_availability')
  if (!d.properties.some(p => p.id === propertyId)) throw new RefusedError('Property not found.')
  return {
    ...d,
    properties: d.properties.map(p => (p.id === propertyId ? { ...p, availabilityConfirmedAt: ctx.now, availabilityConfirmedBy: ctx.user!.name } : p)),
    propertiesVersion: `inventory ${ctx.now.slice(0, 16).replace('T', ' ')}`,
  }
}

/** Demo only: change record #1 without resealing it, so the seal check can show it. */
export function cmdTamper(d: AppData, ctx: CommandCtx): AppData {
  assertCan(ctx.user, 'run_tamper_demo')
  if (d.chain.length === 0 || d.tamperBackup) return d
  const target = d.chain[0]
  const altered: ChainPayload = structuredClone(target.snapshot)
  if (isDecisionSnapshot(altered)) altered.decision.reasonText = `${altered.decision.reasonText} [edited after the decision]`
  else altered.notes = [...altered.notes, '[edited after the event]']
  return {
    ...d,
    chain: d.chain.map(r => (r.seq === target.seq ? { ...r, snapshot: altered } : r)),
    tamperBackup: { seq: target.seq, snapshot: target.snapshot },
  }
}

export function cmdUndoTamper(d: AppData, ctx: CommandCtx): AppData {
  assertCan(ctx.user, 'run_tamper_demo')
  if (!d.tamperBackup) return d
  const b = d.tamperBackup
  return { ...d, chain: d.chain.map(r => (r.seq === b.seq ? { ...r, snapshot: b.snapshot } : r)), tamperBackup: undefined }
}

// ---------- Council systems: import and export ----------

/**
 * Read a household file for the officer to review on the form. Changes no
 * data and never searches: the officer presses "Find placements", and
 * runSearch validates the household again then. Who imported it, and when,
 * is stamped here from the session and travels with the household.
 */
export function cmdImportHousehold(d: AppData, ctx: CommandCtx, text: string): HouseholdImport & { issues: Issue[] } {
  assertCan(ctx.user, 'import_household')
  const r = parseHouseholdImport(text)
  if (!r.household) return { ...r, issues: [] }
  const household: Household = {
    ...r.household,
    importedFrom: {
      format: 'placement-household/1',
      ...(r.source.system ? { system: r.source.system } : {}),
      ...(r.source.exportedAt ? { exportedAt: r.source.exportedAt } : {}),
      importedBy: actorRef(ctx.user!),
      importedAt: ctx.now,
    },
  }
  return { ...r, household, issues: validateHousehold(household, ctx.today, { openCases: openCases(d, ctx.now) }) }
}

export type ExportRequest =
  | { format: 'decision_json' | 'case_note'; seq: number; delivery: 'download' | 'clipboard' }
  | { format: 'audit_pdf'; seq: number; delivery: 'download'; contentSha256: string }
  | { format: 'placements_csv'; delivery: 'download' | 'clipboard' }

/**
 * Every export is recorded before it is handed over: who, when, what, how,
 * and a SHA-256 fingerprint of exactly what left. The content is built here
 * from sealed records, so nothing can be exported without its record. (The
 * PDF is rendered in the browser; its fingerprint is passed in.)
 */
export async function cmdExport(
  d: AppData,
  ctx: CommandCtx,
  req: ExportRequest,
): Promise<{ data: AppData; record: ChainRecord<PlacementEvent>; content: string | null; fileName: string }> {
  assertCan(ctx.user, 'export_records')
  if (req.format === 'placements_csv') {
    const { text, rows } = placementsCsv(d.chain, ctx.now)
    const sealed = await appendEvent(d, ctx, null, {
      type: 'records_exported',
      format: req.format,
      delivery: req.delivery,
      contentSha256: await sha256Hex(text),
      records: rows,
    })
    return { ...sealed, content: text, fileName: exportFileName(req.format, null, ctx.now) }
  }
  const rec = decisionAt(d, req.seq)
  let content: string | null = null
  let hash: string
  if (req.format === 'audit_pdf') {
    if (!/^[0-9a-f]{64}$/.test(req.contentSha256)) throw new RefusedError('The PDF’s fingerprint is missing.')
    hash = req.contentSha256
  } else {
    content = req.format === 'decision_json' ? decisionJson(rec) : caseNoteText(d.chain, rec, ctx.now)
    hash = await sha256Hex(content)
  }
  const sealed = await appendEvent(d, ctx, { rec }, { type: 'records_exported', format: req.format, delivery: req.delivery, contentSha256: hash })
  return { ...sealed, content, fileName: exportFileName(req.format, rec, ctx.now) }
}
