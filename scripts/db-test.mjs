// Runs the database suite (tests/db) against a real Postgres, then tears it down.
//
//   npm run test:db [-- vitest arguments]
//
// With TEST_DATABASE_URL set (a superuser connection, as in CI's Postgres
// service), the suite creates and drops its own database there. Without it,
// this script makes a throwaway cluster with the local PostgreSQL's initdb,
// runs the suite, and stops and deletes the cluster. If neither is possible it
// fails with a message: a skipped separation test is worse than a failing one.
import { spawn } from 'node:child_process'
import { startThrowawayPg } from './lib/throwaway-pg.mjs'

const extraArgs = process.argv.slice(2)

function runVitest(env) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.db.config.ts', ...extraArgs], {
      stdio: 'inherit',
      env: { ...process.env, ...env },
    })
    child.on('exit', code => resolve(code ?? 1))
  })
}

if (process.env.TEST_DATABASE_URL) process.exit(await runVitest({}))

let pg
try {
  pg = await startThrowawayPg()
} catch (e) {
  console.error(`\nDatabase tests cannot run: ${e.message}\n`)
  process.exit(2)
}
process.on('SIGINT', () => {
  pg.stop()
  process.exit(130)
})
let code = 1
try {
  console.log(`Throwaway PostgreSQL cluster on port ${pg.port} (${pg.dir})`)
  code = await runVitest({ TEST_DATABASE_URL: pg.url })
} finally {
  pg.stop()
}
process.exit(code)
