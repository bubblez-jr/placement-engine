// Load a council's approved accommodation list and suppliers from CSV files (hosted mode).
//
//   DATABASE_URL='postgres://placement_api.<ref>:…@…pooler.supabase.com:6543/postgres' \
//   node scripts/load-council-data.mjs --as <user id of an administrator or compliance officer> \
//     [--suppliers suppliers.csv] [--properties properties.csv] [--replace] [--apply]
//
// Without --apply it prints what the import would do and changes nothing. With --apply it
// works the preview out again and applies exactly that, in one transaction under the
// council's lock, sealed in the council's chain as made by the person named in --as.
// The files' formats: docs/COUNCIL-DATA.md.
import { readFileSync } from 'node:fs'
import { importTs } from './lib/load-ts.mjs'

const args = process.argv.slice(2)
const arg = name => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const url = process.env.DATABASE_URL
const as = arg('as')
const suppliers = arg('suppliers')
const properties = arg('properties')
if (!url || !as || (!suppliers && !properties)) {
  console.error(
    'Usage: DATABASE_URL=… node scripts/load-council-data.mjs --as <member user id> [--suppliers file.csv] [--properties file.csv] [--replace] [--apply]',
  )
  process.exit(2)
}
const { loadReferenceData } = await importTs('server/load.ts')
const { createDb } = await importTs('server/db.ts')
const { previewSummary } = await importTs('src/engine/referenceImport.ts')
const db = createDb(url, 1)
try {
  const r = await loadReferenceData(db, {
    asUserId: as,
    suppliersCsv: suppliers ? readFileSync(suppliers, 'utf8') : undefined,
    propertiesCsv: properties ? readFileSync(properties, 'utf8') : undefined,
    mode: args.includes('--replace') ? 'replace' : 'add',
    apply: args.includes('--apply'),
  })
  console.log(`Council: ${r.council}`)
  for (const [name, p] of [
    ['Suppliers', r.suppliers],
    ['Properties', r.properties],
  ]) {
    if (!p) continue
    console.log(`${name} (file fingerprint ${p.fileSha256.slice(0, 16)}, ${p.rows} rows): ${previewSummary(p)}`)
    for (const x of p.changed) console.log(`  changed ${x.id}: ${x.fields.join(', ')}`)
    for (const x of p.removed) console.log(`  removed ${x.id}`)
    for (const t of p.refused) console.log(`  REFUSED: ${t}`)
    for (const t of p.warnings) console.log(`  check: ${t}`)
  }
  if (!args.includes('--apply')) console.log('Preview only: nothing changed. Run again with --apply to make exactly this change.')
  else if (r.applied) console.log(`Applied and sealed as record${r.sealed.length === 1 ? '' : 's'} ${r.sealed.map(s => `#${s}`).join(', ')}.`)
  else {
    console.log('Nothing was applied: fix the refused rows and run again.')
    process.exitCode = 1
  }
} finally {
  await db.end()
}
