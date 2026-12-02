// Runs the database suite (tests/db) against a real Postgres, then tears it down.
//
//   npm run test:db
//
// With TEST_DATABASE_URL set (a superuser connection, as in CI's Postgres
// service), the suite creates and drops its own database there. Without it,
// this script makes a throwaway cluster with the local PostgreSQL's initdb
// (as the `postgres` user when run as root), starts it on a free port, runs
// the suite, and stops and deletes it. If neither is possible it fails with a
// message: a skipped separation test is worse than a failing one.
import { spawn, spawnSync } from 'node:child_process'
import { chownSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const extraArgs = process.argv.slice(2)

let cleanup = () => {}
function fail(message) {
  cleanup()
  console.error(`\nDatabase tests cannot run: ${message}\n`)
  process.exit(2)
}

function findBin(name) {
  const candidates = []
  const cfg = spawnSync('pg_config', ['--bindir'], { encoding: 'utf8' })
  if (cfg.status === 0) candidates.push(cfg.stdout.trim())
  for (const v of ['17', '16', '15']) candidates.push(`/usr/lib/postgresql/${v}/bin`)
  for (const dir of candidates) if (existsSync(join(dir, name))) return join(dir, name)
  const which = spawnSync('which', [name], { encoding: 'utf8' })
  return which.status === 0 ? which.stdout.trim() : null
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })

function runVitest(env) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.db.config.ts', ...extraArgs], {
      stdio: 'inherit',
      env: { ...process.env, ...env },
    })
    child.on('exit', code => resolve(code ?? 1))
  })
}

if (process.env.TEST_DATABASE_URL) {
  process.exit(await runVitest({}))
}

const initdb = findBin('initdb')
const pgctl = findBin('pg_ctl')
if (!initdb || !pgctl)
  fail(
    'no TEST_DATABASE_URL is set and no local PostgreSQL (initdb, pg_ctl) was found. Install PostgreSQL 15+ or point TEST_DATABASE_URL at a superuser connection.',
  )

const isRoot = process.getuid?.() === 0
const asPg = (bin, args) =>
  isRoot ? spawnSync('runuser', ['-u', 'postgres', '--', bin, ...args], { encoding: 'utf8' }) : spawnSync(bin, args, { encoding: 'utf8' })
const dir = mkdtempSync(join(tmpdir(), 'placement-pg-'))
const data = join(dir, 'data')
if (isRoot) {
  const id = spawnSync('id', ['-u', 'postgres'], { encoding: 'utf8' })
  const gid = spawnSync('id', ['-g', 'postgres'], { encoding: 'utf8' })
  if (id.status !== 0) fail('running as root, but there is no `postgres` user to run the throwaway cluster as.')
  chownSync(dir, Number(id.stdout.trim()), Number(gid.stdout.trim()))
}
const port = await freePort()
let started = false
cleanup = () => {
  if (started) asPg(pgctl, ['-D', data, 'stop', '-m', 'fast', '-w'])
  started = false
  rmSync(dir, { recursive: true, force: true })
}
process.on('SIGINT', () => {
  cleanup()
  process.exit(130)
})

let code = 1
try {
  const init = asPg(initdb, ['-D', data, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--locale=C'])
  if (init.status !== 0) fail(`initdb failed:\n${init.stderr || init.stdout}`)
  const start = asPg(pgctl, ['-D', data, '-l', join(dir, 'log'), '-o', `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1 -c fsync=off`, '-w', 'start'])
  if (start.status !== 0) fail(`the throwaway cluster did not start:\n${start.stderr || start.stdout}`)
  started = true
  console.log(`Throwaway PostgreSQL cluster on port ${port} (${dir})`)
  code = await runVitest({ TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${port}/postgres` })
} finally {
  cleanup()
}
process.exit(code)
