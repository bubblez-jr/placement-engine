// The restore drill (B.6), run for real against a local Postgres:
//   1. a database with the real migrations and activity put in through the API;
//   2. a backup export, verified with no database;
//   3. pg_dump of the whole database, restored into an empty database;
//   4. every chain in the restored database verified, and compared with the
//      original; row counts compared table by table;
//   5. the restored database still refuses edits to the chain, and the API
//      carries on appending to it.
//   npm run drill:restore            prints the report
//   npm run drill:restore -- --record  also writes it into docs/BACKUPS.md
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { importTs } from './lib/load-ts.mjs'
import { findPgBin, startThrowawayPg } from './lib/throwaway-pg.mjs'

const lines = []
const say = l => {
  lines.push(l)
  console.log(l)
}
const t0 = Date.now()
const step = name => say(`\n[${((Date.now() - t0) / 1000).toFixed(1)}s] ${name}`)
let failed = false
const check = (name, ok, detail = '') => {
  if (!ok) failed = true
  say(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`)
}
const withDb = (url, db, user, password) => {
  const u = new URL(url)
  u.pathname = `/${db}`
  if (user) {
    u.username = user
    u.password = password ?? ''
  }
  return u.toString()
}

const pgDump = findPgBin('pg_dump')
const pgRestore = findPgBin('pg_restore')
if (!pgDump || !pgRestore) {
  console.error('The drill needs pg_dump and pg_restore from PostgreSQL 15+.')
  process.exit(2)
}
let cluster = null
let admin = process.env.TEST_DATABASE_URL
if (!admin) {
  cluster = await startThrowawayPg()
  admin = cluster.url
}
const work = mkdtempSync(join(tmpdir(), 'placement-drill-'))
const SRC = `placement_drill_src_${process.pid}`
const DST = `placement_drill_dst_${process.pid}`
const root = new pg.Client({ connectionString: admin })
await root.connect()
const version = (await root.query('show server_version')).rows[0].server_version
try {
  say(`Restore drill, ${new Date().toISOString()}, PostgreSQL ${version}, ${spawnSync(pgDump, ['--version'], { encoding: 'utf8' }).stdout.trim()}`)
  step('1. Source database: migrations, then activity through the API')
  await root.query(
    `do $$ begin if not exists (select 1 from pg_roles where rolname = 'placement_owner') then create role placement_owner login createrole password 'owner-drill'; end if; end $$`,
  )
  for (const d of [SRC, DST]) await root.query(`drop database if exists ${d}`)
  await root.query(`create database ${SRC} owner placement_owner`)
  const sup = new pg.Client({ connectionString: withDb(admin, SRC) })
  await sup.connect()
  await sup.query(readFileSync('tests/db/supabase-compat.sql', 'utf8'))
  await sup.end()
  const ownerSrc = withDb(admin, SRC, 'placement_owner', 'owner-drill')
  const o = new pg.Client({ connectionString: ownerSrc })
  await o.connect()
  for (const f of readdirSync('supabase/migrations')
    .filter(f => f.endsWith('.sql'))
    .sort())
    await o.query(readFileSync(join('supabase/migrations', f), 'utf8'))
  await o.query(`alter role placement_api login password 'api-drill'`)
  await o.end()
  const { seedDrill, drillApi } = await importTs('scripts/lib/drill-seed.ts')
  const people = await seedDrill(ownerSrc, withDb(admin, SRC, 'placement_api', 'api-drill'))
  say(`  2 councils, searches, decisions, provider confirmations, an export, a staff change and a daily anchor, all through the API`)

  const { exportBackup, verifyBackup } = await importTs('server/backup.ts')
  const exportFrom = async url => {
    const c = new pg.Client({ connectionString: url })
    await c.connect()
    try {
      return await exportBackup(c, 'drill')
    } finally {
      await c.end()
    }
  }
  step('2. Backup export of the source, verified with no database')
  const before = await exportFrom(ownerSrc)
  writeFileSync(join(work, 'backup.json'), JSON.stringify(before))
  const v1 = await verifyBackup(before)
  for (const c of v1.councils) check(`${c.name}: ${c.records} records verify from the file`, c.ok, c.problems.join('; '))

  const TABLES = [
    'councils',
    'members',
    'policy_versions',
    'suppliers',
    'properties',
    'searches',
    'chain_heads',
    'chain_records',
    'chain_anchors',
    'reminder_log',
    'travel_usage',
  ]
  const counts = async url => {
    const c = new pg.Client({ connectionString: url })
    await c.connect()
    const out = {}
    for (const t of TABLES) out[t] = (await c.query(`select count(*)::int as n from placement.${t}`)).rows[0].n
    await c.end()
    return out
  }
  const countsBefore = await counts(withDb(admin, SRC))

  step('3. pg_dump of the whole database, restored into an empty database')
  const dump = join(work, 'placement.dump')
  const u = new URL(withDb(admin, SRC))
  const connArgs = ['-h', u.hostname, '-p', u.port || '5432', '-U', decodeURIComponent(u.username)]
  const env = { ...process.env, PGPASSWORD: decodeURIComponent(u.password) }
  const d1 = spawnSync(pgDump, [...connArgs, '-Fc', '-f', dump, SRC], { encoding: 'utf8', env })
  check('pg_dump', d1.status === 0, d1.stderr.trim())
  await root.query(`create database ${DST} owner placement_owner`)
  // Triggers are disabled while the data is copied in (as a superuser): the chain's insert trigger would otherwise
  // refuse records arriving with the head already at its final value. They are back on afterwards (step 5 checks).
  const r1 = spawnSync(pgRestore, [...connArgs, '-d', DST, '--disable-triggers', '--exit-on-error', dump], { encoding: 'utf8', env })
  check('pg_restore into an empty database', r1.status === 0, r1.stderr.trim())

  step('4. Every chain in the restored database verified and compared')
  const after = await exportFrom(withDb(admin, DST, 'placement_owner', 'owner-drill'))
  const v2 = await verifyBackup(after)
  for (const c of v2.councils) check(`${c.name}: ${c.records} records verify after restore`, c.ok, c.problems.join('; '))
  check('restored chains, heads, anchors and data identical to the source', JSON.stringify(after.councils) === JSON.stringify(before.councils))
  const countsAfter = await counts(withDb(admin, DST))
  for (const t of TABLES) check(`row count ${t}: ${countsBefore[t]} → ${countsAfter[t]}`, countsBefore[t] === countsAfter[t])

  step('5. The restored database still protects the chain, and the API carries on')
  const od = new pg.Client({ connectionString: withDb(admin, DST, 'placement_owner', 'owner-drill') })
  await od.connect()
  for (const sql of ['update placement.chain_records set payload = payload', 'delete from placement.chain_records', 'truncate placement.chain_records']) {
    const r = await od.query(sql).then(
      () => 'allowed',
      e => e.message,
    )
    check(`refused: ${sql}`, /insert-only/.test(r), r)
  }
  await od.end()
  const api = await drillApi(withDb(admin, DST, 'placement_api', 'api-drill'))
  for (const [name, p] of Object.entries(people)) {
    const e = await api.call('export', p.officer, { req: { format: 'placements_csv', delivery: 'clipboard' } })
    const ver = await api.call('verify', p.officer, {}, 'GET')
    check(`${name}: a new record appended after restore (#${e.result.seq}) and the server verifies all ${ver.result.checked}`, ver.result.ok === true)
  }
  await api.close()
} catch (e) {
  failed = true
  say(`DRILL STOPPED: ${e.stack ?? e}`)
} finally {
  for (const d of [SRC, DST]) await root.query(`drop database if exists ${d} with (force)`).catch(() => undefined)
  await root.end()
  cluster?.stop()
  rmSync(work, { recursive: true, force: true })
}
say(`\n${failed ? 'DRILL FAILED' : 'DRILL PASSED'} in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
if (process.argv.includes('--record')) {
  const doc = readFileSync('docs/BACKUPS.md', 'utf8')
  const start = '<!-- drill:start -->'
  const end = '<!-- drill:end -->'
  const i = doc.indexOf(start)
  const j = doc.indexOf(end)
  if (i < 0 || j < 0) console.error('docs/BACKUPS.md has no drill markers; not recorded.')
  else writeFileSync('docs/BACKUPS.md', `${doc.slice(0, i + start.length)}\n\n\`\`\`\n${lines.join('\n').trim()}\n\`\`\`\n\n${doc.slice(j)}`)
}
process.exit(failed ? 1 : 0)
