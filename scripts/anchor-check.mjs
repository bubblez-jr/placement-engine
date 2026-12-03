// Check the daily anchors kept outside the database against a backup file.
//   npm run anchor:check -- <backup.json> <anchors.txt> [more anchor files…]
// An anchors file is any text holding the lines the daily anchor sends out
// ("anchor <council id> <record number> <hash> <time>"): the emails saved as
// text, the scheduler's answers or an export of the function log. Make the
// backup with `npm run backup:export` (docs/BACKUPS.md). Exit 0 only if every
// anchor matches and the backup's own chains verify.
import { readFileSync } from 'node:fs'
import { importTs } from './lib/load-ts.mjs'

const [file, ...anchorFiles] = process.argv.slice(2)
if (!file || anchorFiles.length === 0) {
  console.error('Usage: npm run anchor:check -- <backup.json> <anchors.txt> [more…]')
  process.exit(2)
}
const { verifyBackup } = await importTs('server/backup.ts')
const { checkAnchors, readAnchorLines } = await importTs('server/anchor.ts')
const backup = JSON.parse(readFileSync(file, 'utf8'))
const anchors = anchorFiles.flatMap(f => readAnchorLines(readFileSync(f, 'utf8')))
if (anchors.length === 0) {
  console.error('No anchor lines found in the files given ("anchor <council id> <record number> <hash> <time>").')
  process.exit(2)
}
const chains = await verifyBackup(backup)
const r = checkAnchors(backup, anchors)
for (const c of chains.councils)
  console.log(`${c.ok ? 'OK  ' : 'FAIL'} ${c.name}: ${c.records} records verify${c.ok ? '' : `\n     ${c.problems.join('\n     ')}`}`)
console.log(`${r.checked} outside anchor(s) checked against the backup${r.unknownCouncil ? `; ${r.unknownCouncil} for councils not in this backup` : ''}.`)
for (const p of r.problems) console.log(`FAIL ${p}`)
const ok = chains.ok && r.problems.length === 0 && r.checked > 0
console.log(ok ? 'Every outside anchor matches the backup.' : 'ANCHOR CHECK FAILED.')
process.exit(ok ? 0 : 1)
