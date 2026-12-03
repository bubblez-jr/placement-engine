import { useState } from 'react'
import { useApp } from '../../store/app'
import { useNav } from '../../store/nav'
import { formatDate, formatShortDate, formatUkTimeOn, hoursBetween, parseDate, ukDate } from '../../engine/dates'
import { freeUnitsOn, unitNoun, unitsOf, type OccupiedPeriod } from '../../engine/occupancy'
import { ValidationError } from '../../engine/validate'
import { InAppOnly, TaskList } from '../placement'
import { countsText, taskCounts } from '../../engine/tasks'
import { requiredCompliance } from '../../engine/gates'
import { propertiesToCsv } from '../../data/csv'
import type { Property } from '../../engine/types'
import { UNIT_LABEL } from '../criteria'
import { gbp, NotAllowed, PageHeader, Section } from '../bits'
import { useUser } from '../../auth/session'
import type { ImportPreview } from '../../engine/referenceImport'
import { ImportPreviewView } from '../importPreview'
import { SuppliersSection } from '../suppliers'
import { check } from '../../engine/permissions'

function complianceStatus(p: Property, req: string[], today: Date): { cls: string; text: string } {
  const missing = req.filter(t => !p.compliance.some(c => c.type === t))
  if (missing.length) return { cls: 'chip-bad', text: `${missing.length} missing` }
  const expired = p.compliance.filter(c => c.expires && parseDate(c.expires) < today)
  if (expired.length) return { cls: 'chip-bad', text: `${expired.length} expired` }
  const epc = p.compliance.find(c => c.type === 'epc')
  if (epc?.rating && !'ABCDE'.includes(epc.rating)) return { cls: 'chip-bad', text: `EPC ${epc.rating}` }
  const soon = p.compliance.filter(c => c.expires && parseDate(c.expires).getTime() - today.getTime() < 60 * 86_400_000)
  if (soon.length) return { cls: 'chip-warn', text: `${soon.length} expiring` }
  return { cls: 'chip-good', text: 'All valid' }
}

function OccupancyCell({ property, periods, today }: { property: Property; periods: OccupiedPeriod[]; today: string }) {
  const { go } = useNav()
  const { free, units } = freeUnitsOn(periods, property, today)
  const summary = units === 1 ? (free === 1 ? 'Free' : 'Taken today') : `${free} of ${units} ${unitNoun(property, units)} free today`
  return (
    <div className="grid gap-1" data-occupancy={property.id}>
      <span className={`text-sm ${free === 0 ? 'font-semibold text-bad' : periods.length ? 'font-semibold' : 'text-muted'}`}>{summary}</span>
      {periods.length > 0 && (
        <ul className="grid gap-1">
          {periods.map(o => (
            <li key={o.seq} className="text-sm">
              <span className={`chip ${o.kind === 'hold' ? 'chip-accent' : 'chip-warn'}`}>
                {o.kind === 'hold' ? 'Held' : o.kind === 'in_residence' ? 'Occupied' : 'Booked'}
              </span>{' '}
              <button className="link text-sm" onClick={() => go({ view: 'decision', seq: o.seq })}>
                {o.caseRef}
              </button>
              {o.unitReference && <span className="text-xs text-muted"> · {o.unitReference}</span>}
              <div className="text-xs whitespace-nowrap text-muted">
                {o.kind === 'hold'
                  ? `until ${formatUkTimeOn(o.holdUntil!)}`
                  : o.to === null
                    ? `since ${formatShortDate(o.from)}, past the planned end`
                    : `${formatShortDate(o.from)} to ${formatShortDate(o.to)}`}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function Properties() {
  const { data, activeRuleset, confirmAvailability, importProperties, previewPropertyImport, occupancy, tasks, now } = useApp()
  const today = ukDate(now)
  const supplyTasks = tasks.filter(t => t.propertyId && t.status === 'open')
  const user = useUser()
  const canConfirm = check(user, 'confirm_availability')
  const canImport = check(user, 'edit_properties')
  const [csv, setCsv] = useState('')
  const [mode, setMode] = useState<'add' | 'replace'>('add')
  const [result, setResult] = useState<{ ok: boolean; title: string; lines: string[]; warnings: string[] } | null>(null)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const todayDate = parseDate(today)
  const shared = !!previewPropertyImport

  async function runPreview() {
    setResult(null)
    setBusy(true)
    try {
      setPreview(await previewPropertyImport!({ text: csv, mode }))
    } catch (err) {
      const lines = err instanceof ValidationError ? err.issues.filter(i => i.severity === 'error').map(i => i.message) : [(err as Error).message]
      setResult({ ok: false, title: 'The file could not be previewed:', lines, warnings: [] })
    } finally {
      setBusy(false)
    }
  }

  async function runImport() {
    setBusy(true)
    try {
      const r = await importProperties({ text: csv, mode, ...(preview ? { previewSha256: preview.previewSha256 } : {}) })
      setPreview(null)
      const n = (k: string[], word: string) => (k.length ? `${k.length} ${word}` : '')
      setResult({
        ok: true,
        title: `Imported: ${[n(r.added, 'added'), n(r.updated, 'updated'), n(r.removed, 'removed')].filter(Boolean).join(', ') || 'no change'}.`,
        lines: [],
        warnings: r.warnings,
      })
    } catch (err) {
      const lines = err instanceof ValidationError ? err.issues.filter(i => i.severity === 'error').map(i => i.message) : [(err as Error).message]
      setPreview(null)
      setResult({
        ok: false,
        title: shared ? 'Nothing was imported:' : 'Nothing was imported. Fix these and import the file again:',
        lines,
        warnings: [],
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid gap-6">
      <PageHeader eyebrow="Supply" title="Properties">
        What the engine can offer: the council’s own stock and approved suppliers’ units. Availability is the supplier’s statement; who holds or occupies a unit
        comes from this system’s placements. The MVP takes a CSV; a pilot imports from the council’s booking platform.
      </PageHeader>

      <Section title={`Inventory (${data.properties.length})`} aside={<span className="text-sm text-muted">{data.propertiesVersion}</span>}>
        <div className="scroll-x">
          <table className="table min-w-[1100px]">
            <thead>
              <tr>
                <th>Property</th>
                <th>Type</th>
                <th className="text-right">Beds</th>
                <th className="text-right">Units</th>
                <th className="text-right">£/night</th>
                <th>Available</th>
                <th>Held or occupied</th>
                <th>Last confirmed</th>
                <th>Certificates</th>
                <th>Supplier</th>
              </tr>
            </thead>
            <tbody>
              {data.properties.map(p => {
                const age = hoursBetween(p.availabilityConfirmedAt, now)
                const stale = age > activeRuleset.staleAvailabilityHours
                const cs = complianceStatus(p, requiredCompliance(p, activeRuleset), todayDate)
                const sup = data.suppliers.find(s => s.id === p.supplierId)
                return (
                  <tr key={p.id}>
                    <td>
                      <div className="font-bold">{p.label}</div>
                      <div className="text-xs text-muted">{p.district}</div>
                    </td>
                    <td className="text-sm">{UNIT_LABEL[p.unitType]}</td>
                    <td className="num text-right">{p.bedrooms}</td>
                    <td className="num text-right">{unitsOf(p)}</td>
                    <td className="num text-right">{gbp(p.nightlyCharge)}</td>
                    <td className="num whitespace-nowrap text-sm">
                      {formatDate(p.availableFrom)}
                      {p.availableUntil && <div className="text-xs text-muted">to {formatDate(p.availableUntil)}</div>}
                    </td>
                    <td>
                      <OccupancyCell
                        property={p}
                        today={today}
                        periods={occupancy.filter(o => o.propertyId === p.id && o.kind !== 'past' && (o.to === null || o.to > today))}
                      />
                    </td>
                    <td className="text-sm">
                      <span className={`chip ${stale ? 'chip-warn' : 'chip-plain'}`}>
                        {age < 24 ? `${Math.max(1, Math.round(age))} h ago` : `${Math.round(age / 24)} days ago`}
                      </span>
                      {canConfirm.ok && (
                        <button className="btn-quiet btn ml-1 text-xs" onClick={() => void confirmAvailability(p.id).catch(() => undefined)}>
                          Confirm now<span className="sr-only"> availability of {p.label}</span>
                        </button>
                      )}
                    </td>
                    <td>
                      <span className={`chip ${cs.cls}`}>{cs.text}</span>
                    </td>
                    <td className="text-sm">{sup?.approved ? sup.name : <span className="chip chip-bad">Not approved</span>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Section>

      {!canConfirm.ok && <NotAllowed reason={canConfirm.reason} />}

      <Section
        title={`Supply and compliance tasks (${countsText(taskCounts(supplyTasks))})`}
        description="Certificates expiring within 60 days, and availability ending during a placement."
        flush
      >
        <div className="border-b border-rule px-4 py-2.5 sm:px-5">
          <InAppOnly />
        </div>
        <TaskList tasks={supplyTasks} empty="No open tasks on properties." />
      </Section>

      {shared && <SuppliersSection />}

      <Section title="Import from a spreadsheet">
        {!canImport.ok && <NotAllowed reason={`${canImport.reason} Supply and compliance officers and administrators import properties.`} className="mb-3" />}
        <p className="mb-2 text-sm text-muted">
          Paste CSV with a header row. Required: id, label, lat, lng, district, brma, bedrooms, nightly, available_from (YYYY-MM-DD). Optional: units (how many
          identical rooms or flats the row stands for; blank means one), certificates as expiry dates (gas_expires, eicr_expires), epc_band, inspected (yes/no).
          The whole file is checked first: if any row has a problem, nothing changes. A property cannot be removed, or given fewer units, while households hold
          or live in more of them.
        </p>
        <div className="mb-2 flex flex-wrap gap-2">
          <button className="btn" onClick={() => (setCsv(propertiesToCsv(data.properties.slice(0, 3))), setPreview(null))}>
            Fill with an example
          </button>
          <label className="btn cursor-pointer">
            Choose a CSV file
            <input
              id="csvfile"
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={async e => {
                const f = e.target.files?.[0]
                if (f) (setCsv(await f.text()), setPreview(null))
              }}
            />
          </label>
        </div>
        <textarea
          id="csv"
          className="input hash min-h-40 !text-[0.8rem]"
          value={csv}
          onChange={e => (setCsv(e.target.value), setPreview(null))}
          placeholder="id,uprn,label,address,…"
        />
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2">
            <input id="mode-add" type="radio" name="mode" checked={mode === 'add'} onChange={() => (setMode('add'), setPreview(null))} /> Add or update by id
          </label>
          <label className="flex items-center gap-2">
            <input id="mode-replace" type="radio" name="mode" checked={mode === 'replace'} onChange={() => (setMode('replace'), setPreview(null))} /> Replace
            the whole inventory
          </label>
          {shared ? (
            <button id="import-preview" className="btn btn-primary" disabled={!csv.trim() || !canImport.ok || busy} onClick={runPreview}>
              Preview the import
            </button>
          ) : (
            <button className="btn btn-primary" disabled={!csv.trim() || !canImport.ok} onClick={runImport}>
              Import
            </button>
          )}
        </div>
        {preview && <ImportPreviewView preview={preview} noun="property" busy={busy} onApply={runImport} onDiscard={() => setPreview(null)} />}
        {result && (
          <div className="mt-3 grid gap-2" id="import-result">
            <div className={`callout ${result.ok ? 'border-good bg-good-soft' : 'border-bad bg-bad-soft'}`} role={result.ok ? 'status' : 'alert'}>
              <p className={`font-semibold ${result.ok ? 'text-good' : 'text-bad'}`}>{result.title}</p>
              {result.lines.length > 0 && (
                <ul className="mt-1.5 grid gap-1 pl-5 text-sm" id="import-errors">
                  {result.lines.map((t, i) => (
                    <li key={i} className="list-disc">
                      {t}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {result.warnings.length > 0 && (
              <div className="callout border-warn bg-warn-soft" id="import-warnings">
                <p className="font-semibold text-warn">Check these</p>
                <ul className="mt-1.5 grid gap-1 pl-5 text-sm">
                  {result.warnings.map((t, i) => (
                    <li key={i} className="list-disc">
                      {t}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </Section>
    </div>
  )
}
