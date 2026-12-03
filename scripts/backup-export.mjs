// Export every council's state and chain (with each record's exact hashed text) to a JSON file.
//   DATABASE_OWNER_URL=postgres://… node scripts/backup-export.mjs backup-2026-12-02.json
// The connection must be the database owner's (it reads past row-level
// security). The file holds personal data once a council has real data:
// store it as the council's retention policy says.
import { writeFileSync } from 'node:fs'
import pg from 'pg'
import { importTs } from './lib/load-ts.mjs'

const url = process.env.DATABASE_OWNER_URL
const file = process.argv[2]
if (!url || !file) {
  console.error('Usage: DATABASE_OWNER_URL=postgres://… node scripts/backup-export.mjs <file.json>')
  process.exit(2)
}
const { exportBackup, verifyBackup } = await importTs('server/backup.ts')
const c = new pg.Client({ connectionString: url })
await c.connect()
try {
  const b = await exportBackup(c)
  writeFileSync(file, JSON.stringify(b))
  const v = await verifyBackup(b)
  for (const x of v.councils)
    console.log(`${x.ok ? 'OK  ' : 'FAIL'} ${x.name}: ${x.records} records${x.problems.length ? `\n     ${x.problems.join('\n     ')}` : ''}`)
  console.log(`Wrote ${file}: ${b.councils.length} councils. ${v.ok ? 'Every chain verifies.' : 'SOME CHAINS DO NOT VERIFY.'}`)
  process.exitCode = v.ok ? 0 : 1
} finally {
  await c.end()
}
