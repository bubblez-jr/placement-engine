import { useEffect, useState } from 'react'
import { useApp, type MyReminders } from '../../store/app'
import { formatDateTime } from '../../engine/dates'
import { useUser } from '../../auth/session'
import { staffOf } from '../../store/data'
import { check } from '../../engine/permissions'
import { placementPolicyOf } from '../../engine/policy'
import { isMine, isMyTeam, isOverdue, kindOfTaskId, TASK_KIND_LABEL, taskCounts, type Task } from '../../engine/tasks'
import { PageHeader, Section } from '../bits'
import { InAppOnly, TaskList } from '../placement'

type Scope = 'mine' | 'team' | 'all'
type Filter = 'open' | 'late' | 'done' | 'all'

const SCOPES: [Scope, string][] = [
  ['mine', 'Mine'],
  ['team', 'My team'],
  ['all', 'All'],
]
const FILTERS: [Filter, string][] = [
  ['open', 'Open'],
  ['late', 'Overdue (including escalated)'],
  ['done', 'Done or cancelled'],
  ['all', 'Everything'],
]

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  idPrefix,
}: {
  label: string
  value: T
  options: [T, string][]
  onChange: (v: T) => void
  idPrefix: string
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1 rounded-lg border border-rule bg-sunken p-1">
      {options.map(([k, l]) => (
        <button
          key={k}
          id={`${idPrefix}-${k}`}
          type="button"
          aria-pressed={value === k}
          className={`rounded-md px-3 py-1 text-sm font-semibold ${value === k ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink'}`}
          onClick={() => onChange(k)}
        >
          {l}
        </button>
      ))}
    </div>
  )
}

const STEP_LABEL = { due_soon: 'Due soon', overdue: 'Overdue', escalated: 'Escalated to you' } as const

/** Hosted mode: the reminders this person was sent (or that could not be sent), newest first. */
function RemindersSent() {
  const { myReminders, tasks, now } = useApp()
  const [list, setList] = useState<MyReminders | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!myReminders) return
    let live = true
    myReminders()
      .then(r => live && (setList(r), setError(null)))
      .catch(e => live && setError((e as Error).message))
    return () => {
      live = false
    }
    // Refreshed with the screen's clock, so a reminder sent while the page is open appears.
  }, [myReminders, now])
  if (!myReminders) return null
  const title = (id: string) => tasks.find(t => t.id === id)?.title ?? TASK_KIND_LABEL[kindOfTaskId(id)]
  return (
    <Section
      title="Reminders sent to you"
      id="reminders-sent"
      description={
        list && !list.emailConfigured
          ? 'Email is not switched on, so these were recorded but not sent.'
          : 'Each reminder is sent once. The email gives the kind of task, the case reference and when it is due.'
      }
      flush
    >
      {error && (
        <p role="alert" className="px-4 py-3 text-sm text-bad sm:px-5">
          {error}
        </p>
      )}
      {!list && !error && <p className="px-4 py-3 text-sm text-muted sm:px-5">Loading…</p>}
      {list && list.reminders.length === 0 && <p className="px-4 py-3 text-sm text-muted sm:px-5">No reminders yet.</p>}
      {list && list.reminders.length > 0 && (
        <ul className="divide-y divide-rule">
          {list.reminders.slice(0, 50).map(r => (
            <li key={`${r.taskId}|${r.step}`} className="grid gap-0.5 px-4 py-2.5 sm:px-5" data-reminder={r.taskId}>
              <span className="text-sm font-semibold">{title(r.taskId)}</span>
              <span className="text-xs text-muted">
                {STEP_LABEL[r.step]} · {formatDateTime(r.sentAt ?? r.at)} ·{' '}
                <span className={r.outcome === 'sent' ? 'text-good' : r.outcome === 'failed' ? 'text-warn' : ''}>{r.status}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

export function Tasks() {
  const { tasks, activeRuleset, data } = useApp()
  const soonHours = placementPolicyOf(activeRuleset).taskDueSoonHours
  const user = useUser()
  const takesTasks = check(user, 'complete_task').ok
  const [scope, setScope] = useState<Scope>(takesTasks ? 'mine' : 'all')
  const [filter, setFilter] = useState<Filter>('open')
  const inScope = tasks.filter(t => (scope === 'mine' ? isMine(t, user) : scope === 'team' ? isMyTeam(t, user, staffOf(data)) : true))
  const shown = inScope.filter((t: Task) =>
    filter === 'open' ? t.status === 'open' : filter === 'late' ? isOverdue(t) : filter === 'done' ? t.status !== 'open' : true,
  )
  const c = taskCounts(inScope)
  const stats = [
    { key: 'open', label: 'Open', value: c.open, alert: false },
    { key: 'due-soon', label: `Due soon (within ${soonHours} hours)`, value: c.dueSoon, alert: false },
    { key: 'overdue', label: 'Overdue, including escalated', value: c.overdue, alert: true },
    { key: 'escalated', label: 'Escalated to a manager', value: c.escalated, alert: true },
  ]
  return (
    <div className="grid gap-6">
      <PageHeader eyebrow="Follow-up" title="Tasks">
        Every warning that needs action becomes a task with an owner and a due time. Completing one needs evidence: what was done and a reference.
      </PageHeader>

      <InAppOnly />

      <div className="flex flex-wrap items-center gap-3">
        <Segmented label="Whose tasks" value={scope} options={SCOPES} onChange={setScope} idPrefix="tasks-scope" />
        <Segmented label="Which tasks" value={filter} options={FILTERS} onChange={setFilter} idPrefix="tasks-filter" />
      </div>

      <div className="panel grid grid-cols-2 sm:grid-cols-4">
        {stats.map((s, i) => (
          <div
            key={s.key}
            id={`task-count-${s.key}`}
            className={`stat px-5 py-3 ${i > 0 ? 'sm:border-l' : ''} ${i % 2 === 1 ? 'border-l' : ''} ${i >= 2 ? 'border-t sm:border-t-0' : ''} border-rule`}
          >
            <span className="text-xs font-medium text-muted">{s.label}</span>
            <span className={`stat-value ${s.value > 0 && s.alert ? 'text-bad' : ''}`}>{s.value}</span>
          </div>
        ))}
      </div>

      <Section title={`${FILTERS.find(f => f[0] === filter)![1]} (${shown.length})`} flush>
        <TaskList tasks={shown} empty={scope === 'mine' ? 'Nothing here for you. Try “My team” or “All”.' : 'No tasks match.'} />
      </Section>

      <RemindersSent />
    </div>
  )
}
