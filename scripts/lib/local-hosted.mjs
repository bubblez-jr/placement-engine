// The hosted stack on this machine, for the hosted walkthrough and for trying
// hosted mode locally: a throwaway Postgres with the real migrations (and the
// test-only Supabase stand-in for roles and the auth schema), the stand-in for
// Supabase Auth's HTTP endpoints, the API (the same bundle Vercel runs), and a
// hosted build of the app, all on one local origin.
import { spawnSync } from 'node:child_process'
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { createAuthStandin } from './auth-standin.mjs'
import { siteHeaders } from './site-headers.mjs'
import { importTs } from './load-ts.mjs'
import { freePort, startThrowawayPg } from './throwaway-pg.mjs'

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' }
export const LOCAL_ANON_KEY = 'local-anon-key-public'
const SERVICE_KEY = 'local-service-key'

function withDb(url, db, user, password) {
  const u = new URL(url)
  u.pathname = `/${db}`
  if (user) {
    u.username = user
    u.password = password ?? ''
  }
  return u.toString()
}

export async function startLocalHosted({ outDir = 'dist-hosted-local', idleMinutes = 30, pageBytes, log = () => undefined } = {}) {
  const cleanup = []
  const stop = async () => {
    while (cleanup.length)
      await Promise.resolve()
        .then(cleanup.pop())
        .catch(() => undefined)
  }
  try {
    // The database
    let admin = process.env.TEST_DATABASE_URL
    if (!admin) {
      const cluster = await startThrowawayPg()
      cleanup.push(async () => cluster.stop())
      admin = cluster.url
    }
    const dbName = `placement_local_${process.pid}`
    const root = new pg.Client({ connectionString: admin })
    await root.connect()
    await root.query(`drop database if exists ${dbName}`)
    await root.query(
      `do $$ begin if not exists (select 1 from pg_roles where rolname = 'placement_owner') then create role placement_owner login createrole password 'owner-local'; end if; end $$`,
    )
    await root.query(`create database ${dbName} owner placement_owner`)
    await root.end()
    cleanup.push(async () => {
      const r = new pg.Client({ connectionString: admin })
      await r.connect()
      await r.query(`drop database if exists ${dbName} with (force)`)
      await r.end()
    })
    const s = new pg.Client({ connectionString: withDb(admin, dbName) })
    await s.connect()
    await s.query(readFileSync('tests/db/supabase-compat.sql', 'utf8'))
    await s.end()
    const ownerUrl = withDb(admin, dbName, 'placement_owner', 'owner-local')
    const o = new pg.Client({ connectionString: ownerUrl })
    await o.connect()
    for (const f of readdirSync('supabase/migrations')
      .filter(f => f.endsWith('.sql'))
      .sort())
      await o.query(readFileSync(join('supabase/migrations', f), 'utf8'))
    await o.query(`alter role placement_api login password 'api-local'`)
    await o.end()
    const owner = new pg.Pool({ connectionString: ownerUrl, max: 3 })
    cleanup.push(() => owner.end())
    log(`database ${dbName} ready`)

    // The hosted build, pointed at this origin
    const port = await freePort()
    const base = `http://127.0.0.1:${port}`
    const built = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', outDir, '--emptyOutDir'], {
      encoding: 'utf8',
      env: { ...process.env, VITE_BACKEND: 'hosted', VITE_SUPABASE_URL: base, VITE_SUPABASE_ANON_KEY: LOCAL_ANON_KEY },
    })
    if (built.status !== 0) throw new Error(`hosted build failed:\n${built.stderr || built.stdout}`)
    log(`hosted build in ${outDir}`)

    // Sign-in stand-in and the API (the same bundle as the Vercel function)
    const auth = await createAuthStandin({ base, serviceKey: SERVICE_KEY })
    const { handle } = await import(pathToFileURL(resolve('api/_lib/hosted.bundle.js')).href)
    const env = {
      DATABASE_URL: withDb(admin, dbName, 'placement_api', 'api-local'),
      SUPABASE_URL: base,
      SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
      HOSTED_IDLE_MINUTES: String(idleMinutes),
      CRON_SECRET: 'local-cron-secret',
      APP_URL: base,
      // A smaller page budget than production's, so a short local history still loads in several pages (honoured only off Vercel).
      ...(pageBytes ? { API_PAGE_BYTES: String(pageBytes) } : {}),
    }
    // Email: off until switched on (setEmail). When on, Resend is a stand-in on this machine that keeps every message.
    const emails = []
    const setEmail = on => {
      if (on)
        Object.assign(env, {
          RESEND_API_KEY: 're_local_test_key',
          REMINDER_EMAIL_FROM: 'Placement Engine <reminders@local.test>',
          RESEND_API_URL: `${base}/resend/emails`,
        })
      else for (const k of ['RESEND_API_KEY', 'REMINDER_EMAIL_FROM', 'RESEND_API_URL']) delete env[k]
    }
    const dist = resolve(outDir)
    const apiLog = []
    const server = createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = Buffer.concat(chunks).toString('utf8')
      const url = new URL(req.url, base)
      try {
        if (url.pathname.startsWith('/auth/v1/')) return await auth.handle(req, res, url, body)
        if (url.pathname === '/resend/emails' && req.method === 'POST') {
          // The Resend stand-in: checks the key and the shape, keeps the message, answers as Resend does.
          if (req.headers.authorization !== 'Bearer re_local_test_key') {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            return res.end(JSON.stringify({ name: 'validation_error', message: 'API key is invalid' }))
          }
          const m = JSON.parse(body)
          emails.push({ ...m, idempotencyKey: req.headers['idempotency-key'] ?? null, at: Date.now() })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          return res.end(JSON.stringify({ id: `local-${emails.length}` }))
        }
        if (url.pathname === '/api/v1') {
          const headers = new Headers()
          for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
          const r = await handle(new Request(url, { method: req.method, headers, body: req.method === 'GET' ? undefined : body }), env)
          // Who called (the token's subject, read without checking: diagnostics only) and when.
          let sub = null
          try {
            sub = JSON.parse(Buffer.from((headers.get('authorization') ?? '').split('.')[1] ?? '', 'base64url').toString()).sub ?? null
          } catch {
            sub = null
          }
          apiLog.push({ at: Date.now(), op: url.searchParams.get('op'), status: r.status, sub })
          res.writeHead(r.status, { ...siteHeaders(url.pathname), ...Object.fromEntries(r.headers) })
          return res.end(Buffer.from(await r.arrayBuffer()))
        }
        let file = join(dist, decodeURIComponent(url.pathname))
        if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html')
        // The app is served with the headers vercel.json gives the deployed site, Content-Security-Policy included.
        // The Supabase project is this origin here, so 'self' stands for https://*.supabase.co.
        res.writeHead(200, { ...siteHeaders(url.pathname), 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' })
        createReadStream(file).pipe(res)
      } catch (e) {
        res.writeHead(500)
        res.end(String(e))
      }
    })
    await new Promise(r => server.listen(port, '127.0.0.1', r))
    cleanup.push(() => new Promise(r => server.close(r)))
    log(`listening on ${base}`)

    const adminTs = await importTs('server/admin.ts')
    return {
      base,
      auth,
      owner,
      apiLog,
      /** Every email the Resend stand-in received */
      emails,
      setEmail,
      /** Run the scheduled reminder job, as Vercel cron would */
      async runReminders() {
        const r = await handle(new Request(`${base}/api/v1?op=reminders`, { headers: { authorization: 'Bearer local-cron-secret' } }), env)
        return r.json()
      },
      /** A council with the synthetic inventory. */
      async council(name) {
        const c = await owner.connect()
        try {
          return (await adminTs.createCouncil(c, { name, syntheticInventory: true })).id
        } finally {
          c.release()
        }
      },
      /** A person who can sign in (stand-in) and is a member of the council (our table). */
      async person(councilId, { email, password, name, role, team = '' }) {
        const userId = auth.addUser(email, password)
        const c = await owner.connect()
        try {
          await adminTs.addMember(c, { userId, councilId, email, name, role, team })
        } finally {
          c.release()
        }
        return { userId, email, password, name, role }
      },
      stop,
    }
  } catch (e) {
    await stop()
    throw e
  }
}
