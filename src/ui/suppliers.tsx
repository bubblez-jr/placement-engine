import { useState } from 'react'
import { useApp } from '../store/app'
import { useUser } from '../auth/session'
import { check } from '../engine/permissions'
import { ValidationError } from '../engine/validate'
import type { ImportPreview } from '../engine/referenceImport'
import { suppliersToCsv } from '../data/csv'
import { NotAllowed, Section } from './bits'
import { ImportPreviewView } from './importPreview'

// Hosted mode: the council's approved suppliers, shared by every officer, and
// changed only by a previewed, sealed import.
export function SuppliersSection() {
  const { data, previewSupplierImport, importSuppliers } = useApp()
  const user = useUser()
  const allowed = check(user, 'edit_properties')
  const [csv, setCsv] = useState('')
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string; lines: string[] } | null>(null)
  if (!previewSupplierImport || !importSuppliers) return null
  const fail = (err: unknown, title: string) =>
    setMessage({ ok: false, text: title, lines: err instanceof ValidationError ? err.issues.map(i => i.message) : [(err as Error).message] })
  return (
    <Section title={`Suppliers (${data.suppliers.length})`} id="suppliers">
      <div className="grid gap-3">
        <div className="scroll-x">
          <table className="table min-w-[420px]">
            <thead>
              <tr>
                <th>Id</th>
                <th>Name</th>
                <th>On the council’s framework</th>
              </tr>
            </thead>
            <tbody>
              {data.suppliers.map(s => (
                <tr key={s.id}>
                  <td className="hash">{s.id}</td>
                  <td>{s.name}</td>
                  <td>{s.approved ? 'Approved' : <span className="text-bad">Not approved: its properties are ruled out</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!allowed.ok && <NotAllowed reason={allowed.reason} />}
        <p className="text-sm text-muted">
          Paste CSV with the columns id, name, approved (yes or no). Suppliers are added or updated by id; to withdraw one, mark it not approved.
        </p>
        <div>
          <button className="btn" onClick={() => (setCsv(suppliersToCsv(data.suppliers)), setPreview(null))}>
            Start from the current list
          </button>
        </div>
        <textarea
          id="supplier-csv"
          aria-label="Supplier list as CSV"
          className="input hash min-h-28 !text-[0.8rem]"
          value={csv}
          onChange={e => (setCsv(e.target.value), setPreview(null))}
          placeholder="id,name,approved"
        />
        <div>
          <button
            id="supplier-preview-run"
            className="btn btn-primary"
            disabled={!csv.trim() || !allowed.ok || busy}
            onClick={async () => {
              setMessage(null)
              setBusy(true)
              try {
                setPreview(await previewSupplierImport({ text: csv }))
              } catch (err) {
                fail(err, 'The file could not be previewed:')
              } finally {
                setBusy(false)
              }
            }}
          >
            Preview the import
          </button>
        </div>
        {preview && (
          <ImportPreviewView
            preview={preview}
            noun="supplier"
            busy={busy}
            onDiscard={() => setPreview(null)}
            onApply={async () => {
              setBusy(true)
              try {
                const done = await importSuppliers({ text: csv, previewSha256: preview.previewSha256 })
                setMessage({ ok: true, text: `Imported: ${done.added.length} added, ${done.changed.length} changed.`, lines: [] })
                setPreview(null)
              } catch (err) {
                setPreview(null)
                fail(err, 'Nothing was imported:')
              } finally {
                setBusy(false)
              }
            }}
          />
        )}
        {message && (
          <div
            className={`callout ${message.ok ? 'border-good bg-good-soft' : 'border-bad bg-bad-soft'}`}
            role={message.ok ? 'status' : 'alert'}
            id="supplier-result"
          >
            <p className={`font-semibold ${message.ok ? 'text-good' : 'text-bad'}`}>{message.text}</p>
            {message.lines.length > 0 && (
              <ul className="mt-1.5 grid gap-1 pl-5 text-sm">
                {message.lines.map((t, i) => (
                  <li key={i} className="list-disc">
                    {t}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Section>
  )
}
