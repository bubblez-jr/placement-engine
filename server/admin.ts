import type pg from 'pg'
import { canonicalize } from '../src/audit/canonical'
import { hashRuleset } from '../src/audit/ruleset'
import { seedProperties, SUPPLIERS } from '../src/data/properties'
import { defaultRuleset } from '../src/data/ruleset'
import { ukDate } from '../src/engine/dates'
import { ROLES } from '../src/engine/permissions'
import type { Property, StaffRole, Supplier } from '../src/engine/types'

// Set-up done by the database owner, outside the API: creating a council with
// its first policy version (and, for a trial, the synthetic inventory), and
// adding the first administrator. Used by scripts/create-council.ts and by the
// tests. These run with the owner's connection, never the API's.

export interface NewCouncil {
  name: string
  /** True until the council has agreed real data may go in (default) */
  synthetic?: boolean
  /** Load the synthetic demo inventory and suppliers (a trial); otherwise start empty and import */
  syntheticInventory?: boolean
  properties?: Property[]
  suppliers?: Supplier[]
  now?: string
  /** The council's own mailbox for its daily anchor (a copy of its record fingerprint outside the database) */
  anchorEmail?: string | null
}

export async function createCouncil(owner: pg.ClientBase, c: NewCouncil): Promise<{ id: string; policyVersion: string }> {
  const now = c.now ?? new Date().toISOString()
  const today = ukDate(now)
  const rs = await hashRuleset({ ...defaultRuleset(now), councilName: c.name })
  const props = c.properties ?? (c.syntheticInventory ? seedProperties(today, now) : [])
  const suppliers = c.suppliers ?? (c.syntheticInventory ? SUPPLIERS : [])
  await owner.query('begin')
  try {
    const r = await owner.query<{ id: string }>(
      `insert into placement.councils (name, synthetic, active_policy_version, properties_version) values ($1, $2, $3, $4) returning id`,
      [c.name, c.synthetic ?? true, rs.version, `inventory ${now.slice(0, 16).replace('T', ' ')} (set-up)`],
    )
    const id = r.rows[0].id
    if (c.anchorEmail) await owner.query(`update placement.councils set anchor_email = $2 where id = $1`, [id, c.anchorEmail])
    await owner.query(`insert into placement.policy_versions (council_id, version, hash, body) values ($1, $2, $3, $4)`, [
      id,
      rs.version,
      rs.hash,
      canonicalize(rs),
    ])
    for (const s of suppliers) await owner.query(`insert into placement.suppliers (council_id, id, body) values ($1, $2, $3)`, [id, s.id, JSON.stringify(s)])
    for (const p of props) await owner.query(`insert into placement.properties (council_id, id, body) values ($1, $2, $3)`, [id, p.id, JSON.stringify(p)])
    await owner.query('commit')
    return { id, policyVersion: rs.version }
  } catch (e) {
    await owner.query('rollback')
    throw e
  }
}

export interface NewMember {
  userId: string
  councilId: string
  email: string
  name: string
  role: StaffRole
  team?: string
  active?: boolean
  /** Local development only */
  mfaExempt?: boolean
}

export async function addMember(owner: pg.ClientBase, m: NewMember): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(m.userId)) throw new Error('The user id must be the Supabase Auth user id (a UUID).')
  if (!(ROLES as string[]).includes(m.role)) throw new Error(`Unknown role ${m.role}.`)
  await owner.query(
    `insert into placement.members (user_id, council_id, email, name, role, team, active, mfa_exempt) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [m.userId.toLowerCase(), m.councilId, m.email.toLowerCase(), m.name, m.role, m.team ?? '', m.active ?? true, m.mfaExempt ?? false],
  )
}
