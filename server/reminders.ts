import { tasksFrom } from '../src/audit/records'
import type { ChainPayload } from '../src/audit/snapshot'
import { planReminders, reminderEmail, sendableNow, type PlannedReminder, type Recipient, type ReminderStep } from '../src/engine/reminders'
import type { Property, StaffRole } from '../src/engine/types'
import { activeRulesetOf, type AppData, type HashedRuleset } from '../src/store/data'
import type { Db, Tx } from './db'
import { CONFIG_FAULTS, RETRYABLE, SEND_FAILURE_TEXT, type EmailSender, type SendFailure } from './email'

// Email reminders (hosted mode), on the design in docs/ARCHITECTURE.md:
// the scheduled job (every council, one digest per person per run) and the
// after-commit path of a command (urgent reminders for the caller's council
// only). Both claim a log row before sending, so a reminder goes once.
//
// Logging: counts and outcome codes only. Never an address, a name, a case
// reference or a task id.

export interface ReminderContext {
  sender: EmailSender
  /** Where the link in the email points: the app's public address */
  appUrl: string
  log: (event: string, fields: Record<string, string | number | boolean>) => void
}

/** Where a council's reminders are claimed and recorded: as the job's role, or as the caller. */
interface LogStore {
  claim(taskId: string, recipient: string, step: ReminderStep): Promise<number | null>
  record(id: number, outcome: 'sent' | 'failed' | 'not_sent', detail: string | null, providerId: string | null): Promise<void>
}

export interface RunCounts {
  councils: number
  planned: number
  claimed: number
  emails: number
  sent: number
  failed: number
  notSent: number
  /** A fault in the email set-up met during the run (a rejected key or sending address): '' if none */
  setupFault: string
}

const zero = (): RunCounts => ({ councils: 0, planned: 0, claimed: 0, emails: 0, sent: 0, failed: 0, notSent: 0, setupFault: '' })

/**
 * Claim what is due, then send one email per person, then record. Claims are
 * committed before anything is sent (each is its own statement), so another
 * run never sends what this one holds.
 */
async function deliver(
  store: LogStore,
  planned: PlannedReminder[],
  members: Recipient[],
  council: { name: string },
  rc: ReminderContext,
  counts: RunCounts,
  deadline: number,
): Promise<void> {
  const byPerson = new Map<string, { item: PlannedReminder; id: number }[]>()
  for (const p of planned) {
    if (Date.now() > deadline) break
    const id = await store.claim(p.taskId, p.recipient, p.step)
    if (id === null) continue
    counts.claimed++
    byPerson.set(p.recipient, [...(byPerson.get(p.recipient) ?? []), { item: p, id }])
  }
  for (const [userId, items] of byPerson) {
    const to = members.find(m => m.userId === userId)
    const ids = items.map(i => i.id)
    const record = async (outcome: 'sent' | 'failed' | 'not_sent', detail: string | null, providerId: string | null) => {
      for (const id of ids) await store.record(id, outcome, detail, providerId)
    }
    if (!to) {
      await record('not_sent', 'no_recipient', null)
      counts.notSent += ids.length
      continue
    }
    if (Date.now() > deadline) {
      // Out of time: left as failed for the next run, never half-sent.
      await record('failed', 'timeout', null)
      counts.failed += ids.length
      continue
    }
    if (counts.setupFault) {
      // The email set-up refused an earlier message in this run: every other send would fail the same way.
      // Recorded unsent with the same code; claimed again on the next run once the set-up is fixed.
      await record('failed', counts.setupFault, null)
      counts.failed += ids.length
      continue
    }
    const email = reminderEmail(
      items.map(i => i.item),
      { councilName: council.name, appUrl: rc.appUrl },
    )
    counts.emails++
    const r = await rc.sender.send({ to: to.email, ...email, idempotencyKey: `reminder-${ids.join('-')}` })
    if (r.ok) {
      await record('sent', null, r.id)
      counts.sent += ids.length
    } else if (RETRYABLE.has(r.code)) {
      await record('failed', r.code, null)
      counts.failed += ids.length
      if (CONFIG_FAULTS.has(r.code)) counts.setupFault = r.code
    } else {
      await record('not_sent', r.code, null)
      counts.notSent += ids.length
    }
  }
}

function tasksOf(data: AppData, now: string) {
  return tasksFrom(data.chain, data.properties, activeRulesetOf(data), now)
}

// ---------- The scheduled job ----------

/** One statement in its own transaction, as the job's role: it can do nothing but call its four functions. */
async function asJob<T>(db: Db, sql: string, params: unknown[]): Promise<T[]> {
  const client = await db.connect()
  try {
    await client.query('begin')
    await client.query('set local role placement_reminder')
    const r = await client.query(sql, params)
    await client.query('commit')
    return r.rows as T[]
  } catch (e) {
    await client.query('rollback').catch(() => undefined)
    throw e
  } finally {
    client.release()
  }
}

interface CouncilDump {
  id: string
  name: string
  synthetic: boolean
  activePolicyVersion: string | null
  propertiesVersion: string
  createdAt: string
  rulesets: string[]
  properties: string[]
  chain: { seq: number; prevHash: string; rowHash: string; payload: string }[]
  members: (Recipient & { team: string })[]
}

function dataOf(c: CouncilDump): AppData {
  const rulesets = c.rulesets.map(t => JSON.parse(t) as HashedRuleset)
  return {
    schema: 2,
    seededAt: c.createdAt,
    rulesets,
    activeVersion: c.activePolicyVersion ?? rulesets[rulesets.length - 1]?.version ?? '1.0',
    properties: c.properties.map(t => JSON.parse(t) as Property),
    propertiesVersion: c.propertiesVersion,
    suppliers: [],
    searches: [],
    chain: c.chain.map(r => ({ seq: r.seq, prevHash: r.prevHash, rowHash: r.rowHash, snapshot: JSON.parse(r.payload) as ChainPayload })),
    staff: c.members.map(m => ({ id: m.userId, name: m.name, role: m.role as StaffRole, team: m.team })),
  }
}

/**
 * The scheduled run: every council, every reminder due at `now` that has not
 * been sent, one email per person. Safe to run twice and alongside itself.
 * Non-urgent reminders wait for working hours.
 */
export async function runReminders(
  db: Db,
  rc: ReminderContext,
  now: string,
  opts: { budgetMs?: number; /** Only these councils (tests; a manual re-run for one council) */ councilIds?: string[] } = {},
): Promise<RunCounts> {
  const counts = zero()
  const deadline = Date.now() + (opts.budgetMs ?? 50_000)
  const ids = (await asJob<{ id: string }>(db, 'select placement.reminder_councils() as id', []))
    .map(r => r.id)
    .filter(id => !opts.councilIds || opts.councilIds.includes(id))
  for (const councilId of ids) {
    if (Date.now() > deadline) break
    const [row] = await asJob<{ c: CouncilDump | null }>(db, 'select placement.reminder_council($1) as c', [councilId])
    const c = row?.c
    if (!c || c.rulesets.length === 0) continue
    counts.councils++
    const data = dataOf(c)
    const members: Recipient[] = c.members.map(m => ({ userId: m.userId, name: m.name, role: m.role as StaffRole, email: m.email }))
    const planned = sendableNow(planReminders(tasksOf(data, now), members), now)
    counts.planned += planned.length
    const store: LogStore = {
      async claim(taskId, recipient, step) {
        const [r] = await asJob<{ id: string | null }>(db, 'select placement.job_claim_reminder($1, $2, $3, $4, $5) as id', [
          councilId,
          taskId,
          recipient,
          step,
          rc.sender.configured,
        ])
        return r?.id == null ? null : Number(r.id)
      },
      async record(id, outcome, detail, providerId) {
        await asJob(db, 'select placement.job_record_reminder($1, $2, $3, $4, $5)', [councilId, id, outcome, detail, providerId])
      },
    }
    await deliver(store, planned, members, { name: c.name }, rc, counts, deadline)
  }
  rc.log('reminders', { ...counts })
  return counts
}

// ---------- After a command: urgent reminders for the caller's council ----------

/** As the caller: claims and records go through row-level security, so only the caller's council can be touched. */
function callerStore(tx: Tx, councilId: string, emailOn: boolean): LogStore {
  return {
    async claim(taskId, recipient, step) {
      const r = await tx.query<{ id: string | null }>('select placement.claim_reminder($1, $2, $3, $4, $5) as id', [
        councilId,
        taskId,
        recipient,
        step,
        emailOn,
      ])
      return r.rows[0]?.id == null ? null : Number(r.rows[0].id)
    },
    async record(id, outcome, detail, providerId) {
      await tx.query('select placement.record_reminder($1, $2, $3, $4, $5)', [councilId, id, outcome, detail, providerId])
    },
  }
}

/**
 * Urgent reminders now due for one council, sent straight after a command has
 * committed. `withCaller` opens a transaction under the caller's identity for
 * each statement, so each claim is committed before anything is sent. Never
 * throws: a failure here must not touch the officer's action, and anything
 * not sent is left for the scheduled run.
 */
export async function sendUrgentAfterCommit(
  withCaller: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>,
  councilId: string,
  council: { name: string },
  data: AppData,
  now: string,
  rc: ReminderContext,
  opts: { budgetMs?: number } = {},
): Promise<RunCounts | null> {
  const counts = zero()
  try {
    const members = await withCaller(async tx => {
      const r = await tx.query<{ user_id: string; name: string; role: StaffRole; email: string }>(
        'select user_id, name, role, email from placement.members where council_id = $1 and active',
        [councilId],
      )
      return r.rows.map(m => ({ userId: m.user_id, name: m.name, role: m.role, email: m.email }))
    })
    const planned = sendableNow(planReminders(tasksOf(data, now), members), now, { urgentOnly: true })
    counts.planned = planned.length
    if (planned.length === 0) return counts
    const store: LogStore = {
      claim: (t, r, s) => withCaller(tx => callerStore(tx, councilId, rc.sender.configured).claim(t, r, s)),
      record: (i, o, d, p) => withCaller(tx => callerStore(tx, councilId, rc.sender.configured).record(i, o, d, p)),
    }
    await deliver(store, planned, members, council, rc, counts, Date.now() + (opts.budgetMs ?? 4_000))
    rc.log('reminders-urgent', { ...counts })
    return counts
  } catch {
    rc.log('reminders-urgent', { outcome: 'error' })
    return null
  }
}

/** A log row as the person it was sent to sees it on the Tasks screen. */
export interface ReminderView {
  taskId: string
  step: ReminderStep
  outcome: 'pending' | 'sent' | 'failed' | 'not_sent'
  detail: string | null
  /** Plain words for the outcome */
  status: string
  at: string
  sentAt: string | null
  attempts: number
}

export function reminderStatus(outcome: ReminderView['outcome'], detail: string | null): string {
  if (outcome === 'sent') return 'emailed'
  if (outcome === 'pending') return 'being sent'
  if (detail && detail in SEND_FAILURE_TEXT) return SEND_FAILURE_TEXT[detail as SendFailure]
  if (detail === 'no_recipient') return 'not sent: no longer on the staff list'
  return outcome === 'failed' ? 'not sent yet (will retry)' : 'not sent'
}

/** The reminders sent (or tried) to one member, newest first. As the caller: row-level security limits it to their council. */
export async function remindersFor(tx: Tx, councilId: string, userId: string, limit = 100): Promise<ReminderView[]> {
  const r = await tx.query<{
    task_id: string
    step: ReminderStep
    outcome: ReminderView['outcome']
    detail: string | null
    at: Date
    sent_at: Date | null
    attempts: number
  }>(
    `select task_id, step, outcome, detail, at, sent_at, attempts from placement.reminder_log
      where council_id = $1 and recipient = $2 order by at desc, id desc limit $3`,
    [councilId, userId, limit],
  )
  return r.rows.map(x => ({
    taskId: x.task_id,
    step: x.step,
    outcome: x.outcome,
    detail: x.detail,
    status: reminderStatus(x.outcome, x.detail),
    at: new Date(x.at).toISOString(),
    sentAt: x.sent_at ? new Date(x.sent_at).toISOString() : null,
    attempts: x.attempts,
  }))
}
