import { describe, expect, it } from 'vitest'
import { verifyChain } from '../src/audit/chain'
import { decisionRecords, describeEvent, placementOf } from '../src/audit/records'
import { isPlacementEvent, type PlacementEvent } from '../src/audit/snapshot'
import { sha256Hex } from '../src/audit/hash'
import { parsePropertiesCsv, parseSuppliersCsv, propertiesToCsv, suppliersToCsv } from '../src/data/csv'
import { defaultRuleset } from '../src/data/ruleset'
import { SCENARIOS } from '../src/data/households'
import { STAFF } from '../src/data/staff'
import { PermissionError } from '../src/engine/permissions'
import { FactsChangedError } from '../src/engine/referenceImport'
import { ValidationError } from '../src/engine/validate'
import {
  cmdApplyPropertyImport,
  cmdApplySupplierImport,
  cmdDecide,
  cmdPreviewPropertyImport,
  cmdPreviewSupplierImport,
  cmdPublishRuleset,
  cmdPublishSubsidyTable,
  cmdSearch,
  type CommandCtx,
} from '../src/store/commands'
import { activeRulesetOf, seed, type AppData } from '../src/store/data'
import { estimateProvider } from '../src/travel/estimate'
import type { ChainRecord } from '../src/audit/chain'

// C.3: the council's shared reference data (hosted mode). Every change is a
// preview the officer sees, then exactly that applied, sealed with who, when,
// the file's fingerprint and what changed. Through the same commands the
// server runs.

const TODAY = '2026-11-02'
const NOW = '2026-11-02T10:00:00.000Z'
const as = (id: string, now = NOW): CommandCtx => ({ user: STAFF.find(s => s.id === id)!, now, today: now.slice(0, 10), hosted: true })
const compliance = as('u-sup-1')
const lastEvent = (d: AppData) => d.chain[d.chain.length - 1] as ChainRecord<PlacementEvent>

describe('property import: preview, then apply exactly that', () => {
  it('the preview shows added, changed (with the fields), unchanged and refused, and changes nothing', async () => {
    // An inventory loaded from a file (the CSV carries no certificate issue dates, which the synthetic seed has).
    const s0 = await seed(NOW, TODAY)
    const d = { ...s0, properties: parsePropertiesCsv(propertiesToCsv(s0.properties), NOW, 'set-up').properties }
    const [a, b, c] = d.properties
    const text = propertiesToCsv([{ ...a, nightlyCharge: a.nightlyCharge + 5 }, b, { ...c, id: 'NEW-1', label: 'New flat 1' }])
    const p = await cmdPreviewPropertyImport(d, compliance, { text, mode: 'add' })
    expect(p.added.map(x => x.id)).toEqual(['NEW-1'])
    expect(p.changed).toEqual([{ id: a.id, label: a.label, fields: ['nightlyCharge'] }])
    expect(p.unchanged.map(x => x.id)).toEqual([b.id])
    expect(p.removed).toEqual([])
    expect(p.refused).toEqual([])
    expect(p.fileSha256).toBe(await sha256Hex(text))
    expect(p.previewSha256).toMatch(/^[0-9a-f]{64}$/)
    const bad = await cmdPreviewPropertyImport(d, compliance, { text: text.replace(/\n([^,]+),/, '\n,'), mode: 'add' })
    expect(bad.refused[0]).toMatch(/^Row 2/)
  })

  it('applies only with the preview’s fingerprint, and seals who, when, the file fingerprint and the summary', async () => {
    const d = await seed(NOW, TODAY)
    const text = propertiesToCsv([{ ...d.properties[0], nightlyCharge: 1 }])
    await expect(cmdApplyPropertyImport(d, compliance, { text, mode: 'add' })).rejects.toBeInstanceOf(ValidationError)
    await expect(cmdApplyPropertyImport(d, as('u-ta-1'), { text, mode: 'add', previewSha256: 'a'.repeat(64) })).rejects.toBeInstanceOf(PermissionError)
    const p = await cmdPreviewPropertyImport(d, compliance, { text, mode: 'add' })
    const r = await cmdApplyPropertyImport(d, as('u-sup-1', '2026-11-02T10:05:00.000Z'), { text, mode: 'add', previewSha256: p.previewSha256 })
    expect(r.data.properties.find(x => x.id === d.properties[0].id)!.nightlyCharge).toBe(1)
    const e = r.record.snapshot
    expect(e).toMatchObject({
      about: null,
      caseRef: null,
      actor: { userId: 'u-sup-1' },
      at: '2026-11-02T10:05:00.000Z',
      event: {
        type: 'reference_data_changed',
        kind: 'properties',
        mode: 'add',
        fileSha256: await sha256Hex(text),
        added: [],
        changed: [d.properties[0].id],
        removed: [],
        unchanged: 0,
        summary: '1 property changed.',
      },
    })
    // A summary, never the file: no address, no row of the CSV.
    expect(JSON.stringify(e)).not.toContain(d.properties[0].address)
    expect(describeEvent(e)).toMatch(/^Property list imported: 1 property changed\. Changed: P\d+\. File fingerprint [0-9a-f]{16}\.$/)
    expect((await verifyChain(r.data.chain)).ok).toBe(true)
  })

  it('refuses, changing nothing, when the facts changed between preview and confirmation', async () => {
    let d = await seed(NOW, TODAY)
    // Officer A previews a replace that drops one property: nothing is placed there yet, so it would apply.
    const { data, result } = await cmdSearch(d, as('u-ta-1'), SCENARIOS[0].household(TODAY), { id: 'S-1', travel: estimateProvider })
    d = data
    const target = result.recommendedId!
    const text = propertiesToCsv(d.properties.filter(p => p.id !== target))
    const p = await cmdPreviewPropertyImport(d, compliance, { text, mode: 'replace' })
    expect(p.refused).toEqual([])
    expect(p.removed.map(x => x.id)).toEqual([target])
    // Meanwhile officer B places a household there.
    d = (
      await cmdDecide(
        d,
        as('u-ta-1'),
        'S-1',
        {
          outcome: 'accepted',
          chosenPropertyId: target,
          reasonText: '',
          startDate: TODAY,
          confirmedFullListReviewed: true,
          consent: { status: 'given', givenBy: 'Adult 1', method: 'phone' },
        },
        { resultsOpenedAt: NOW, propertiesOpened: [], comparisonOpened: false },
      )
    ).data
    expect(placementOf(d.chain, decisionRecords(d.chain)[0], NOW)!.state).toBe('held')
    const before = d.chain.length
    const err = await cmdApplyPropertyImport(d, compliance, { text, mode: 'replace', previewSha256: p.previewSha256 }).catch(e => e)
    expect(err).toBeInstanceOf(FactsChangedError)
    expect(err.message).toMatch(/^Nothing was imported: the data changed after your preview \(now: .*1 problem\.\)\. Preview the file again/)
    expect(d.chain.length).toBe(before)
    // Any other change to the inventory between the two also refuses.
    const d2 = await seed(NOW, TODAY)
    const t2 = propertiesToCsv([{ ...d2.properties[0], nightlyCharge: 7 }])
    const p2 = await cmdPreviewPropertyImport(d2, compliance, { text: t2, mode: 'add' })
    const moved = { ...d2, properties: d2.properties.map((x, i) => (i === 0 ? { ...x, bedrooms: x.bedrooms + 1 } : x)) }
    await expect(cmdApplyPropertyImport(moved, compliance, { text: t2, mode: 'add', previewSha256: p2.previewSha256 })).rejects.toBeInstanceOf(
      FactsChangedError,
    )
  })

  it('a preview with refusals can never be applied', async () => {
    const d = await seed(NOW, TODAY)
    const text = 'id,label\nX,Y'
    const p = await cmdPreviewPropertyImport(d, compliance, { text, mode: 'add' })
    expect(p.refused.length).toBeGreaterThan(0)
    await expect(cmdApplyPropertyImport(d, compliance, { text, mode: 'add', previewSha256: p.previewSha256 })).rejects.toBeInstanceOf(ValidationError)
  })
})

describe('supplier import', () => {
  it('adds and updates by id, never deletes; sealed with the summary and fingerprint', async () => {
    const d = await seed(NOW, TODAY)
    const text = suppliersToCsv([
      { ...d.suppliers[0], approved: false },
      { id: 'SUP-NEW', name: 'New Lettings Ltd', approved: true },
    ])
    const p = await cmdPreviewSupplierImport(d, as('u-adm-1'), { text })
    expect(p.added.map(x => x.id)).toEqual(['SUP-NEW'])
    expect(p.changed).toEqual([{ id: d.suppliers[0].id, label: d.suppliers[0].name, fields: ['approved'] }])
    expect(p.warnings.join(' ')).toMatch(/would no longer be approved: its \d+ propert(y is|ies are) ruled out of new searches/)
    const r = await cmdApplySupplierImport(d, as('u-adm-1'), { text, previewSha256: p.previewSha256 })
    expect(r.data.suppliers.length).toBe(d.suppliers.length + 1)
    expect(r.data.suppliers.find(s => s.id === d.suppliers[0].id)!.approved).toBe(false)
    expect(r.record.snapshot.event).toMatchObject({ type: 'reference_data_changed', kind: 'suppliers', fileSha256: await sha256Hex(text), added: ['SUP-NEW'] })
    expect(parseSuppliersCsv('id,name,approved\nbad id!,x,maybe').errors).toEqual([
      'Row 2 (bad id!): id must be letters, digits, dots, dashes or underscores, at most 40 (it says "bad id!"); name must be 2 to 200 characters; approved must be yes or no (it says "maybe").',
    ])
  })
})

describe('policy changes are sealed in hosted mode', () => {
  it('a new weights version seals who, when, the versions and what changed; the demo keeps its behaviour', async () => {
    const d = await seed(NOW, TODAY)
    const rs = activeRulesetOf(d)
    const draft = { ...rs, criteria: rs.criteria.map(c => (c.key === 'school_journey' ? { ...c, weight: c.weight + 2 } : c)) }
    const note = 'Weights reviewed with the equality lead; schools weigh more for every family alike.'
    const hosted = await cmdPublishRuleset(d, as('u-hos-1'), draft, note)
    const e = lastEvent(hosted.data).snapshot
    expect(e.event).toMatchObject({ type: 'reference_data_changed', kind: 'policy', version: '1.1', previousVersion: '1.0', rulesetHash: hosted.ruleset.hash })
    expect((e.event as { changes: string[] }).changes).toEqual([`Weight of School journey: ${rs.criteria[0].weight} to ${rs.criteria[0].weight + 2}`])
    expect(e.actor.userId).toBe('u-hos-1')
    const demo = await cmdPublishRuleset(d, { ...as('u-hos-1'), hosted: undefined }, draft, note)
    expect(demo.data.chain.length).toBe(d.chain.length)
  })
  it('the subsidy table: sealed with the file’s fingerprint and a summary', async () => {
    const d = await seed(NOW, TODAY)
    const brmas = [...new Set(d.properties.map(p => p.brma))]
    const csv = ['brma,1_bed,2_bed,3_bed,4_bed', ...brmas.map((b, i) => `"${b}",${200 + i},${240 + i},${290 + i},${350 + i}`)].join('\n')
    const r = await cmdPublishSubsidyTable(d, as('u-hos-1'), {
      csv,
      citation: 'DWP, LHA rates January 2011 (test copy)',
      sourceDate: '2011-01-01',
      confirmedOfficial: true,
      equalityNote: 'Loads the official table; no change to weights or who is placed where.',
    })
    const ev = lastEvent(r.data).snapshot.event
    expect(ev).toMatchObject({ type: 'reference_data_changed', kind: 'subsidy', fileSha256: await sha256Hex(csv), version: '1.1' })
    expect((ev as { changes: string[] }).changes.join(' ')).toMatch(
      /^Subsidy table: official, DWP, LHA rates January 2011 \(test copy\), \d+ rental market areas/,
    )
    expect(defaultRuleset(NOW).version).toBe('1.0')
    expect(r.data.chain.filter(x => isPlacementEvent(x.snapshot))).toHaveLength(1)
  })
})
