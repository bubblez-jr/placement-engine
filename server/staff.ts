// Staff invitations go through Supabase Auth's admin API, with the service
// role key. This is the only place that key is used, and it never leaves the
// server. The membership row (council, role) is ours; Supabase Auth only
// holds the sign-in.

export interface StaffAdmin {
  /** Invite someone by email; returns their Auth user id. */
  invite(email: string): Promise<string>
}

export class StaffAdminError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StaffAdminError'
  }
}

/**
 * NOT YET RUN AGAINST REAL SUPABASE. Written from Supabase Auth's documented
 * admin endpoint `POST /auth/v1/invite` (service role key as `apikey` and
 * bearer), which emails an invitation link to the project's Site URL and
 * returns the new user. A wrong guess fails loudly: the invitation is refused
 * with a message and nothing is saved.
 */
export function supabaseStaffAdmin(opts: { supabaseUrl: string; serviceRoleKey: string | null; fetch?: typeof fetch; redirectTo?: string }): StaffAdmin {
  return {
    async invite(email) {
      if (!opts.serviceRoleKey) throw new StaffAdminError('Invitations are not switched on: the server has no SUPABASE_SERVICE_ROLE_KEY.')
      const f = opts.fetch ?? globalThis.fetch
      // The council's lock is held while this runs: never wait long.
      let res: Response
      try {
        res = await f(`${opts.supabaseUrl}/auth/v1/invite`, {
          signal: AbortSignal.timeout(8_000),
          method: 'POST',
          headers: { apikey: opts.serviceRoleKey, Authorization: `Bearer ${opts.serviceRoleKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, ...(opts.redirectTo ? { redirect_to: opts.redirectTo } : {}) }),
        })
      } catch {
        throw new StaffAdminError('The sign-in service did not answer in time. Nothing was saved: try again.')
      }
      let body: unknown = null
      try {
        body = await res.json()
      } catch {
        body = null
      }
      const id = (body as { id?: unknown } | null)?.id
      if (res.status === 422) throw new StaffAdminError('That email address already has a sign-in. Ask Book-flo support to link it to this council.')
      if (!res.ok || typeof id !== 'string') throw new StaffAdminError(`The invitation could not be sent (sign-in service answered ${res.status}).`)
      return id.toLowerCase()
    },
  }
}
