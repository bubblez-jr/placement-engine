import { canonicalize } from '../audit/canonical'
import { applyImport, validateInventoryChange, type ImportMode } from './inventory'
import type { OccupiedPeriod } from './occupancy'
import type { IsoDate, Property, Supplier } from './types'

// The council's shared reference data (hosted mode): what an import would do,
// worked out before anything changes, so the officer can see it and confirm.
// Pure. The preview carries a fingerprint of exactly what it showed; applying
// recomputes the preview on the data as it is at that moment and refuses if
// the fingerprint differs ("the facts changed since your preview").

export interface PreviewItem {
  id: string
  label: string
  /** For a changed item: which fields change */
  fields?: string[]
}

export interface ImportPreview {
  kind: 'properties' | 'suppliers'
  mode: ImportMode
  /** SHA-256 of the file exactly as given */
  fileSha256: string
  rows: number
  added: PreviewItem[]
  changed: PreviewItem[]
  unchanged: PreviewItem[]
  removed: PreviewItem[]
  /** Why the import cannot be applied (row problems, or rooms taken from placed households). Any entry refuses the whole file. */
  refused: string[]
  warnings: string[]
  /** Fingerprint of everything above: what the confirmation must match */
  previewSha256: string
}

/** Fields stamped at import time, not facts that change: ignored when comparing. */
const STAMPS = new Set(['availabilityConfirmedAt', 'availabilityConfirmedBy'])

function fieldsChanged(before: object, after: object): string[] {
  const a = before as Record<string, unknown>
  const b = after as Record<string, unknown>
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => !STAMPS.has(k)).sort()
  return keys.filter(k => canonicalize(a[k] ?? null) !== canonicalize(b[k] ?? null))
}

type Unsealed = Omit<ImportPreview, 'previewSha256'>

/** The part of a preview the fingerprint covers (everything the officer was shown). */
export function previewBody(p: Unsealed | ImportPreview): Unsealed {
  const { kind, mode, fileSha256, rows, added, changed, unchanged, removed, refused, warnings } = p
  return { kind, mode, fileSha256, rows, added, changed, unchanged, removed, refused, warnings }
}

export function propertyImportPreview(input: {
  current: Property[]
  incoming: Property[]
  mode: ImportMode
  rowErrors: string[]
  rowWarnings: string[]
  occupancy: OccupiedPeriod[]
  today: IsoDate
  suppliers: Supplier[]
  fileSha256: string
  rows: number
}): Unsealed {
  const { current, incoming, mode } = input
  const byId = new Map(current.map(p => [p.id, p]))
  const added: PreviewItem[] = []
  const changed: PreviewItem[] = []
  const unchanged: PreviewItem[] = []
  for (const p of incoming) {
    const before = byId.get(p.id)
    if (!before) added.push({ id: p.id, label: p.label })
    else {
      const fields = fieldsChanged(before, p)
      if (fields.length) changed.push({ id: p.id, label: p.label, fields })
      else unchanged.push({ id: p.id, label: p.label })
    }
  }
  const change = applyImport(current, incoming, mode)
  const removed = change.removed.map(id => ({ id, label: byId.get(id)?.label ?? id }))
  const refused = [...input.rowErrors]
  const seen = new Set<string>()
  for (const p of incoming) {
    if (seen.has(p.id)) refused.push(`Property id ${p.id} appears more than once.`)
    seen.add(p.id)
  }
  if (incoming.length === 0 && mode === 'replace' && !input.rowErrors.length)
    refused.push('Replacing the inventory with an empty list would remove every property.')
  const issues = input.rowErrors.length ? [] : validateInventoryChange(current, change, input.occupancy, input.today)
  refused.push(...issues.filter(i => i.severity === 'error').map(i => i.message))
  const warnings = [
    ...input.rowWarnings,
    ...issues.filter(i => i.severity === 'warning').map(i => i.message),
    ...incoming
      .filter(p => !input.suppliers.some(s => s.id === p.supplierId))
      .map(p => `${p.label} (${p.id}): supplier ${p.supplierId} is not on the supplier list, so the property is ruled out of searches until it is.`),
  ]
  return { kind: 'properties', mode, fileSha256: input.fileSha256, rows: input.rows, added, changed, unchanged, removed, refused, warnings }
}

/** Suppliers are added or updated by id; a supplier is withdrawn by marking it not approved, never deleted (its properties and records refer to it). */
export function supplierImportPreview(input: {
  current: Supplier[]
  incoming: Supplier[]
  rowErrors: string[]
  rowWarnings: string[]
  properties: Property[]
  fileSha256: string
  rows: number
}): Unsealed {
  const byId = new Map(input.current.map(s => [s.id, s]))
  const added: PreviewItem[] = []
  const changed: PreviewItem[] = []
  const unchanged: PreviewItem[] = []
  const warnings = [...input.rowWarnings]
  for (const s of input.incoming) {
    const before = byId.get(s.id)
    if (!before) added.push({ id: s.id, label: s.name })
    else {
      const fields = fieldsChanged(before, s)
      if (fields.length) changed.push({ id: s.id, label: s.name, fields })
      else unchanged.push({ id: s.id, label: s.name })
      if (before.approved && !s.approved) {
        const n = input.properties.filter(p => p.supplierId === s.id).length
        if (n)
          warnings.push(
            `${s.name} (${s.id}) would no longer be approved: its ${n} propert${n === 1 ? 'y is' : 'ies are'} ruled out of new searches. Placements already made are not changed.`,
          )
      }
    }
  }
  return {
    kind: 'suppliers',
    mode: 'add',
    fileSha256: input.fileSha256,
    rows: input.rows,
    added,
    changed,
    unchanged,
    removed: [],
    refused: [...input.rowErrors],
    warnings,
  }
}

/** One plain sentence summarising a preview, for the sealed record and the screen. */
export function previewSummary(p: Pick<ImportPreview, 'kind' | 'added' | 'changed' | 'unchanged' | 'removed'>): string {
  const noun = p.kind === 'properties' ? ['property', 'properties'] : ['supplier', 'suppliers']
  const n = (k: number) => `${k} ${k === 1 ? noun[0] : noun[1]}`
  const parts = [
    p.added.length && `${n(p.added.length)} added`,
    p.changed.length && `${n(p.changed.length)} changed`,
    p.removed.length && `${n(p.removed.length)} removed`,
    p.unchanged.length && `${n(p.unchanged.length)} unchanged`,
  ].filter(Boolean)
  return parts.length ? `${parts.join(', ')}.` : 'Nothing in the file.'
}

/** The data changed between the preview and the confirmation: nothing was applied. */
export class FactsChangedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FactsChangedError'
  }
}

/** What a new policy version changes, in short plain lines for the sealed record (never the whole rule-set). */
export function rulesetChanges(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const skip = new Set(['version', 'effectiveFrom', 'signOff', 'hash', 'subsidy'])
  const out: string[] = []
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(k => !skip.has(k)).sort()
  for (const k of keys) {
    if (canonicalize(before[k] ?? null) === canonicalize(after[k] ?? null)) continue
    if (k === 'criteria' && Array.isArray(before[k]) && Array.isArray(after[k])) {
      const was = new Map((before[k] as { key: string; weight: number }[]).map(c => [c.key, c]))
      for (const c of after[k] as { key: string; weight: number; label: string }[]) {
        const w = was.get(c.key)
        if (!w) out.push(`New factor: ${c.label}`)
        else if (w.weight !== c.weight) out.push(`Weight of ${c.label}: ${w.weight} to ${c.weight}`)
        else if (canonicalize(w) !== canonicalize(c)) out.push(`${c.label}: settings changed`)
      }
      continue
    }
    const v = (x: unknown) => (typeof x === 'number' || typeof x === 'boolean' || (typeof x === 'string' && x.length <= 60) ? String(x) : null)
    const a = v(before[k])
    const b = v(after[k])
    out.push(a !== null && b !== null ? `${k}: ${a} to ${b}` : `${k} changed`)
  }
  const sb = before.subsidy as Record<string, unknown> | undefined
  const sa = after.subsidy as Record<string, unknown> | undefined
  if (canonicalize(sb ?? null) !== canonicalize(sa ?? null)) {
    const table = (s: Record<string, unknown> | undefined) => Object.keys((s?.lhaJan2011Weekly as object) ?? {}).length
    out.push(
      `Subsidy table: ${String(sa?.status ?? 'illustrative')}${sa?.citation ? `, ${String(sa.citation)}` : ''}, ${table(sa)} rental market areas (was ${String(sb?.status ?? 'illustrative')}, ${table(sb)})`,
    )
  }
  return out.length ? out : ['No change to the rules (a new signed version of the same rules)']
}
