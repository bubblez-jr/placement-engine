import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useUser } from '../auth/session'
import { formatDateTime } from '../engine/dates'
import { check, ROLE_LABEL, ROLES } from '../engine/permissions'
import type { StaffRole } from '../engine/types'
import { NotAllowed, PageHeader, Section } from '../ui/bits'
import { useHosted } from './store'

// Hosted mode, administrators only: invite staff by email, change a role,
// switch someone's access off or back on. The server records every change in
// the chain; council and role always come from this list, never from the
// sign-in service.

interface Member {
  userId: string
  email: string
  name: string
  role: StaffRole
  team: string
  active: boolean
  createdAt: string
  updatedAt: string
}

export function StaffAdmin() {
  const user = useUser()
  const { send, api } = useHosted()
  const allowed = check(user, 'manage_staff')
  const [members, setMembers] = useState<Member[] | null>(null)
  const [flash, setFlash] = useState<{ ok: boolean; text: string } | null>(null)
  const [form, setForm] = useState({ email: '', name: '', role: 'ta_officer' as StaffRole, team: '' })
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const r = await api.call<{ result: { members: Member[] } }>('staff', { method: 'GET', permission: 'manage_staff' })
      setMembers(r.result.members)
    } catch (e) {
      setFlash({ ok: false, text: (e as Error).message })
    }
  }, [api])
  useEffect(() => {
    if (allowed.ok) void load()
  }, [load, allowed.ok])

  async function act(op: 'staff-invite' | 'staff-update', input: Record<string, unknown>, done: string) {
    setBusy(true)
    setFlash(null)
    try {
      const { result } = await send<{ seq: number }>(op, input, 'manage_staff')
      // The table first, then the message: the message never says it is done while the row still shows the old state.
      await load()
      setFlash({ ok: true, text: `${done} Recorded as record #${result.seq}.` })
      return true
    } catch (e) {
      setFlash({ ok: false, text: (e as Error).message })
      return false
    } finally {
      setBusy(false)
    }
  }

  async function invite(e: FormEvent) {
    e.preventDefault()
    if (!form.email.trim() || !form.name.trim()) return setFlash({ ok: false, text: 'Enter their email address and name.' })
    const ok = await act('staff-invite', form, `Invitation sent to ${form.email.trim()}.`)
    if (ok) setForm({ email: '', name: '', role: form.role, team: form.team })
  }

  if (!allowed.ok) return <NotAllowed reason={allowed.reason} className="callout" />
  return (
    <div className="grid gap-6">
      <PageHeader eyebrow="Administration" title="Staff">
        Who can sign in to your council’s data, and in which role. Every change is recorded in the audit log. Someone switched off cannot sign in from their
        next action on.
      </PageHeader>

      {flash && (
        <p
          role={flash.ok ? 'status' : 'alert'}
          id="staff-flash"
          className={`rounded-md px-3 py-2 ${flash.ok ? 'bg-good-soft text-good' : 'bg-bad-soft text-bad'}`}
        >
          {flash.text}
        </p>
      )}

      <Section title="Invite someone" description="They get an email with a link to choose a password; on first sign-in they set up an authenticator app.">
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={invite} noValidate id="staff-invite">
          <div className="field">
            <label htmlFor="invite-email" className="text-[0.8rem] font-semibold text-muted">
              Work email address
            </label>
            <input id="invite-email" className="input" type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="invite-name" className="text-[0.8rem] font-semibold text-muted">
              Name, as it appears on records
            </label>
            <input id="invite-name" className="input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="invite-role" className="text-[0.8rem] font-semibold text-muted">
              Role
            </label>
            <select id="invite-role" className="input" value={form.role} onChange={e => setForm({ ...form, role: e.target.value as StaffRole })}>
              {ROLES.map(r => (
                <option key={r} value={r}>
                  {ROLE_LABEL[r]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="invite-team" className="text-[0.8rem] font-semibold text-muted">
              Team (optional)
            </label>
            <input id="invite-team" className="input" value={form.team} onChange={e => setForm({ ...form, team: e.target.value })} />
          </div>
          <div className="sm:col-span-2">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Send invitation
            </button>
          </div>
        </form>
      </Section>

      <Section title={`Staff (${members?.filter(m => m.active).length ?? '…'} active)`}>
        {!members ? (
          <p className="text-muted">Loading…</p>
        ) : (
          <div className="scroll-x">
            <table className="table min-w-[680px]" id="staff-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Access</th>
                  <th>Changed</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {members.map(m => {
                  const self = m.userId === user.id
                  return (
                    <tr key={m.userId}>
                      <td>
                        <div className="font-semibold">{m.name}</div>
                        <div className="text-xs break-all text-muted">{m.email}</div>
                        {m.team && <div className="text-xs text-muted">{m.team}</div>}
                      </td>
                      <td>
                        {self ? (
                          ROLE_LABEL[m.role]
                        ) : (
                          <>
                            <label className="sr-only" htmlFor={`role-${m.userId}`}>
                              Role for {m.name}
                            </label>
                            <select
                              id={`role-${m.userId}`}
                              className="input"
                              value={m.role}
                              disabled={busy}
                              onChange={e =>
                                void act(
                                  'staff-update',
                                  { userId: m.userId, role: e.target.value },
                                  `${m.name} is now ${ROLE_LABEL[e.target.value as StaffRole].toLowerCase()}.`,
                                )
                              }
                            >
                              {ROLES.map(r => (
                                <option key={r} value={r}>
                                  {ROLE_LABEL[r]}
                                </option>
                              ))}
                            </select>
                          </>
                        )}
                      </td>
                      <td>{m.active ? <span className="chip chip-good">Active</span> : <span className="chip chip-bad">Switched off</span>}</td>
                      <td className="num text-sm whitespace-nowrap">{formatDateTime(m.updatedAt)}</td>
                      <td className="text-right">
                        {self ? (
                          <span className="text-xs text-muted">You</span>
                        ) : (
                          <button
                            className="btn text-sm"
                            disabled={busy}
                            onClick={() =>
                              void act(
                                'staff-update',
                                { userId: m.userId, active: !m.active },
                                m.active ? `${m.name} can no longer sign in.` : `${m.name} can sign in again.`,
                              )
                            }
                          >
                            {m.active ? 'Switch off access' : 'Restore access'}
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  )
}
