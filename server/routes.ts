import { sha256Hex } from '../src/audit/hash'
import { GENESIS } from '../src/audit/chain'
import type { ConsentInput, DecisionInput } from '../src/engine/decision'
import { actorRef, ROLES, type Action } from '../src/engine/permissions'
import type { TransitionInput } from '../src/engine/placement'
import type { SubsidyImportInput } from '../src/engine/subsidyTable'
import type { Household, Ruleset, StaffRole, TaskOwner } from '../src/engine/types'
import {
  cmdCompleteTask,
  cmdConfirmAvailability,
  cmdDecide,
  cmdDecideApproval,
  cmdExport,
  cmdExtendStay,
  cmdImportHousehold,
  cmdApplyPropertyImport,
  cmdApplySupplierImport,
  cmdPreviewPropertyImport,
  cmdPreviewSupplierImport,
  cmdPlaceOutOfHours,
  cmdReleaseNoticeAddress,
  cmdPublishRuleset,
  cmdPublishSubsidyTable,
  cmdReassignTask,
  cmdCancelTask,
  cmdRecordStaffChange,
  cmdSearch,
  cmdTransition,
  cmdUpdateConsent,
  type CommandCtx,
  type ExportRequest,
} from '../src/store/commands'
import type { AppData, ReviewLog } from '../src/store/data'
import { travelUsage, type ServerTravel } from './travel'
import { remindersFor } from './reminders'
import type { Tx } from './db'
import { ApiError } from './errors'
import { checkInventorySize } from './sync'
import { membersOf, staffUser, type CouncilRow, type MemberRow } from './state'
import type { StaffAdmin } from './staff'

// THE route table. Every operation the API offers is here, with the
// permission it needs (checked before anything is loaded; the command checks
// again inside), whether it takes the council lock, and its handler. Phase D's
// authorisation tests iterate over this table, and tests/db/routes.test.ts
// fails if a route is added without being covered.
//
// The demo-only actions (run_tamper_demo, reset_demo) have no route: in
// hosted mode they do not exist.

export interface RouteCtx {
  tx: Tx
  council: CouncilRow
  me: MemberRow
  /** The command context: the caller from the membership table, the server's clock */
  ctx: CommandCtx
  /** The council's state as loaded for this request */
  data: AppData
  travel: ServerTravel
  /** Whether reminder emails can be sent (a key and a sending address are set) */
  emailConfigured: boolean
  staffAdmin: StaffAdmin
  newSearchId: () => string
}

export interface RouteResult {
  /** The council's state after the command; written back by the handler (write routes only) */
  data?: AppData
  result?: unknown
}

export interface Route {
  method: 'GET' | 'POST'
  /** null: any active member with two-step verification */
  permission: Action | null
  /** Writes: take the council lock, load, run, write back, in one transaction */
  write: boolean
  /** The route changes the membership table itself (and seals the change), so the staff list may differ afterwards */
  staffChange?: boolean
  /** A small read that does not need the council's state loaded (rc.data is empty) */
  light?: boolean
  /** The route changes the supplier list (and seals the change) */
  supplierChange?: boolean
  /** Expensive (a search, an import, an export, an invitation, publishing): a tighter per-member limit (server/limits.ts) */
  heavy?: boolean
  /** Searches the handler must load even if they are older than the recent ones */
  searchIds?: (input: Record<string, unknown>) => string[]
  run: (rc: RouteCtx, input: Record<string, unknown>) => Promise<RouteResult>
}

// ---------- Input shapes. The commands validate content; these keep the shapes honest. ----------

function bad(message: string): never {
  throw new ApiError(400, 'bad_request', message)
}
const obj = (v: unknown, name: string): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : bad(`${name} must be an object.`)
const str = (v: unknown, name: string, max = 10_000): string =>
  typeof v === 'string' && v.length <= max ? v : bad(`${name} must be text of at most ${max} characters.`)
const int = (v: unknown, name: string): number =>
  Number.isInteger(v) && (v as number) > 0 && (v as number) < 2 ** 31 ? (v as number) : bad(`${name} must be a record number.`)
const optInt = (v: unknown, name: string): number | undefined => (v === undefined || v === null ? undefined : int(v, name))
const strings = (v: unknown, name: string, max = 500): string[] =>
  Array.isArray(v) && v.length <= max && v.every(x => typeof x === 'string' && x.length <= 200) ? (v as string[]) : bad(`${name} must be a list of ids.`)
const importMode = (input: Record<string, unknown>) =>
  input.mode === 'replace' ? 'replace' : input.mode === 'add' ? 'add' : bad('mode must be add or replace.')
const role = (v: unknown): StaffRole => (typeof v === 'string' && (ROLES as string[]).includes(v) ? (v as StaffRole) : bad('Choose a role from the list.'))

function reviewLog(v: unknown): ReviewLog {
  const r = obj(v, 'review')
  const at = str(r.resultsOpenedAt, 'review.resultsOpenedAt', 40)
  if (Number.isNaN(Date.parse(at))) bad('review.resultsOpenedAt must be a time.')
  return { resultsOpenedAt: at, propertiesOpened: strings(r.propertiesOpened, 'review.propertiesOpened'), comparisonOpened: r.comparisonOpened === true }
}

/**
 * The household as the browser sent it. An import stamp naming who imported
 * the file is replaced with the signed-in person: the browser does not get to
 * name anyone. (Access answers are re-stamped by cmdSearch itself.)
 */
function household(v: unknown, ctx: CommandCtx): Household {
  const h = obj(v, 'household') as unknown as Household
  if (!h.importedFrom) return h
  const at = typeof h.importedFrom.importedAt === 'string' && Date.parse(h.importedFrom.importedAt) <= Date.parse(ctx.now) ? h.importedFrom.importedAt : ctx.now
  return { ...h, importedFrom: { ...h.importedFrom, importedBy: actorRef(ctx.user!), importedAt: at } }
}

/** A seq-addressed command: `{ seq, input }`. */
const seqInput = <T>(input: Record<string, unknown>) => ({ seq: int(input.seq, 'seq'), body: obj(input.input, 'input') as T })
const taskInput = <T>(input: Record<string, unknown>) => ({ taskId: str(input.taskId, 'taskId', 200), body: obj(input.input, 'input') as T })

/** Re-read the staff list after a membership change, for the command and the response. */
async function withStaff(rc: RouteCtx): Promise<AppData> {
  const staff = (await membersOf(rc.tx, rc.council.id)).filter(m => m.active).map(staffUser)
  return { ...rc.data, staff }
}

export const ROUTES = {
  /** Who is signed in, in which council: the browser's session. */
  session: {
    method: 'GET',
    permission: null,
    write: false,
    run: async rc => ({
      result: {
        user: staffUser(rc.me),
        email: rc.me.email,
        council: { id: rc.council.id, name: rc.council.name, synthetic: rc.council.synthetic },
      },
    }),
  },
  /** Whether real journey times are switched on, and this council's use of them today (no locations, nothing personal). */
  travel: {
    method: 'GET',
    permission: null,
    write: false,
    light: true,
    run: async rc => ({
      result: { configured: rc.travel.configured, dailyCap: rc.travel.dailyCap, usedToday: await travelUsage(rc.tx, rc.council.id, rc.ctx.today) },
    }),
  },
  /** The reminders sent to (or tried for) the signed-in person, newest first; and whether email is switched on. */
  'my-reminders': {
    method: 'GET',
    permission: null,
    write: false,
    light: true,
    run: async rc => ({ result: { emailConfigured: rc.emailConfigured, reminders: await remindersFor(rc.tx, rc.council.id, rc.me.userId) } }),
  },
  /** What the browser lacks of the council's state, one page at a time (server/sync.ts); "unchanged" if it holds this revision. */
  state: { method: 'GET', permission: null, write: false, run: async () => ({}) },
  search: {
    method: 'POST',
    permission: 'run_search',
    heavy: true,
    write: true,
    run: async (rc, input) => {
      const r = await cmdSearch(rc.data, rc.ctx, household(input.household, rc.ctx), {
        id: rc.newSearchId(),
        travel: rc.travel.forCouncil(rc.tx, rc.council.id, rc.ctx.today),
        transferFrom: optInt(input.transferFrom, 'transferFrom'),
        follows: optInt(input.follows, 'follows'),
      })
      return { data: r.data, result: { searchId: r.result.id } }
    },
  },
  decide: {
    method: 'POST',
    permission: 'record_decision',
    write: true,
    searchIds: input => [str(input.searchId, 'searchId', 200)],
    run: async (rc, input) => {
      const r = await cmdDecide(
        rc.data,
        rc.ctx,
        str(input.searchId, 'searchId', 200),
        obj(input.input, 'input') as unknown as DecisionInput,
        reviewLog(input.review),
      )
      return { data: r.data, result: { seq: r.record.seq } }
    },
  },
  consent: {
    method: 'POST',
    permission: 'record_consent',
    write: true,
    run: async (rc, input) => {
      const { seq, body } = seqInput<ConsentInput>(input)
      const r = await cmdUpdateConsent(rc.data, rc.ctx, seq, body)
      return { data: r.data, result: { seq: r.record.seq } }
    },
  },
  transition: {
    method: 'POST',
    permission: 'act_on_placement',
    write: true,
    run: async (rc, input) => {
      const { seq, body } = seqInput<TransitionInput>(input)
      const r = await cmdTransition(rc.data, rc.ctx, seq, body)
      return { data: r.data, result: { seq: r.record.seq, closedSeq: r.closed?.seq ?? null } }
    },
  },
  extend: {
    method: 'POST',
    permission: 'act_on_placement',
    write: true,
    run: async (rc, input) => {
      const { seq, body } = seqInput<{ newEnd?: string; reason?: string }>(input)
      const r = await cmdExtendStay(rc.data, rc.ctx, seq, body)
      return { data: r.data, result: { seq: r.record.seq } }
    },
  },
  approval: {
    method: 'POST',
    permission: 'approve_exception',
    write: true,
    run: async (rc, input) => {
      const { seq, body } = seqInput<{ outcome?: 'approved' | 'rejected'; reason?: string }>(input)
      const r = await cmdDecideApproval(rc.data, rc.ctx, seq, body)
      return { data: r.data, result: { seq: r.record.seq } }
    },
  },
  'out-of-hours': {
    method: 'POST',
    permission: 'act_on_placement',
    write: true,
    run: async (rc, input) => {
      const { seq, body } = seqInput<{ reason?: string }>(input)
      const r = await cmdPlaceOutOfHours(rc.data, rc.ctx, seq, body)
      return { data: r.data, result: { seq: r.record.seq } }
    },
  },
  /** Include the new address in a draft notice for a household with a safeguarding flag (a sealed, deliberate choice). */
  'notice-address': {
    method: 'POST',
    permission: 'act_on_placement',
    write: true,
    run: async (rc, input) => {
      const { seq, body } = seqInput<{ notice?: string; reason?: string }>(input)
      const r = await cmdReleaseNoticeAddress(rc.data, rc.ctx, seq, body)
      return { data: r.data, result: { seq: r.record.seq } }
    },
  },
  'task-complete': {
    method: 'POST',
    permission: 'complete_task',
    write: true,
    run: async (rc, input) => {
      const { taskId, body } = taskInput<{ evidence?: string; reference?: string }>(input)
      const r = await cmdCompleteTask(rc.data, rc.ctx, taskId, body)
      return { data: r.data, result: { seq: r.record.seq } }
    },
  },
  'task-reassign': {
    method: 'POST',
    permission: 'reassign_task',
    write: true,
    run: async (rc, input) => {
      const { taskId, body } = taskInput<{ to?: TaskOwner | null; note?: string }>(input)
      const r = await cmdReassignTask(rc.data, rc.ctx, taskId, body)
      return { data: r.data, result: { seq: r.record.seq } }
    },
  },
  'task-cancel': {
    method: 'POST',
    permission: 'cancel_task',
    write: true,
    run: async (rc, input) => {
      const { taskId, body } = taskInput<{ reason?: string }>(input)
      const r = await cmdCancelTask(rc.data, rc.ctx, taskId, body)
      return { data: r.data, result: { seq: r.record.seq } }
    },
  },
  'publish-policy': {
    method: 'POST',
    permission: 'publish_policy',
    heavy: true,
    write: true,
    run: async (rc, input) => {
      const draft = obj(input.draft, 'draft') as unknown as Ruleset
      // The draft was made from the version in use at the time: if someone published since, it would silently undo their change.
      if (draft.version !== rc.data.activeVersion)
        throw new ApiError(
          409,
          'stale',
          `Policy version ${rc.data.activeVersion} was published after you started editing version ${String(draft.version)}. Reload the policy and make your change again.`,
        )
      const r = await cmdPublishRuleset(rc.data, rc.ctx, draft, str(input.equalityNote ?? '', 'equalityNote'))
      return { data: r.data, result: { version: r.ruleset.version } }
    },
  },
  'publish-subsidy': {
    method: 'POST',
    permission: 'publish_policy',
    heavy: true,
    write: true,
    run: async (rc, input) => {
      const r = await cmdPublishSubsidyTable(rc.data, rc.ctx, obj(input.input, 'input') as unknown as SubsidyImportInput & { equalityNote?: string })
      return { data: r.data, result: { version: r.ruleset.version } }
    },
  },
  /** What a property import would do, worked out on the council's data now. Changes nothing, so it takes no lock. */
  'import-preview': {
    method: 'POST',
    permission: 'edit_properties',
    heavy: true,
    write: false,
    run: async (rc, input) => {
      const mode = importMode(input)
      const preview = await cmdPreviewPropertyImport(rc.data, rc.ctx, { text: str(input.text, 'text', 3_000_000), mode })
      const kept = preview.changed.length + preview.unchanged.length
      checkInventorySize(mode === 'replace' ? preview.added.length + kept : rc.data.properties.length + preview.added.length)
      return { result: preview }
    },
  },
  /** Apply exactly what was previewed (worked out again under the lock), and seal it. */
  'import-properties': {
    method: 'POST',
    permission: 'edit_properties',
    heavy: true,
    write: true,
    run: async (rc, input) => {
      const r = await cmdApplyPropertyImport(rc.data, rc.ctx, {
        text: str(input.text, 'text', 3_000_000),
        mode: importMode(input),
        previewSha256: str(input.previewSha256 ?? '', 'previewSha256', 64),
      })
      checkInventorySize(r.data.properties.length)
      return { data: r.data, result: { preview: r.preview, seq: r.record.seq } }
    },
  },
  'supplier-preview': {
    method: 'POST',
    permission: 'edit_properties',
    heavy: true,
    write: false,
    run: async (rc, input) => ({ result: await cmdPreviewSupplierImport(rc.data, rc.ctx, { text: str(input.text, 'text', 200_000) }) }),
  },
  'import-suppliers': {
    method: 'POST',
    permission: 'edit_properties',
    heavy: true,
    write: true,
    supplierChange: true,
    run: async (rc, input) => {
      const r = await cmdApplySupplierImport(rc.data, rc.ctx, {
        text: str(input.text, 'text', 200_000),
        previewSha256: str(input.previewSha256 ?? '', 'previewSha256', 64),
      })
      return { data: r.data, result: { preview: r.preview, seq: r.record.seq } }
    },
  },
  'confirm-availability': {
    method: 'POST',
    permission: 'confirm_availability',
    write: true,
    run: async (rc, input) => ({ data: cmdConfirmAvailability(rc.data, rc.ctx, str(input.propertyId, 'propertyId', 200)) }),
  },
  export: {
    method: 'POST',
    permission: 'export_records',
    heavy: true,
    write: true,
    run: async (rc, input) => {
      const r = await cmdExport(rc.data, rc.ctx, obj(input.req, 'req') as unknown as ExportRequest)
      return { data: r.data, result: { content: r.content, fileName: r.fileName, seq: r.record.seq } }
    },
  },
  /** Read a household file for the form. Changes nothing, so it takes no lock. */
  'import-household': {
    method: 'POST',
    permission: 'import_household',
    heavy: true,
    write: false,
    run: async (rc, input) => ({ result: cmdImportHousehold(rc.data, rc.ctx, str(input.text, 'text', 1_000_000)) }),
  },
  /** Check every seal against exactly the text that was hashed, and the head. */
  verify: {
    method: 'GET',
    permission: 'view_audit_log',
    heavy: true,
    write: false,
    run: async rc => {
      const rows = await rc.tx.query<{ seq: number; prev_hash: string; row_hash: string; payload: string }>(
        `select seq, prev_hash, row_hash, payload from placement.chain_records where council_id = $1 order by seq`,
        [rc.council.id],
      )
      const head = await rc.tx.query<{ seq: number; row_hash: string }>(`select seq, row_hash from placement.chain_heads where council_id = $1`, [
        rc.council.id,
      ])
      let prev = GENESIS
      let checked = 0
      for (const r of rows.rows) {
        const reason =
          r.seq !== checked + 1
            ? `Record ${r.seq} is out of sequence`
            : r.prev_hash !== prev
              ? `Record ${r.seq} does not link to record ${r.seq - 1}`
              : (await sha256Hex(`${r.seq}|${r.prev_hash}|${r.payload}`)) !== r.row_hash
                ? `Record ${r.seq} has been changed since it was saved`
                : null
        if (reason) return { result: { ok: false, checked, brokenAt: r.seq, reason } }
        prev = r.row_hash
        checked++
      }
      const h = head.rows[0]
      if (!h || h.seq !== checked || h.row_hash !== prev) return { result: { ok: false, checked, reason: 'The chain head does not match the last record' } }
      return { result: { ok: true, checked } }
    },
  },
  /** The council's staff, with email addresses and who is deactivated: administrators only. */
  staff: {
    method: 'GET',
    permission: 'manage_staff',
    write: false,
    run: async rc => ({ result: { members: (await membersOf(rc.tx, rc.council.id)).map(publicMember) } }),
  },
  'staff-invite': {
    method: 'POST',
    permission: 'manage_staff',
    heavy: true,
    write: true,
    staffChange: true,
    run: async (rc, input) => {
      const email = str(input.email, 'email', 320).trim().toLowerCase()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad('Enter an email address like name@council.gov.uk.')
      const name = str(input.name, 'name', 200).trim()
      if (!name) bad('Enter their name.')
      const team = str(input.team ?? '', 'team', 200).trim()
      const r = role(input.role)
      const existing = await rc.tx.query(`select 1 from placement.members where council_id = $1 and lower(email) = $2`, [rc.council.id, email])
      if (existing.rowCount) throw new ApiError(409, 'refused', 'Someone with that email address is already on the staff list.')
      const userId = await rc.staffAdmin.invite(email)
      await rc.tx.query(`insert into placement.members (user_id, council_id, email, name, role, team, invited_by) values ($1, $2, $3, $4, $5, $6, $7)`, [
        userId,
        rc.council.id,
        email,
        name,
        r,
        team,
        rc.me.userId,
      ])
      const data = await withStaff(rc)
      const sealed = await cmdRecordStaffChange(data, rc.ctx, { change: 'invited', member: { userId, name, role: r, team } })
      return { data: sealed.data, result: { userId, seq: sealed.record.seq } }
    },
  },
  'staff-update': {
    method: 'POST',
    permission: 'manage_staff',
    write: true,
    staffChange: true,
    run: async (rc, input) => {
      const userId = str(input.userId, 'userId', 64)
      const target = (await membersOf(rc.tx, rc.council.id)).find(m => m.userId === userId)
      if (!target) throw new ApiError(404, 'not_found', 'That person is not on this council’s staff list.')
      if (userId === rc.me.userId) throw new ApiError(400, 'refused', 'You cannot change your own access. Ask another administrator.')
      const newRole = input.role === undefined ? target.role : role(input.role)
      const active = input.active === undefined ? target.active : input.active === true
      if (newRole === target.role && active === target.active) bad('Nothing to change.')
      await rc.tx.query(`update placement.members set role = $3, active = $4, updated_at = now() where council_id = $1 and user_id = $2`, [
        rc.council.id,
        userId,
        newRole,
        active,
      ])
      const data = await withStaff(rc)
      const member = { userId, name: target.name, role: newRole, team: target.team }
      let d = data
      let last = 0
      if (active !== target.active) {
        const s = await cmdRecordStaffChange(d, rc.ctx, { change: active ? 'reactivated' : 'deactivated', member })
        d = s.data
        last = s.record.seq
      }
      if (newRole !== target.role) {
        const s = await cmdRecordStaffChange(d, rc.ctx, { change: 'role_changed', member, previousRole: target.role })
        d = s.data
        last = s.record.seq
      }
      return { data: d, result: { seq: last } }
    },
  },
} satisfies Record<string, Route>

export type RouteName = keyof typeof ROUTES

/**
 * The scheduled jobs (Vercel cron). Not member routes: they take the cron
 * secret, never a session, and the handler answers them before the route
 * table. Listed here so the authorisation tests cover them too.
 */
export const CRON_OPS = ['anchor', 'reminders'] as const

/** A member as an administrator sees them: no mfa_exempt flag, which only the database owner sets. */
export function publicMember(m: MemberRow) {
  return { userId: m.userId, email: m.email, name: m.name, role: m.role, team: m.team, active: m.active, createdAt: m.createdAt, updatedAt: m.updatedAt }
}

export function routeFor(op: string | null): Route | null {
  if (!op || !Object.prototype.hasOwnProperty.call(ROUTES, op)) return null
  return (ROUTES as Record<string, Route>)[op]
}
