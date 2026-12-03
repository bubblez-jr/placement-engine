import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { propertiesToCsv } from '../../src/data/csv'
import type { PlacementEvent } from '../../src/audit/snapshot'
import type { ImportPreview } from '../../src/engine/referenceImport'
import { harness, type Harness, type TestCouncil } from './harness'
import { stateOf } from './flows'

// C.3 through the API against a real Postgres: the council's shared data is
// changed by one signed-in person, seen by every officer at once, and sealed.

let h: Harness
let A: TestCouncil
beforeAll(async () => {
  h = await harness()
  A = await h.council('A')
})
afterAll(() => h.close())

describe('council data through the API', () => {
  it('a compliance officer previews and applies a property import; another officer sees it at once; it is sealed', async () => {
    const st = stateOf(await h.call('state', A.by.ta_officer.token))
    const text = propertiesToCsv([{ ...st.properties[0], nightlyCharge: 123 }])
    const p = await h.call('import-preview', A.by.compliance_officer.token, { text, mode: 'add' })
    expect(p.status, p.text).toBe(200)
    const preview = p.body.result as ImportPreview
    expect(preview.changed.map(x => x.id)).toEqual([st.properties[0].id])
    // The preview changed nothing.
    expect(stateOf(await h.call('state', A.by.ta_officer.token)).properties[0].nightlyCharge).toBe(st.properties[0].nightlyCharge)
    // A wrong fingerprint is refused as stale; the right one applies.
    const wrong = await h.call('import-properties', A.by.compliance_officer.token, { text, mode: 'add', previewSha256: 'b'.repeat(64) })
    expect(wrong.status).toBe(409)
    expect(wrong.body).toMatchObject({ code: 'stale', stale: true })
    const ok = await h.call('import-properties', A.by.compliance_officer.token, { text, mode: 'add', previewSha256: preview.previewSha256 })
    expect(ok.status, ok.text).toBe(200)
    const seen = stateOf(await h.call('state', A.by.ta_officer.token))
    expect(seen.properties.find(x => x.id === st.properties[0].id)!.nightlyCharge).toBe(123)
    const rec = seen.chain[seen.chain.length - 1].snapshot as PlacementEvent
    expect(rec.actor.userId).toBe(A.by.compliance_officer.userId)
    expect(rec.event).toMatchObject({ type: 'reference_data_changed', kind: 'properties', fileSha256: preview.fileSha256, changed: [st.properties[0].id] })
    // An officer may not import at all.
    expect((await h.call('import-preview', A.by.ta_officer.token, { text, mode: 'add' })).status).toBe(403)
  })

  it('suppliers: previewed, applied, stored, sealed; a policy version published through the API is sealed too', async () => {
    const text = 'id,name,approved\nSUP-NEW-1,New Lettings (synthetic),yes'
    const p = (await h.call('supplier-preview', A.by.admin.token, { text })).body.result as ImportPreview
    const r = await h.call('import-suppliers', A.by.admin.token, { text, previewSha256: p.previewSha256 })
    expect(r.status, r.text).toBe(200)
    const rows = await h.owner.query(`select id from placement.suppliers where council_id = $1 and id = 'SUP-NEW-1'`, [A.id])
    expect(rows.rowCount).toBe(1)
    const st = stateOf(await h.call('state', A.by.ta_officer.token))
    expect(st.suppliers.some(s => s.id === 'SUP-NEW-1')).toBe(true)
    const rs = st.rulesets[st.rulesets.length - 1]
    const pub = await h.call('publish-policy', A.by.head_of_service.token, {
      draft: { ...rs, costTieBreakBand: rs.costTieBreakBand + 1 },
      equalityNote: 'A wider cost tie-break band; reviewed with the equality lead, no group affected differently.',
    })
    expect(pub.status, pub.text).toBe(200)
    const after = stateOf(pub)
    const ev = (after.chain[after.chain.length - 1].snapshot as PlacementEvent).event
    expect(ev).toMatchObject({
      type: 'reference_data_changed',
      kind: 'policy',
      previousVersion: rs.version,
      changes: [`costTieBreakBand: ${rs.costTieBreakBand} to ${rs.costTieBreakBand + 1}`],
    })
  })

  it('the first data set from files (scripts/load-council-data.mjs): preview changes nothing; apply runs the same path, sealed as the named member', async () => {
    const { loadReferenceData } = await import('../../server/load')
    const st = stateOf(await h.call('state', A.by.ta_officer.token))
    const suppliersCsv = 'id,name,approved\nSUP-FILE-1,From the council file (synthetic),yes'
    const propertiesCsv = propertiesToCsv([{ ...st.properties[1], id: 'FILE-1', label: 'From the council file', supplierId: 'SUP-FILE-1' }])
    const dry = await loadReferenceData(h.deps.db, { asUserId: A.by.compliance_officer.userId, suppliersCsv, propertiesCsv, mode: 'add', apply: false })
    expect(dry.applied).toBe(false)
    // Previewed after the suppliers it would add, so no "unknown supplier" warning.
    expect(dry.properties!.warnings.join(' ')).not.toMatch(/not on the supplier list/)
    expect(stateOf(await h.call('state', A.by.ta_officer.token)).properties.some(p => p.id === 'FILE-1')).toBe(false)
    const done = await loadReferenceData(h.deps.db, { asUserId: A.by.compliance_officer.userId, suppliersCsv, propertiesCsv, mode: 'add', apply: true })
    expect(done.applied).toBe(true)
    const after = stateOf(await h.call('state', A.by.ta_officer.token))
    expect(after.properties.some(p => p.id === 'FILE-1')).toBe(true)
    expect(after.suppliers.some(s => s.id === 'SUP-FILE-1')).toBe(true)
    for (const seq of done.sealed) expect((after.chain.find(r => r.seq === seq)!.snapshot as PlacementEvent).actor.userId).toBe(A.by.compliance_officer.userId)
    await expect(loadReferenceData(h.deps.db, { asUserId: A.by.ta_officer.userId, propertiesCsv, mode: 'add', apply: true })).rejects.toThrow(/cannot import/)
  })
})
