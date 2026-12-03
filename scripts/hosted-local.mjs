// Try hosted mode on this machine: a throwaway Postgres, the API, a stand-in for
// Supabase Auth and a hosted build, with one synthetic council and three people.
//   npm run build:server && npm run hosted:local
// Sign in with a printed email and password; on first sign-in the app shows the
// authenticator key: add it to an authenticator app, or ask this script for the
// current code by pressing Enter. Ctrl+C stops everything and deletes the database.
import { createInterface } from 'node:readline'
import { totp } from './lib/auth-standin.mjs'
import { startLocalHosted } from './lib/local-hosted.mjs'

const stack = await startLocalHosted({ log: m => console.log(`[stack] ${m}`) })
const council = await stack.council('Local Borough Council (synthetic data)')
const password = 'local password for testing'
const people = [
  await stack.person(council, { email: 'officer@local.example', password, name: 'Olu Officer', role: 'ta_officer', team: 'Placements' }),
  await stack.person(council, { email: 'manager@local.example', password, name: 'Mina Manager', role: 'team_manager', team: 'Placements' }),
  await stack.person(council, { email: 'admin@local.example', password, name: 'Ade Admin', role: 'admin', team: 'Digital' }),
]
console.log(`\nOpen ${stack.base}\nPassword for everyone: ${password}`)
for (const p of people) console.log(`  ${p.email}  (${p.role})`)
console.log('\nPress Enter for current authenticator codes; Ctrl+C to stop.')
const rl = createInterface({ input: process.stdin })
rl.on('line', () => {
  for (const p of people) {
    const s = stack.auth.secretOf(p.email)
    console.log(`  ${p.email}: ${s ? totp(s) : 'no authenticator set up yet'}`)
  }
})
process.on('SIGINT', async () => {
  rl.close()
  await stack.stop()
  process.exit(0)
})
