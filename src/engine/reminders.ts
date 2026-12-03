import { formatUkTimeOn, inWorkingHours } from './dates'
import { ROLE_LABEL } from './permissions'
import { TASK_KIND_LABEL, type Task } from './tasks'
import type { IsoDateTime, StaffRole } from './types'

// Email reminders (hosted mode): who is due which reminder, and what the email
// says. Pure: the server passes the tasks worked out at its `now`, the active
// members and whether it is inside working hours; it keeps the log of what was
// sent (server/reminders.ts). Nothing here reads a clock or the network.

/** The three levels of reminder a task can reach, each sent once per person. */
export type ReminderStep = 'due_soon' | 'overdue' | 'escalated'

export const REMINDER_STEP_LABEL: Record<ReminderStep, string> = { due_soon: 'Due soon', overdue: 'Overdue', escalated: 'Escalated' }

/** A member who can receive email. Only active members are ever passed in. */
export interface Recipient {
  userId: string
  name: string
  role: StaffRole
  email: string
}

export interface PlannedReminder {
  taskId: string
  recipient: string
  step: ReminderStep
  /** Sent at any time, and straight after the command that raised it; otherwise held to working hours */
  urgent: boolean
  /** Why it came to this person, in words for the email */
  why: string
  task: Task
}

/**
 * Every reminder due at `now`, before the log is consulted: the caller sends
 * only those it can claim (never sent before). The owner's level is the
 * highest reached (an urgent task is "due soon" as soon as it opens); an
 * escalated task also goes to the role the ladder names.
 */
export function planReminders(tasks: Task[], members: Recipient[]): PlannedReminder[] {
  const out: PlannedReminder[] = []
  const holders = (role: StaffRole) => members.filter(m => m.role === role)
  for (const t of tasks) {
    if (t.status !== 'open' || t.closedWithPlacement) continue
    const level: ReminderStep | null =
      t.escalation === 'overdue' || t.escalation === 'escalated' ? 'overdue' : t.escalation === 'due_soon' || t.urgent ? 'due_soon' : null
    if (level) {
      const owners =
        t.owner.kind === 'user'
          ? members.filter(m => m.userId === (t.owner as { userId: string }).userId).map(m => ({ m, why: 'This is your task.' }))
          : holders(t.owner.role).map(m => ({ m, why: `This is in the ${ROLE_LABEL[t.owner.role].toLowerCase()} queue, which you hold.` }))
      for (const { m, why } of owners) out.push({ taskId: t.id, recipient: m.userId, step: level, urgent: t.urgent, why, task: t })
    }
    if (t.escalation === 'escalated' && t.escalatedTo) {
      const ownerIds = new Set(t.owner.kind === 'user' ? [t.owner.userId] : holders(t.owner.role).map(m => m.userId))
      for (const m of holders(t.escalatedTo))
        if (!ownerIds.has(m.userId))
          out.push({
            taskId: t.id,
            recipient: m.userId,
            step: 'escalated',
            urgent: t.urgent,
            why: `It is overdue and has been escalated to you as ${ROLE_LABEL[t.escalatedTo].toLowerCase()}.`,
            task: t,
          })
    }
  }
  return out.sort((a, b) => a.recipient.localeCompare(b.recipient) || a.task.due.localeCompare(b.task.due) || a.taskId.localeCompare(b.taskId))
}

/** Which planned reminders a run may send now: urgent ones always; the rest only in working hours (09:00 to 17:00 UK, Monday to Friday). */
export function sendableNow(planned: PlannedReminder[], now: IsoDateTime, opts: { urgentOnly?: boolean } = {}): PlannedReminder[] {
  const working = inWorkingHours(now)
  return planned.filter(p => p.urgent || (!opts.urgentOnly && working))
}

// ---------- The email ----------

export interface ReminderEmail {
  subject: string
  text: string
  html: string
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * One email for one person: every reminder they are due in this run. It
 * carries the minimum: the kind of task, when it is due, the pseudonymous case
 * reference, why it came to them, and a link. Never the task's own title or
 * detail (they can name the property where a family lives, or quote the
 * household), never a name, an address or anything about the household. The
 * subject gives counts only.
 */
export function reminderEmail(items: Pick<PlannedReminder, 'step' | 'urgent' | 'why' | 'task'>[], ctx: { councilName: string; appUrl: string }): ReminderEmail {
  const overdue = items.filter(i => i.step !== 'due_soon').length
  const urgent = items.filter(i => i.urgent).length
  const n = items.length
  const subject = `Placement Engine: ${n} task${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} you${overdue ? `, ${overdue} overdue` : urgent ? `, ${urgent} urgent` : ''}`
  const link = `${ctx.appUrl.replace(/\/+$/, '')}/#tasks`
  const line = (i: (typeof items)[number]) => {
    const t = i.task
    const what = TASK_KIND_LABEL[t.kind]
    const about = t.caseRef ? `case ${t.caseRef}` : 'a property on the council’s list'
    const state = i.step === 'due_soon' ? `due ${formatUkTimeOn(t.due)}` : `was due ${formatUkTimeOn(t.due)}`
    return { head: `${i.urgent ? 'URGENT: ' : ''}${what}, ${about}: ${state} (UK time).`, why: `${REMINDER_STEP_LABEL[i.step]}. ${i.why}` }
  }
  const lines = items.map(line)
  const text = [
    `You have ${n} task${n === 1 ? '' : 's'} in Placement Engine that need${n === 1 ? 's' : ''} attention:`,
    '',
    ...lines.flatMap(l => [`- ${l.head}`, `  ${l.why}`]),
    '',
    `Open your tasks: ${link}`,
    '',
    `This email leaves out every household detail on purpose. Sign in to see them. Sent by Placement Engine for ${ctx.councilName}; you get it because tasks are assigned to you or your role.`,
  ].join('\n')
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;line-height:1.5">
<p>You have ${n} task${n === 1 ? '' : 's'} in Placement Engine that need${n === 1 ? 's' : ''} attention:</p>
<ul>${lines.map(l => `<li><strong>${esc(l.head)}</strong><br>${esc(l.why)}</li>`).join('')}</ul>
<p><a href="${esc(link)}">Open your tasks</a></p>
<p style="color:#555;font-size:0.9em">This email leaves out every household detail on purpose. Sign in to see them. Sent by Placement Engine for ${esc(ctx.councilName)}; you get it because tasks are assigned to you or your role.</p>
</body></html>`
  return { subject, text, html }
}
