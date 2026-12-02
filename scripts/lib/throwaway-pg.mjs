// A throwaway PostgreSQL cluster for tests, drills and the local hosted stack:
// initdb into a temporary directory (as the `postgres` user when run as root),
// start it on a free port, and stop and delete it afterwards.
import { spawnSync } from 'node:child_process'
import { chownSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function findPgBin(name) {
  const candidates = []
  const cfg = spawnSync('pg_config', ['--bindir'], { encoding: 'utf8' })
  if (cfg.status === 0) candidates.push(cfg.stdout.trim())
  for (const v of ['17', '16', '15']) candidates.push(`/usr/lib/postgresql/${v}/bin`)
  for (const dir of candidates) if (existsSync(join(dir, name))) return join(dir, name)
  const which = spawnSync('which', [name], { encoding: 'utf8' })
  return which.status === 0 ? which.stdout.trim() : null
}

export const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })

/** Start a cluster; returns { url (superuser, database postgres), port, stop() }. Throws with a plain message if it cannot. */
export async function startThrowawayPg() {
  const initdb = findPgBin('initdb')
  const pgctl = findPgBin('pg_ctl')
  if (!initdb || !pgctl)
    throw new Error('no local PostgreSQL (initdb, pg_ctl) was found. Install PostgreSQL 15+ or set TEST_DATABASE_URL to a superuser connection.')
  const isRoot = process.getuid?.() === 0
  const asPg = (bin, args) =>
    isRoot ? spawnSync('runuser', ['-u', 'postgres', '--', bin, ...args], { encoding: 'utf8' }) : spawnSync(bin, args, { encoding: 'utf8' })
  const dir = mkdtempSync(join(tmpdir(), 'placement-pg-'))
  const data = join(dir, 'data')
  if (isRoot) {
    const id = spawnSync('id', ['-u', 'postgres'], { encoding: 'utf8' })
    const gid = spawnSync('id', ['-g', 'postgres'], { encoding: 'utf8' })
    if (id.status !== 0) {
      rmSync(dir, { recursive: true, force: true })
      throw new Error('running as root, but there is no `postgres` user to run the throwaway cluster as.')
    }
    chownSync(dir, Number(id.stdout.trim()), Number(gid.stdout.trim()))
  }
  const port = await freePort()
  let started = false
  const stop = () => {
    if (started) asPg(pgctl, ['-D', data, 'stop', '-m', 'fast', '-w'])
    started = false
    rmSync(dir, { recursive: true, force: true })
  }
  const init = asPg(initdb, ['-D', data, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--locale=C'])
  if (init.status !== 0) {
    stop()
    throw new Error(`initdb failed:\n${init.stderr || init.stdout}`)
  }
  const start = asPg(pgctl, ['-D', data, '-l', join(dir, 'log'), '-o', `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1 -c fsync=off`, '-w', 'start'])
  if (start.status !== 0) {
    stop()
    throw new Error(`the throwaway cluster did not start:\n${start.stderr || start.stdout}`)
  }
  started = true
  return { url: `postgres://postgres@127.0.0.1:${port}/postgres`, port, dir, stop }
}
