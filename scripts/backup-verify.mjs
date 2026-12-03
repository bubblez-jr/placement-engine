// Verify a backup file end to end, with no database: every chain, every hash
// over the exact stored text, the heads, the anchors and the policy versions.
//   node scripts/backup-verify.mjs backup-2026-12-02.json
import { readFileSync } from 'node:fs'
import { importTs } from './lib/load-ts.mjs'

const file = process.argv[2]
if (!file) {
  console.error('Usage: node scripts/backup-verify.mjs <file.json>')
  process.exit(2)
}
const { verifyBackup } = await importTs('server/backup.ts')
const v = await verifyBackup(JSON.parse(readFileSync(file, 'utf8')))
for (const x of v.councils)
  console.log(`${x.ok ? 'OK  ' : 'FAIL'} ${x.name}: ${x.records} records${x.problems.length ? `\n     ${x.problems.join('\n     ')}` : ''}`)
console.log(v.ok ? `${file}: every chain verifies.` : `${file}: VERIFICATION FAILED.`)
process.exit(v.ok ? 0 : 1)
