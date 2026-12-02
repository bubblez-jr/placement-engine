// Checks what the built bundles contain.
//   node scripts/check-bundles.mjs                 dist/ and dist-demo/ (demo mode): no hosted code at all
//   node scripts/check-bundles.mjs --hosted DIR    a hosted build: no server secret, by name or by value
// For the hosted check, pass the values that were in the build's environment
// in CHECK_SECRET_VALUES (comma-separated): none may appear in the bundle.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

function files(dir) {
  if (!existsSync(dir)) return []
  const out = []
  for (const f of readdirSync(dir)) {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) out.push(...files(p))
    else if (/\.(js|html|css|map|json)$/.test(f)) out.push(p)
  }
  return out
}

// Names of server-side configuration: never in any browser bundle.
const SERVER_NAMES = [
  'DATABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'service_role',
  'CRON_SECRET',
  'placement_api',
  'postgres://',
  'postgresql://',
  'TRAVELTIME_API_KEY',
]
// Hosted code paths: never in a demo bundle.
const HOSTED_MARKERS = [
  '/api/v1',
  'auth/v1',
  'supabase',
  'GoTrue',
  'placement-engine/hosted-auth',
  'SignedOutError',
  'staff-invite',
  'mfa.enroll',
  'challengeAndVerify',
]

let failed = false
const fail = msg => {
  failed = true
  console.error(`FAIL ${msg}`)
}

const hostedIdx = process.argv.indexOf('--hosted')
if (hostedIdx >= 0) {
  const dir = process.argv[hostedIdx + 1]
  const list = files(dir)
  if (list.length === 0) fail(`${dir}: no build found`)
  const secrets = (process.env.CHECK_SECRET_VALUES ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(s => s.length >= 6)
  let sawAuth = false
  for (const f of list) {
    const text = readFileSync(f, 'utf8')
    if (text.includes('auth/v1')) sawAuth = true
    for (const n of SERVER_NAMES) if (text.includes(n)) fail(`${f} contains the server setting name "${n}"`)
    for (const s of secrets) if (text.includes(s)) fail(`${f} contains a secret value from the build environment (${s.slice(0, 4)}…)`)
  }
  if (!sawAuth) fail(`${dir}: this does not look like a hosted build (no sign-in code)`)
  console.log(`${failed ? 'FAILED' : 'OK'}: hosted build ${dir}, ${list.length} files, ${secrets.length} secret values checked, no server setting names.`)
} else {
  for (const dir of ['dist', 'dist-demo']) {
    const list = files(dir)
    if (list.length === 0) fail(`${dir}: no build found (run npm run build and npm run build:demo first)`)
    for (const f of list) {
      const text = readFileSync(f, 'utf8')
      for (const m of [...HOSTED_MARKERS, ...SERVER_NAMES]) if (text.includes(m)) fail(`${f} contains "${m}": hosted code or a server setting in a demo bundle`)
    }
    console.log(`${dir}: ${list.length} files checked`)
  }
  console.log(failed ? 'FAILED' : 'OK: no hosted code, no network calls to the hosted API or Supabase, and no server setting in the demo bundles.')
}
process.exit(failed ? 1 : 0)
