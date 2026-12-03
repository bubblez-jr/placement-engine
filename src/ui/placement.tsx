import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useApp } from '../store/app'
import { useNav } from '../store/nav'
import { useUser } from '../auth/session'
import { taskOwnerChoices } from '../store/commands'
import { describeEvent } from '../audit/records'
import type { ChainRecord, DecisionRecord } from '../audit/chain'
import type { PlacementEvent } from '../audit/snapshot'
import { daysBetween, formatDate, formatDateTime, formatUkTimeOn, ukDate } from '../engine/dates'
import { EMERGENCY_REASON_LABEL, MOVE_ON_ROUTE_LABEL } from '../engine/decision'
import { check } from '../engine/permissions'
import {
  ACTION_LABEL,
  approvalBlock,
  approvalPending,
  DEFERRAL_MIN_CHARS,
  DESTINATION_LABEL,
  endedWhy,
  LIFECYCLE,
  LIVE,
  MIN_REASON_CHARS,
  nextActions,
  OFFER_METHOD_LABEL,
  sharedStayDay,
  sixWeekLimit,
  sixWeekLimitText,
  STATE_LABEL,
  validateApproval,
  validateDeferral,
  validateExtension,
  validateTransition,
  type ApprovalView,
  type Placement,
  type TransitionInput,
} from '../engine/placement'
import { EXCEPTION_LABEL } from '../engine/policy'
import { quoted } from '../engine/text'
import { dueText, ESCALATION_LABEL, ownerLabel, TASK_KIND_LABEL, validateCancel, validateCompletion, validateReassign, type Task } from '../engine/tasks'
import { ROLE_LABEL } from '../engine/permissions'
import type { FollowsLink, Issue, MoveOutDestination, OfferMethod, PlacementAction, PlacementLink, PlacementState, TaskOwner } from '../engine/types'
import { allMovesFrom, canFindMove, ENDED_BEFORE_MOVE_IN, movesFrom, validateTransferMoveIn } from '../engine/transfer'
import { isRealDate, ValidationError } from '../engine/validate'
import { ErrorSummary, Field, FieldError, fieldA11y, NotAllowed, WarningList } from './bits'
import { Icon } from './icons'

// Pieces shared by the placement page, the Tasks and Approvals screens and the
// overview. Every rule shown here is checked again by the store; the screens
// only present it.

/** A form that shows its issues on submit, then live; the summary takes focus; store refusals are shown in the same way. */
export function ActionForm({
  id,
  validate,
  onSubmit,
  submitLabel,
  onCancel,
  children,
  intro,
}: {
  id: string
  validate: () => Issue[]
  onSubmit: () => Promise<unknown>
  submitLabel: string
  onCancel?: () => void
  children: (issues: Issue[]) => ReactNode
  intro?: ReactNode
}) {
  const [shown, setShown] = useState(false)
  const [serverIssues, setServerIssues] = useState<Issue[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [focus, setFocus] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (focus) ref.current?.focus()
  }, [focus])
  const issues = shown ? (serverIssues.length ? serverIssues : validate()) : []
  return (
    <form
      id={id}
      noValidate
      className="grid gap-3 rounded-lg border border-rule bg-surface p-3 sm:p-4"
      onSubmit={async e => {
        e.preventDefault()
        setError(null)
        setServerIssues([])
        const found = validate()
        setShown(true)
        if (found.some(i => i.severity === 'error')) return setFocus(n => n + 1)
        setBusy(true)
        try {
          await onSubmit()
        } catch (err) {
          if (err instanceof ValidationError) {
            setServerIssues(err.issues)
            setFocus(n => n + 1)
          } else setError((err as Error).message)
        } finally {
          setBusy(false)
        }
      }}
    >
      {intro && <div className="text-sm text-muted">{intro}</div>}
      <ErrorSummary ref={ref} id={`${id}-errors`} issues={issues} />
      {children(issues)}
      {error && (
        <p role="alert" className="rounded-md border border-bad bg-bad-soft px-3 py-2 text-bad">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Sealing…' : submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  )
}

function TextArea({
  id,
  label,
  value,
  onChange,
  issues,
  hint,
  placeholder,
}: {
  id: string
  label: string
  value: string
  onChange: (v: string) => void
  issues: Issue[]
  hint?: string
  placeholder?: string
}) {
  return (
    <Field id={id} label={label} issues={issues} hint={hint}>
      <textarea
        {...fieldA11y(id, issues, hint ? `${id}-hint` : undefined)}
        className="input min-h-16"
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
      />
    </Field>
  )
}

function TextInput({
  id,
  label,
  value,
  onChange,
  issues,
  type = 'text',
  className = '',
}: {
  id: string
  label: string
  value: string
  onChange: (v: string) => void
  issues: Issue[]
  type?: string
  className?: string
}) {
  return (
    <Field id={id} label={label} issues={issues} className={className}>
      <input {...fieldA11y(id, issues)} type={type} className="input" value={value} onChange={e => onChange(e.target.value)} />
    </Field>
  )
}

// ---------- Status ----------

const STATE_CHIP: Record<PlacementState, string> = {
  held: 'chip-accent',
  provider_confirmed: 'chip-accent',
  offered: 'chip-accent',
  accepted: 'chip-accent',
  checked_in: 'chip-good',
  moved_out: 'chip-plain',
  refused: 'chip-warn',
  cancelled: 'chip-plain',
  hold_expired: 'chip-bad',
}

export function StateChip({ state }: { state: PlacementState }) {
  return <span className={`chip ${STATE_CHIP[state]}`}>{STATE_LABEL[state]}</span>
}

export function ApprovalChip({ a, p }: { a: ApprovalView; p?: Pick<Placement, 'state'> | null }) {
  if (a.status === 'not_required') return null
  // Waiting on a placement that has ended: there is nothing left to approve, so no chip says otherwise.
  if ((a.status === 'awaiting' || a.status === 'out_of_hours') && p !== undefined && !approvalPending(a, p)) return null
  if (a.status === 'awaiting') return <span className="chip chip-warn">Awaiting approval</span>
  if (a.status === 'out_of_hours') return <span className="chip chip-bad">Placed out of hours: approval to follow</span>
  return (
    <span className={`chip ${a.status === 'approved' ? 'chip-good' : 'chip-bad'}`}>
      {a.status === 'approved' ? 'Exception approved' : 'Exception rejected'}
    </span>
  )
}

/** "Held until 10:00 on 3 Nov (5 h left)" */
export function holdText(p: Placement, now: string): string {
  const hours = (new Date(p.holdUntil).getTime() - new Date(now).getTime()) / 3_600_000
  if (hours <= 0) return `The hold ended at ${formatUkTimeOn(p.holdUntil)}`
  return `Held until ${formatUkTimeOn(p.holdUntil)} (${hours < 1 ? 'under an hour' : `${Math.floor(hours)} h`} left)`
}

/** The six steps of a placement, with when each was reached. */
export function Stepper({ p }: { p: Placement }) {
  const reached = new Map<PlacementState, { at: string; by: string }>([['held', { at: p.decidedAt, by: p.decidedByName }]])
  for (const s of p.steps) reached.set(s.to, { at: s.at, by: s.actor.name })
  const onPath = LIFECYCLE.includes(p.state)
  const current = onPath ? p.state : null
  return (
    <div className="grid gap-3">
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" aria-label="Placement steps">
        {LIFECYCLE.map((st, i) => {
          const r = reached.get(st)
          const isCurrent = st === current
          const done = !!r && !isCurrent
          return (
            <li
              key={st}
              aria-current={isCurrent ? 'step' : undefined}
              className={`flex items-start gap-2 rounded-lg border p-2 ${isCurrent ? 'border-accent bg-accent-soft' : 'border-rule'}`}
            >
              <span
                className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[0.7rem] font-bold ${done ? 'bg-good-soft text-good' : isCurrent ? 'bg-accent text-accent-ink' : 'bg-sunken text-faint'}`}
                aria-hidden="true"
              >
                {done ? <Icon name="check" size={12} /> : i + 1}
              </span>
              <span className="min-w-0">
                <span className={`block text-sm font-semibold ${r ? '' : 'text-faint'}`}>{STATE_LABEL[st]}</span>
                <span className="block text-xs text-muted">{r ? formatDateTime(r.at) : 'Not yet'}</span>
                {done && <span className="sr-only">Done</span>}
                {isCurrent && <span className="sr-only">Current step</span>}
              </span>
            </li>
          )
        })}
      </ol>
      {!onPath && (
        <p className={`callout ${p.state === 'hold_expired' ? 'border-bad bg-bad-soft' : 'border-warn bg-warn-soft'}`}>
          <b>{STATE_LABEL[p.state]}.</b>{' '}
          {p.state === 'refused' &&
            p.refusal &&
            `The household said: ${quoted(p.refusal.reason)} Recorded by ${p.refusal.actor.name}, ${formatDateTime(p.refusal.at)}.`}
          {p.state === 'cancelled' && p.cancellation && `${p.cancellation.reason} (${p.cancellation.actor.name}, ${formatDateTime(p.cancellation.at)}).`}
          {p.state === 'hold_expired' &&
            `Nobody recorded the provider’s confirmation before the hold ended at ${formatUkTimeOn(p.holdUntil)}, so the property is free for other cases.`}
        </p>
      )}
    </div>
  )
}

/** The day counter for a family in shared accommodation. */
export function SharedStayCounter({ p, now }: { p: Placement; now: string }) {
  const s = sharedStayDay(p, now)
  if (!s) return null
  const pct = Math.min(100, (s.day / s.limit) * 100)
  const tone = s.breached ? 'var(--bad)' : s.day >= 35 ? 'var(--warn)' : 'var(--accent)'
  return (
    <div className="grid gap-2" id="shared-stay-counter">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-semibold">
          {s.breached ? (
            <span className="text-bad">
              Over the limit: {s.day} days used of {s.limit}
            </span>
          ) : (
            <>
              {s.day} of {s.limit} days used in shared accommodation
            </>
          )}
          {s.ended && <span className="font-normal text-muted"> (moved out {formatDate(p.movedOutOn!)})</span>}
        </span>
        <span className="text-xs text-muted" id="shared-stay-limit">
          Six-week limit {sixWeekLimitText(sixWeekLimit(p))}
        </span>
      </div>
      <div className="h-2.5 rounded-full bg-sunken" role="img" aria-label={`${s.day} of ${s.limit} days used`}>
        <div className="h-full rounded-full" style={{ width: `${pct}%`, background: tone }} />
      </div>
    </div>
  )
}

/** Emergency reason and move-on plan, as sealed. */
export function MoveOnPlanView({ p }: { p: Placement }) {
  if (!p.sixWeekRule) return null
  if (!p.moveOnPlan || !p.emergency)
    return (
      <p className="text-sm text-muted">This decision was recorded under the earlier version, before an emergency reason and move-on plan were required.</p>
    )
  const m = p.moveOnPlan
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      {p.transferredTo && (
        <div className="sm:col-span-2">
          <dt className="eyebrow">Move-on plan completed</dt>
          <dd className="mt-0.5 text-good">
            Moved to {p.transferredTo.propertyLabel} on {formatDate(p.transferredTo.on)} (record #{p.transferredTo.recordSeq}). The six-week count stopped on
            that date.
          </dd>
        </div>
      )}
      <div>
        <dt className="eyebrow">Emergency reason</dt>
        <dd className="mt-0.5">
          {EMERGENCY_REASON_LABEL[p.emergency.reasonCode]}. “{p.emergency.reasonText}”
        </dd>
      </div>
      <div>
        <dt className="eyebrow">Move-on plan</dt>
        <dd className="mt-0.5">
          Move by <b>{formatDate(m.targetDate)}</b> to {MOVE_ON_ROUTE_LABEL[m.route].toLowerCase()}
          {m.routeNote ? ` (${m.routeNote})` : ''}. Owner: <b>{m.owner.name}</b>.
        </dd>
      </div>
    </dl>
  )
}

// ---------- Next action ----------

const empty: Omit<TransitionInput, 'action'> = {}

export function PlacementActions({ p }: { p: Placement }) {
  const { transition, now, placements } = useApp()
  const source = p.transferFrom ? (placements.find(x => x.seq === p.transferFrom!.seq) ?? null) : null
  const closesSource = !!source && source.state === 'checked_in'
  const user = useUser()
  const [open, setOpen] = useState<PlacementAction | null>(null)
  const [v, setV] = useState<Omit<TransitionInput, 'action'>>(empty)
  const [saved, setDone] = useState<{ seq: number; text: string } | null>(null)
  // A "saved" line shows only while its record is the latest about this placement.
  const done = saved && saved.seq === latestRecordSeq(p) ? saved.text : null
  // The step's form closes once it is saved, taking focus with it: focus moves to the line saying it was saved.
  useEffect(() => {
    if (done) document.getElementById('placement-actions-saved')?.focus()
  }, [done])
  const allowed = check(user, 'act_on_placement')
  const actions = nextActions(p)
  const set = (patch: Partial<TransitionInput>) => setV(x => ({ ...x, ...patch }))
  const today = ukDate(now)

  if (actions.length === 0)
    return (
      <div className="grid gap-1">
        {done && (
          <p role="status" tabIndex={-1} className="text-sm text-good" id="placement-actions-saved">
            {done}
          </p>
        )}
        <p className="text-sm text-muted">
          {p.state === 'moved_out'
            ? 'The household has moved out. Nothing more to do on this placement.'
            : 'This placement is closed. Nothing more can be recorded on it.'}
        </p>
      </div>
    )
  if (!allowed.ok) return <NotAllowed reason={allowed.reason} />

  const start = (a: PlacementAction) => {
    setOpen(a)
    setDone(null)
    setV(a === 'check_in' ? { checkedInOn: today } : a === 'move_out' ? { movedOutOn: today } : empty)
  }
  const input: TransitionInput = { action: open ?? 'accept', ...v }
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2">
        {actions.map(a => {
          const blocked = approvalBlock(p, a)
          return (
            <button
              key={a}
              id={`act-${a}`}
              type="button"
              className={`btn ${a === actions[0] && !blocked ? 'btn-primary' : ''}`}
              disabled={!!blocked}
              aria-describedby={blocked ? 'approval-block' : undefined}
              onClick={() => start(a)}
            >
              {ACTION_LABEL[a]}
            </button>
          )
        })}
      </div>
      {actions.some(a => approvalBlock(p, a)) && (
        <p id="approval-block" className="flex items-start gap-2 text-sm text-warn">
          <Icon name="lock" size={15} className="mt-[3px] shrink-0" />
          {approvalBlock(p, actions.find(a => approvalBlock(p, a))!)}
        </p>
      )}
      {done && (
        <p role="status" tabIndex={-1} className="text-sm text-good" id="placement-actions-saved">
          {done}
        </p>
      )}
      {open && (
        <ActionForm
          key={open}
          id="placement-step"
          submitLabel={ACTION_LABEL[open]}
          onCancel={() => {
            const back = open
            setOpen(null)
            requestAnimationFrame(() => document.getElementById(`act-${back}`)?.focus())
          }}
          validate={() => {
            const own = validateTransition(p, input, now)
            return open === 'check_in' && !own.length ? validateTransferMoveIn(source, (input.checkedInOn ?? '').trim()) : own
          }}
          onSubmit={async () => {
            const r = await transition(p.seq, input)
            setOpen(null)
            setDone({ seq: r.seq, text: `Saved as record #${r.seq}.` })
          }}
          intro={
            open === 'check_in' && closesSource
              ? `This adds a sealed record with your name and the time. It also closes the placement at ${source!.propertyLabel} as moved out on the same date (a transfer), so the household is never without a room on the record.`
              : 'This adds a sealed record with your name and the time. The decision record is not changed.'
          }
        >
          {issues => (
            <>
              <FieldError id="pl-action" issues={issues} />
              {open === 'confirm_provider' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextInput
                    id="pl-contactName"
                    label="Who confirmed at the provider"
                    value={v.contactName ?? ''}
                    onChange={x => set({ contactName: x })}
                    issues={issues}
                  />
                  <TextInput
                    id="pl-providerReference"
                    label="Provider’s booking reference"
                    value={v.providerReference ?? ''}
                    onChange={x => set({ providerReference: x })}
                    issues={issues}
                  />
                  <TextInput
                    id="pl-unitReference"
                    label="Room or unit, if the provider gave one (optional)"
                    value={v.unitReference ?? ''}
                    onChange={x => set({ unitReference: x })}
                    issues={issues}
                  />
                </div>
              )}
              {open === 'offer' && (
                <>
                  <fieldset className="grid gap-1.5" aria-describedby={issues.some(i => i.path === 'pl-method') ? 'pl-method-error' : undefined}>
                    <legend className="mb-1 text-[0.8rem] font-semibold text-muted">How the offer was made</legend>
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                      {(Object.keys(OFFER_METHOD_LABEL) as OfferMethod[]).map((m, i) => (
                        <label key={m} className="flex items-center gap-1.5">
                          <input
                            id={i === 0 ? 'pl-method' : `pl-method-${m}`}
                            type="radio"
                            name="pl-method"
                            checked={v.method === m}
                            onChange={() => set({ method: m })}
                          />
                          {OFFER_METHOD_LABEL[m]}
                        </label>
                      ))}
                    </div>
                    <FieldError id="pl-method" issues={issues} />
                  </fieldset>
                  <TextArea id="pl-note" label="Note (optional)" value={v.note ?? ''} onChange={x => set({ note: x })} issues={issues} />
                </>
              )}
              {open === 'accept' && <TextArea id="pl-note" label="Note (optional)" value={v.note ?? ''} onChange={x => set({ note: x })} issues={issues} />}
              {open === 'refuse' && (
                <TextArea
                  id="pl-householdReason"
                  label="The household’s reason, in their words"
                  hint="Recorded as said. A manager reviews every refusal; this product draws no conclusion from it."
                  value={v.householdReason ?? ''}
                  onChange={x => set({ householdReason: x })}
                  issues={issues}
                />
              )}
              {open === 'check_in' && (
                <TextInput
                  id="pl-checkedInOn"
                  type="date"
                  className="max-w-xs"
                  label="Date they moved in"
                  value={v.checkedInOn ?? ''}
                  onChange={x => set({ checkedInOn: x })}
                  issues={issues}
                />
              )}
              {open === 'move_out' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextInput
                    id="pl-movedOutOn"
                    type="date"
                    label="Date they moved out"
                    value={v.movedOutOn ?? ''}
                    onChange={x => set({ movedOutOn: x })}
                    issues={issues}
                  />
                  <Field id="pl-destination" label="Where they went" issues={issues}>
                    <select
                      {...fieldA11y('pl-destination', issues)}
                      className="input"
                      value={v.destination ?? ''}
                      onChange={e => set({ destination: e.target.value as MoveOutDestination })}
                    >
                      <option value="">Choose…</option>
                      {(Object.keys(DESTINATION_LABEL) as MoveOutDestination[]).map(k => (
                        <option key={k} value={k}>
                          {DESTINATION_LABEL[k]}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <TextInput id="pl-moveReason" label="Why they moved out" value={v.reason ?? ''} onChange={x => set({ reason: x })} issues={issues} />
                  {v.destination === 'other' && (
                    <TextInput
                      id="pl-destinationNote"
                      label="Where, in a few words"
                      value={v.destinationNote ?? ''}
                      onChange={x => set({ destinationNote: x })}
                      issues={issues}
                    />
                  )}
                </div>
              )}
              {open === 'cancel' && (
                <TextArea
                  id="pl-cancelReason"
                  label="Why the placement is cancelled"
                  value={v.reason ?? ''}
                  onChange={x => set({ reason: x })}
                  issues={issues}
                />
              )}
            </>
          )}
        </ActionForm>
      )}
    </div>
  )
}

/** "Placed out of hours, approval to follow". */
export function OutOfHours({ p }: { p: Placement }) {
  const { placeOutOfHours } = useApp()
  const user = useUser()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  if (p.approval.status !== 'awaiting' || !LIVE.includes(p.state)) return null
  const allowed = check(user, 'act_on_placement')
  if (!allowed.ok) return null
  if (!open)
    return (
      <div className="grid gap-1">
        <div>
          <button id="out-of-hours" type="button" className="btn" onClick={() => setOpen(true)}>
            Placed out of hours, approval to follow
          </button>
        </div>
        <p className="text-xs text-muted">
          Only for a household that cannot wait for a manager. It is shown prominently on this record and a manager must approve by 10:00 the next working day.
        </p>
      </div>
    )
  return (
    <ActionForm
      id="ooh-form"
      submitLabel="Go ahead, approval to follow"
      onCancel={() => setOpen(false)}
      validate={() => validateDeferral(p.approval, p, { reason })}
      onSubmit={async () => {
        await placeOutOfHours(p.seq, { reason })
        setOpen(false)
      }}
      intro="The provider confirmation, offer and move-in are unblocked now. An urgent task goes to the managers’ queue, due 10:00 the next working day."
    >
      {issues => (
        <TextArea
          id="ooh-reason"
          label="Why the household could not wait for a manager"
          hint={`At least ${DEFERRAL_MIN_CHARS} characters.`}
          value={reason}
          onChange={setReason}
          issues={issues}
        />
      )}
    </ActionForm>
  )
}

/** The sequence number of the latest record about a placement, so a "saved" message only shows while it is still the latest. */
export function latestRecordSeq(p: Placement): number {
  return Math.max(p.seq, ...p.steps.map(x => x.seq), ...p.extensions.map(x => x.seq))
}

/** The planned stay as it stands, for every state (a held placement too), with how it changed. */
export function PlannedStay({ p }: { p: Placement }) {
  const start = p.checkedInOn ?? p.startDate
  const end = p.movedOutOn ?? p.currentEnd
  const nights = daysBetween(start, end)
  const last = p.extensions[p.extensions.length - 1]
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2" id="planned-stay">
      <div>
        <dt className="eyebrow">{p.movedOutOn ? 'Stay' : 'Planned stay'}</dt>
        <dd className="num mt-0.5">
          <b>
            {formatDate(start)} to {formatDate(end)}
          </b>{' '}
          ({nights} night{nights === 1 ? '' : 's'})
          {p.movedOutOn && p.movedOutOn !== p.currentEnd ? `. It was planned to end on ${formatDate(p.currentEnd)}.` : ''}
          {last && (
            <span className="block text-xs text-muted">
              Planned end changed {p.extensions.length === 1 ? 'once' : `${p.extensions.length} times`}, last by {last.actor.name} on {formatDateTime(last.at)}.
              At the decision it was {formatDate(p.plannedEnd)}.
            </span>
          )}
        </dd>
      </div>
      {p.unitReference && (
        <div>
          <dt className="eyebrow">Room or unit</dt>
          <dd className="mt-0.5">{p.unitReference} (as the provider gave it)</dd>
        </div>
      )}
    </dl>
  )
}

/** Change the planned end of a live stay: shorten or extend it. */
export function ExtendStay({ p }: { p: Placement }) {
  const { extendStay, occupancy, data, now } = useApp()
  const user = useUser()
  const [open, setOpen] = useState(false)
  const [newEnd, setNewEnd] = useState('')
  const [reason, setReason] = useState('')
  const [saved, setSaved] = useState<{ seq: number; text: string } | null>(null)
  const ctx = { today: ukDate(now), occupancy, property: data.properties.find(x => x.id === p.propertyId) }
  const savedNote =
    saved && saved.seq === latestRecordSeq(p) ? (
      <p role="status" id="extend-saved" className="flex items-start gap-1.5 text-sm text-good">
        <Icon name="check" size={15} className="mt-[3px] shrink-0" />
        {saved.text}
      </p>
    ) : null
  if (!LIVE.includes(p.state) || !check(user, 'act_on_placement').ok) return savedNote
  if (!open)
    return (
      <div className="grid gap-2">
        <div>
          <button id="extend-stay" type="button" className="btn" onClick={() => (setOpen(true), setNewEnd(p.currentEnd), setReason(''), setSaved(null))}>
            Change the planned end
          </button>
        </div>
        {savedNote}
      </div>
    )
  const live = isRealDate(newEnd) ? validateExtension(p, { newEnd, reason: 'x'.repeat(MIN_REASON_CHARS) }, ctx) : []
  return (
    <ActionForm
      id="extend-form"
      submitLabel="Save the new end date"
      onCancel={() => setOpen(false)}
      validate={() => validateExtension(p, { newEnd, reason }, ctx)}
      onSubmit={async () => {
        const previous = p.currentEnd
        const r = await extendStay(p.seq, { newEnd, reason })
        setSaved({ seq: r.seq, text: `Planned end changed from ${formatDate(previous)} to ${formatDate(newEnd)}. Saved as record #${r.seq}.` })
        setOpen(false)
      }}
      intro="Shorten or extend the stay. This adds a sealed record with your name, the time and your reason; the decision record is not changed. A longer stay is checked against everyone else’s holds and bookings for this property."
    >
      {issues => (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              id="ext-newEnd"
              label="New planned end"
              issues={issues}
              hint={`Now ${formatDate(p.currentEnd)}. The stay ${p.checkedInOn ? 'started' : 'starts'} on ${formatDate(p.checkedInOn ?? p.startDate)}.`}
            >
              <input
                {...fieldA11y('ext-newEnd', issues, 'ext-newEnd-hint')}
                type="date"
                className="input"
                value={newEnd}
                onChange={e => setNewEnd(e.target.value)}
              />
            </Field>
            <TextInput id="ext-reason" label="Reason for the change" value={reason} onChange={setReason} issues={issues} />
          </div>
          <WarningList issues={live} title="Check before you save" />
        </>
      )}
    </ActionForm>
  )
}

// ---------- Transfers and linked searches ----------

const ENDED_AS: Record<FollowsLink['endedAs'], string> = { refused: 'refused offer', cancelled: 'cancelled placement', hold_expired: 'lapsed hold' }

/**
 * Says what a search or decision is linked to: the live placement a move
 * replaces, and the earlier offer it follows. Takes sealed links, or record
 * numbers (on the form, before anything is sealed).
 */
export function SearchLinkNote({
  transferFrom,
  follows,
  here,
}: {
  transferFrom?: PlacementLink | number
  follows?: FollowsLink | number
  /** The decision this note is on, if any: the move is told in the past tense once the household has moved here */
  here?: number
}) {
  const { placements } = useApp()
  const { go } = useNav()
  const label = (x: PlacementLink | number) =>
    typeof x === 'number' ? (placements.find(p => p.seq === x)?.propertyLabel ?? `decision #${x}`) : x.propertyLabel
  const seqOf = (x: PlacementLink | number) => (typeof x === 'number' ? x : x.seq)
  const endedAs = (x: FollowsLink | number): FollowsLink['endedAs'] | null => {
    if (typeof x !== 'number') return x.endedAs
    const st = placements.find(p => p.seq === x)?.state
    return st === 'refused' || st === 'cancelled' || st === 'hold_expired' ? st : null
  }
  if (transferFrom === undefined && follows === undefined) return null
  const done = transferFrom !== undefined ? placements.find(p => p.seq === seqOf(transferFrom))?.transferredTo : undefined
  const moved = done && here !== undefined && done.seq === here ? done : undefined
  const open = (x: PlacementLink | number) => (
    <button type="button" className="link" onClick={() => go({ view: 'decision', seq: seqOf(x) })}>
      decision #{seqOf(x)}
    </button>
  )
  return (
    <div className="callout border-accent bg-accent-soft text-sm" id="link" tabIndex={-1}>
      {transferFrom !== undefined &&
        (moved ? (
          <p>
            <b>
              Moved here from {label(transferFrom)} on {formatDate(moved.on)}
            </b>{' '}
            ({open(transferFrom)}). That placement was closed in the same step as the move-in here.
          </p>
        ) : (
          <p>
            <b>A move for the household now at {label(transferFrom)}</b> ({open(transferFrom)}). That placement stays live, and keeps its room, until the
            household moves in to the new one. Recording that move-in closes it on the same date.
          </p>
        ))}
      {follows !== undefined && (
        <p className={transferFrom !== undefined ? 'mt-1' : ''}>
          <b>
            After the {ENDED_AS[endedAs(follows) ?? 'refused']} of {label(follows)}
          </b>{' '}
          ({open(follows)}). The record of this search keeps that link.
        </p>
      )}
    </div>
  )
}

/**
 * On a placement page: "Find a move" for a household that has moved in; the
 * move in progress; where the household moved to; or, for an offer that ended
 * before move-in, a new search for the same case.
 */
export function MovePanel({ p }: { p: Placement }) {
  const { placements } = useApp()
  const { go } = useNav()
  const user = useUser()
  const canSearch = check(user, 'run_search')
  const moves = allMovesFrom(placements, p.seq)
  const pending = movesFrom(placements, p.seq)[0]
  const ended = (ENDED_BEFORE_MOVE_IN as readonly string[]).includes(p.state)
  const source = p.transferFrom ? placements.find(x => x.seq === p.transferFrom!.seq) : undefined
  const sourceLive =
    source &&
    canFindMove(
      source,
      placements.filter(x => x.seq !== p.seq),
    ).ok
  const findMove = canFindMove(p, placements)
  const openRec = (seq: number, text: string) => (
    <button type="button" className="link" onClick={() => go({ view: 'decision', seq })}>
      {text}
    </button>
  )
  const rows: ReactNode[] = []
  if (p.transferredTo)
    rows.push(
      <p key="to" className="text-sm">
        <b>
          Moved to {p.transferredTo.propertyLabel} on {formatDate(p.transferredTo.on)}
        </b>{' '}
        ({openRec(p.transferredTo.seq, `decision #${p.transferredTo.seq}`)}). This placement was closed in the same step as that move-in.
      </p>,
    )
  if (pending)
    rows.push(
      <p key="pending" className="text-sm" id="move-in-progress">
        <b>A move is in progress:</b> {pending.propertyLabel}, {openRec(pending.seq, `decision #${pending.seq}`)} ({STATE_LABEL[pending.state].toLowerCase()}).
        The household keeps this room until they move in there.
      </p>,
    )
  const lapsed = moves.filter(m => m !== pending && !m.transferredTo && m.state !== 'checked_in' && m.state !== 'moved_out')
  if (lapsed.length > 0)
    rows.push(
      <p key="lapsed" className="text-xs text-muted">
        Earlier moves looked at and not taken:{' '}
        {lapsed.map((m, i) => (
          <span key={m.seq}>
            {i > 0 && ', '}
            {m.propertyLabel} ({STATE_LABEL[m.state].toLowerCase()}, {openRec(m.seq, `#${m.seq}`)})
          </span>
        ))}
        .
      </p>,
    )
  const action =
    p.state === 'checked_in' ? (
      findMove.ok ? (
        canSearch.ok ? (
          <div className="grid gap-1">
            <div>
              <button id="find-move" type="button" className="btn btn-primary" onClick={() => go({ view: 'new', transferFrom: p.seq })}>
                <Icon name="arrow-right" size={16} />
                Find a move
              </button>
            </div>
            <p className="text-xs text-muted">
              Search for somewhere else for this household{p.sixWeekRule ? ', out of shared accommodation' : ''}. They keep this room until they move in to the
              new placement.
            </p>
          </div>
        ) : (
          <NotAllowed reason={`${canSearch.reason} An officer or manager finds a move.`} />
        )
      ) : null
    ) : ended && canSearch.ok ? (
      <div className="grid gap-1">
        <div>
          <button
            id="search-again"
            type="button"
            className="btn btn-primary"
            onClick={() => go({ view: 'new', follows: p.seq, ...(sourceLive ? { transferFrom: source!.seq } : {}) })}
          >
            <Icon name="arrow-right" size={16} />
            Search again for this case
          </button>
        </div>
        <p className="text-xs text-muted">
          {sourceLive
            ? `A new search for a move from ${source!.propertyLabel}, linked to this ${p.state === 'refused' ? 'refusal' : 'placement'}. The household stays where they are meanwhile.`
            : `A new search for case ${p.caseRef}, filled in from this record and linked to it.`}
        </p>
      </div>
    ) : null
  if (rows.length === 0 && !action) return null
  return (
    <div className="grid gap-2" id="move-panel">
      {rows}
      {action}
    </div>
  )
}

// ---------- Approval ----------

export function ApprovalPanel({
  rec,
  approval,
  placement,
  showExceptions = true,
}: {
  rec: DecisionRecord
  approval: ApprovalView
  placement: Placement | null
  showExceptions?: boolean
}) {
  const { decideApproval } = useApp()
  const user = useUser()
  const [outcome, setOutcome] = useState<'approved' | 'rejected' | ''>('')
  const [reason, setReason] = useState('')
  const d = rec.snapshot.decision
  const decidedBy = 'decidedBy' in d ? d.decidedBy.userId : undefined
  const allowed = check(user, 'approve_exception', { decidedByUserId: decidedBy })
  if (approval.status === 'not_required') return null
  return (
    <div className="grid gap-3">
      {showExceptions && (
        <ul className="grid gap-1 text-sm">
          {approval.exceptions.map(x => (
            <li key={x} className="flex items-start gap-2">
              <Icon name="alert" size={15} className="mt-[3px] shrink-0 text-warn" />
              {EXCEPTION_LABEL[x]}
            </li>
          ))}
        </ul>
      )}
      {approval.status !== 'awaiting' && approval.status !== 'out_of_hours' && (
        <p className="text-sm">
          <b>{approval.status === 'approved' ? 'Approved' : 'Rejected'}</b> by {approval.decision.actor.name} ({approval.decision.actor.roleLabel.toLowerCase()}
          ), {formatDateTime(approval.decision.at)}: “{approval.decision.reason}”
        </p>
      )}
      {(approval.status === 'awaiting' || approval.status === 'out_of_hours') && !approvalPending(approval, placement) && (
        <p className="text-sm text-muted">Nothing left to approve: {endedWhy(placement!.state)}.</p>
      )}
      {approvalPending(approval, placement) &&
        (allowed.ok ? (
          <ActionForm
            id="approval-form"
            submitLabel="Record the approval decision"
            validate={() => validateApproval(approval, { outcome, reason }, placement)}
            onSubmit={() => decideApproval(rec.seq, { outcome: outcome || undefined, reason })}
          >
            {issues => (
              <>
                <fieldset className="grid gap-1.5" aria-describedby={issues.some(i => i.path === 'ap-outcome') ? 'ap-outcome-error' : undefined}>
                  <legend className="mb-1 text-[0.8rem] font-semibold text-muted">Your decision</legend>
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    <label className="flex items-center gap-1.5">
                      <input id="ap-outcome" type="radio" name="ap-outcome" checked={outcome === 'approved'} onChange={() => setOutcome('approved')} />
                      Approve
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input id="ap-reject" type="radio" name="ap-outcome" checked={outcome === 'rejected'} onChange={() => setOutcome('rejected')} />
                      Reject{rec.snapshot.decision.chosenPropertyId ? ' (releases the hold)' : ''}
                    </label>
                  </div>
                  <FieldError id="ap-outcome" issues={issues} />
                </fieldset>
                <TextArea id="ap-reason" label="Your reasons" value={reason} onChange={setReason} issues={issues} />
              </>
            )}
          </ActionForm>
        ) : (
          <NotAllowed
            reason={
              allowed.reason === 'Nobody can approve their own decision.'
                ? 'You recorded this decision, so another manager must approve it.'
                : `${allowed.reason} A team manager or the head of service approves exceptions.`
            }
          />
        ))}
    </div>
  )
}

// ---------- Tasks ----------

const ESC_CHIP: Record<Task['escalation'], string> = { none: 'chip-plain', due_soon: 'chip-warn', overdue: 'chip-bad', escalated: 'chip-bad' }

export function TaskStatusChip({ t }: { t: Task }) {
  if (t.status === 'done') return <span className="chip chip-good">Done</span>
  if (t.status === 'cancelled') return <span className="chip chip-plain">Cancelled</span>
  return (
    <span className={`chip ${ESC_CHIP[t.escalation]}`}>
      {t.escalation === 'escalated' && t.escalatedTo
        ? `Escalated to ${ROLE_LABEL[t.escalatedTo].toLowerCase().replace(' (policy owner)', '')}`
        : ESCALATION_LABEL[t.escalation]}
    </span>
  )
}

const ownerKey = (o: TaskOwner) => (o.kind === 'user' ? `user:${o.userId}` : `role:${o.role}`)

/** A list of tasks with their actions. One form is open at a time, so field ids stay unique. */
export function TaskList({ tasks, showCase = true, empty: emptyText }: { tasks: Task[]; showCase?: boolean; empty: string }) {
  const { completeTask, reassignTask, cancelTask, now, data } = useApp()
  const { go } = useNav()
  const user = useUser()
  const [open, setOpen] = useState<{ id: string; mode: 'complete' | 'reassign' | 'cancel' } | null>(null)
  const [evidence, setEvidence] = useState('')
  const [reference, setReference] = useState('')
  const [to, setTo] = useState('')
  const [note, setNote] = useState('')
  const [flash, setFlash] = useState<string | null>(null)
  const statusRef = useRef<HTMLParagraphElement>(null)
  // The button that was pressed goes with its form (or with the task), so focus moves to the message saying what happened.
  useEffect(() => {
    if (flash) statusRef.current?.focus()
  }, [flash])
  const choices = taskOwnerChoices(data)
  // Always in the page, so screen readers announce the message when it appears, even when the last task has just gone.
  const status = (
    <p ref={statusRef} tabIndex={-1} role="status" id="task-status" className={flash ? 'px-4 py-2 text-sm text-good sm:px-5' : 'sr-only'}>
      {flash}
    </p>
  )
  if (tasks.length === 0)
    return (
      <>
        {status}
        <p className="px-4 py-4 text-sm text-muted sm:px-5">{emptyText}</p>
      </>
    )
  const begin = (id: string, mode: 'complete' | 'reassign' | 'cancel') => {
    setOpen({ id, mode })
    setEvidence('')
    setReference('')
    setTo('')
    setNote('')
    setFlash(null)
  }
  const propLabel = (id?: string) => data.properties.find(p => p.id === id)?.label
  return (
    <>
      {status}
      <ul className="divide-y divide-[var(--rule)]">
        {tasks.map(t => {
          const ownerCtx = t.owner.kind === 'user' ? { taskOwnerUserId: t.owner.userId } : { taskOwnerRole: t.owner.role }
          const canComplete = t.status === 'open' && t.closesBy !== 'approval' && check(user, 'complete_task', ownerCtx).ok
          const canReassign = t.status === 'open' && check(user, 'reassign_task').ok
          const canCancel = t.status === 'open' && t.closesBy !== 'approval' && check(user, 'cancel_task').ok
          const isOpen = open?.id === t.id
          return (
            <li key={t.id} className="grid gap-2 px-4 py-3 sm:px-5" data-task={t.id}>
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`font-semibold ${t.status !== 'open' ? 'text-muted' : ''}`}>{t.title}</span>
                    {t.urgent && t.status === 'open' && <span className="chip chip-bad">Urgent</span>}
                  </div>
                  <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
                    <span>{TASK_KIND_LABEL[t.kind]}</span>
                    {showCase && t.seq !== undefined && (
                      <button className="link text-xs" onClick={() => go({ view: 'decision', seq: t.seq! })}>
                        Case {t.caseRef}
                      </button>
                    )}
                    {showCase && t.seq === undefined && t.propertyId && <span>{propLabel(t.propertyId)}</span>}
                    <span>Owner: {ownerLabel(t.owner)}</span>
                    <span className="num">
                      Due {formatDateTime(t.due)}
                      {t.status === 'open' ? ` · ${dueText(t, now)}` : ''}
                    </span>
                  </div>
                  {t.detail && <p className="mt-1 text-sm text-muted">{t.detail}</p>}
                  {t.completion && (
                    <p className="mt-1 text-sm">
                      Done by {t.completion.actor.name}, {formatDateTime(t.completion.at)}: “{t.completion.evidence}” Reference {t.completion.reference}.
                    </p>
                  )}
                  {t.closedBy && <p className="mt-1 text-sm text-muted">{t.closedBy}.</p>}
                  {t.cancellation && (
                    <p className="mt-1 text-sm text-muted">
                      Cancelled by {t.cancellation.actor.name}, {formatDateTime(t.cancellation.at)}: “{t.cancellation.reason}”
                    </p>
                  )}
                  {t.reassignments.length > 0 && (
                    <p className="mt-1 text-xs text-muted">
                      Reassigned by {t.reassignments[t.reassignments.length - 1].actor.name}: “{t.reassignments[t.reassignments.length - 1].note}”
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <TaskStatusChip t={t} />
                </div>
              </div>
              {t.status === 'open' && (
                <div className="flex flex-wrap gap-2">
                  {t.closesBy === 'approval' && t.seq !== undefined && showCase && (
                    <button className="btn btn-sm" onClick={() => go({ view: 'decision', seq: t.seq! })}>
                      Open the decision to approve or reject
                    </button>
                  )}
                  {canComplete && (
                    <button className="btn btn-sm" data-action="complete" onClick={() => begin(t.id, 'complete')}>
                      Mark done
                    </button>
                  )}
                  {canReassign && (
                    <button className="btn btn-sm" data-action="reassign" onClick={() => begin(t.id, 'reassign')}>
                      Reassign
                    </button>
                  )}
                  {canCancel && (
                    <button className="btn btn-sm btn-quiet" data-action="cancel" onClick={() => begin(t.id, 'cancel')}>
                      Cancel task
                    </button>
                  )}
                </div>
              )}
              {isOpen && open.mode === 'complete' && (
                <ActionForm
                  id="task-form"
                  submitLabel="Mark done"
                  onCancel={() => setOpen(null)}
                  intro="Say what was done and where the evidence is. It is sealed with your name and the time."
                  validate={() => validateCompletion({ evidence, reference })}
                  onSubmit={async () => {
                    const r = await completeTask(t.id, { evidence, reference })
                    setOpen(null)
                    setFlash(`Task done. Sealed as record #${r.seq}.`)
                  }}
                >
                  {issues => (
                    <>
                      <TextArea id="task-evidence" label="What was done" value={evidence} onChange={setEvidence} issues={issues} />
                      <TextInput
                        id="task-reference"
                        label="Reference (document, email or call)"
                        value={reference}
                        onChange={setReference}
                        issues={issues}
                        className="max-w-sm"
                      />
                    </>
                  )}
                </ActionForm>
              )}
              {isOpen && open.mode === 'reassign' && (
                <ActionForm
                  id="task-form"
                  submitLabel="Reassign"
                  onCancel={() => setOpen(null)}
                  validate={() => validateReassign(t, choices.find(c => ownerKey(c) === to) ?? null, note)}
                  onSubmit={async () => {
                    await reassignTask(t.id, { to: choices.find(c => ownerKey(c) === to) ?? null, note })
                    setOpen(null)
                    setFlash('Task reassigned.')
                  }}
                >
                  {issues => (
                    <>
                      <Field id="task-to" label="Give it to" issues={issues} className="max-w-sm">
                        <select {...fieldA11y('task-to', issues)} className="input" value={to} onChange={e => setTo(e.target.value)}>
                          <option value="">Choose…</option>
                          {choices.map(c => (
                            <option key={ownerKey(c)} value={ownerKey(c)}>
                              {c.kind === 'user' ? `${c.name} (${ROLE_LABEL[c.role].toLowerCase()})` : ownerLabel(c)}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <TextArea id="task-note" label="Note for the new owner" value={note} onChange={setNote} issues={issues} />
                    </>
                  )}
                </ActionForm>
              )}
              {isOpen && open.mode === 'cancel' && (
                <ActionForm
                  id="task-form"
                  submitLabel="Cancel the task"
                  onCancel={() => setOpen(null)}
                  validate={() => validateCancel(note)}
                  onSubmit={async () => {
                    await cancelTask(t.id, { reason: note })
                    setOpen(null)
                    setFlash('Task cancelled.')
                  }}
                >
                  {issues => <TextArea id="task-cancelReason" label="Why it is no longer needed" value={note} onChange={setNote} issues={issues} />}
                </ActionForm>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}

/** The plain statement every task screen carries: there is no email yet. */
/** How reminders reach people, in the mode this is: the demo (in the app only), or the hosted service with or without email. */
export function InAppOnly() {
  const { emailReminders } = useApp()
  return (
    <p className="flex items-start gap-2 text-sm text-muted" id="reminders-mode">
      <Icon name={emailReminders?.configured ? 'check' : 'alert'} size={15} className="mt-[3px] shrink-0" />
      <span>
        {!emailReminders
          ? 'Reminders are in this app only: the counts in the menu, and tasks turning “due soon”, “overdue” and “escalated”. Nobody is emailed yet; that needs the hosted service.'
          : emailReminders.configured
            ? 'Task owners are also emailed: once when a task is due soon, once when it is overdue, and the next manager up once it is escalated. Urgent tasks are emailed straight away, at any hour; the rest only in working hours. Emails give the kind of task, the case reference and when it is due, never household details.'
            : 'Email reminders are not switched on for this service yet, so nobody is emailed: reminders are in this app only, in the menu counts and the task list. Your administrator can switch them on.'}
      </span>
    </p>
  )
}

// ---------- History ----------

/** The decision, then every later record about it, in order. */
export function PlacementHistory({ rec, events }: { rec: DecisionRecord; events: ChainRecord<PlacementEvent>[] }) {
  const d = rec.snapshot.decision
  const decider = 'decidedBy' in d ? d.decidedBy.name : d.officer
  return (
    <ol className="grid gap-3">
      <li className="grid grid-cols-[3.2rem_1fr] gap-2 text-sm">
        <span className="num font-semibold text-accent">#{rec.seq}</span>
        <span>
          <span className="text-muted">
            {formatDateTime(d.decidedAt)} · {decider}
          </span>
          <span className="block">Decision recorded{d.chosenPropertyId ? '; the property is held' : ''}.</span>
        </span>
      </li>
      {events.map(e => (
        <li key={e.seq} className="grid grid-cols-[3.2rem_1fr] gap-2 text-sm">
          <span className="num font-semibold text-accent">#{e.seq}</span>
          <span>
            <span className="text-muted">
              {formatDateTime(e.snapshot.at)} · {e.snapshot.actor.name}
            </span>
            <span className="block">{describeEvent(e.snapshot)}</span>
          </span>
        </li>
      ))}
    </ol>
  )
}
