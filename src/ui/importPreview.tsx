import { previewSummary, type ImportPreview, type PreviewItem } from '../engine/referenceImport'

// What an import would do, shown before anything changes (hosted mode). The
// officer applies exactly this, or nothing: the server works the preview out
// again and refuses if the data changed in between.

function Items({ title, items, id, fields = false }: { title: string; items: PreviewItem[]; id: string; fields?: boolean }) {
  if (items.length === 0) return null
  return (
    <details className="text-sm" id={id} open={items.length <= 8}>
      <summary className="cursor-pointer font-semibold">
        {title} ({items.length})
      </summary>
      <ul className="mt-1 grid gap-0.5 pl-5">
        {items.slice(0, 200).map(x => (
          <li key={x.id} className="list-disc">
            {x.label} <span className="text-muted">({x.id})</span>
            {fields && x.fields?.length ? <span className="text-muted">: {x.fields.join(', ')}</span> : null}
          </li>
        ))}
        {items.length > 200 && <li className="text-muted">and {items.length - 200} more</li>}
      </ul>
    </details>
  )
}

export function ImportPreviewView({
  preview,
  noun,
  busy,
  onApply,
  onDiscard,
}: {
  preview: ImportPreview
  noun: string
  busy: boolean
  onApply: () => void
  onDiscard: () => void
}) {
  const refused = preview.refused.length > 0
  return (
    <div className="mt-3 grid gap-3 rounded-lg border border-rule p-3 sm:p-4" id={`${noun}-preview`} role="region" aria-label={`Preview of the ${noun} import`}>
      <div>
        <p className="font-semibold">
          Preview: {previewSummary(preview)} {preview.mode === 'replace' ? 'The file replaces the whole list.' : ''}
        </p>
        <p className="text-sm text-muted">
          Nothing has changed yet. File fingerprint <span className="hash">{preview.fileSha256.slice(0, 16)}</span>; {preview.rows} row
          {preview.rows === 1 ? '' : 's'}.
        </p>
      </div>
      {refused && (
        <div className="callout border-bad bg-bad-soft" role="alert" id={`${noun}-preview-refused`}>
          <p className="font-semibold text-bad">This file cannot be imported. Fix these and preview it again:</p>
          <ul className="mt-1.5 grid gap-1 pl-5 text-sm">
            {preview.refused.map((t, i) => (
              <li key={i} className="list-disc">
                {t}
              </li>
            ))}
          </ul>
        </div>
      )}
      <Items title="Added" items={preview.added} id={`${noun}-preview-added`} />
      <Items title="Changed" items={preview.changed} id={`${noun}-preview-changed`} fields />
      <Items title="Removed" items={preview.removed} id={`${noun}-preview-removed`} />
      <Items title="Unchanged" items={preview.unchanged} id={`${noun}-preview-unchanged`} />
      {preview.warnings.length > 0 && (
        <div className="callout border-warn bg-warn-soft">
          <p className="font-semibold text-warn">Check these</p>
          <ul className="mt-1.5 grid gap-1 pl-5 text-sm">
            {preview.warnings.map((t, i) => (
              <li key={i} className="list-disc">
                {t}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button id={`${noun}-apply`} className="btn btn-primary" disabled={refused || busy} onClick={onApply}>
          {busy ? 'Applying…' : 'Apply this import'}
        </button>
        <button className="btn" onClick={onDiscard} disabled={busy}>
          Discard
        </button>
        {!refused && <span className="text-sm text-muted">Every officer sees the change at once. It is sealed with your name and the file’s fingerprint.</span>}
      </div>
    </div>
  )
}
