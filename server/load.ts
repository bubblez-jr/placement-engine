import { ukDate } from '../src/engine/dates'
import { assertCan } from '../src/engine/permissions'
import type { ImportMode } from '../src/engine/inventory'
import type { ImportPreview } from '../src/engine/referenceImport'
import { cmdApplyPropertyImport, cmdApplySupplierImport, cmdPreviewPropertyImport, cmdPreviewSupplierImport, type CommandCtx } from '../src/store/commands'
import { asCaller, type Db } from './db'
import { councilRow, loadCouncil, memberRow, persistChange, staffUser } from './state'
import { checkInventorySize } from './sync'

// Loading a council's first data set (or any later one) from files, for
// scripts/load-council-data.mjs. It runs exactly the path an import from the
// Properties screen takes: as the API's least-privileged role, under a named
// member's identity (who must be active and allowed to import), under the
// council's lock, with the same preview and the same sealed record. Without
// `apply` it only previews and changes nothing.

export interface LoadInput {
  /** The member the import is made by: their user id (an administrator or compliance officer) */
  asUserId: string
  suppliersCsv?: string
  propertiesCsv?: string
  mode: ImportMode
  apply: boolean
  now?: string
}

export interface LoadResult {
  council: string
  suppliers?: ImportPreview
  properties?: ImportPreview
  applied: boolean
  sealed: number[]
}

export async function loadReferenceData(db: Db, input: LoadInput): Promise<LoadResult> {
  const claims = { sub: input.asUserId, role: 'authenticated', aal: 'aal2' }
  return asCaller(db, { claims, write: true }, async tx => {
    const me = await memberRow(tx, input.asUserId)
    if (!me) throw new Error('That user id is not an active member of any council.')
    const user = staffUser(me)
    assertCan(user, 'edit_properties')
    await tx.query('select placement.lock_council()')
    const council = (await councilRow(tx, me.councilId))!
    const now = input.now ?? new Date().toISOString()
    const ctx: CommandCtx = { user, now, today: ukDate(now), liveData: !council.synthetic || undefined, hosted: true }
    let data = await loadCouncil(tx, council)
    const before = data
    const out: LoadResult = { council: council.name, applied: false, sealed: [] }
    if (input.suppliersCsv !== undefined) {
      out.suppliers = await cmdPreviewSupplierImport(data, ctx, { text: input.suppliersCsv })
      // Applied in memory even for a preview, so the properties are previewed against the supplier list they would meet.
      if (out.suppliers.refused.length === 0) {
        const r = await cmdApplySupplierImport(data, ctx, { text: input.suppliersCsv, previewSha256: out.suppliers.previewSha256 })
        data = r.data
        out.sealed.push(r.record.seq)
      }
    }
    if (input.propertiesCsv !== undefined) {
      out.properties = await cmdPreviewPropertyImport(data, ctx, { text: input.propertiesCsv, mode: input.mode })
      if (input.apply && out.properties.refused.length === 0) {
        const r = await cmdApplyPropertyImport(data, ctx, { text: input.propertiesCsv, mode: input.mode, previewSha256: out.properties.previewSha256 })
        checkInventorySize(r.data.properties.length)
        data = r.data
        out.sealed.push(r.record.seq)
      }
    }
    const refused = (out.suppliers?.refused.length ?? 0) + (out.properties?.refused.length ?? 0)
    if (!input.apply) out.sealed = []
    if (input.apply && refused === 0 && data !== before) {
      await persistChange(tx, council.id, me.userId, before, data, { supplierChange: input.suppliersCsv !== undefined })
      out.applied = true
    }
    return out
  })
}
