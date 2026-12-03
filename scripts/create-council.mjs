// Create a council and its first administrator (hosted mode, run once per council by the database owner).
//
//   DATABASE_OWNER_URL='postgres://postgres:…@db.<ref>.supabase.co:5432/postgres' \
//   node scripts/create-council.mjs --name "Example Borough Council" \
//     --admin-user-id <the admin's user id from Supabase Auth> --admin-email alex@example.gov.uk --admin-name "Alex Kim" \
//     [--synthetic-inventory] [--team "Digital services"] [--anchor-email records@example.gov.uk]
//
// The administrator must already exist in Supabase Auth (Authentication → Users → Invite user), so they have a user id.
// The council starts labelled as holding synthetic data; it gets the default placement policy, signed by the set-up.
// --synthetic-inventory loads the demo's invented properties and suppliers (for a trial); otherwise import the council's own.
// --anchor-email: the council's own mailbox for its daily record fingerprint (docs/BACKUPS.md, "The anchor outside the database").
import pg from 'pg'
import { importTs } from './lib/load-ts.mjs'

const args = process.argv.slice(2)
const arg = name => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const url = process.env.DATABASE_OWNER_URL
const name = arg('name')
const userId = arg('admin-user-id')
const email = arg('admin-email')
const adminName = arg('admin-name')
if (!url || !name || !userId || !email || !adminName) {
  console.error(
    'Usage: DATABASE_OWNER_URL=… node scripts/create-council.mjs --name "…" --admin-user-id <uuid> --admin-email … --admin-name "…" [--synthetic-inventory] [--team "…"] [--anchor-email …]',
  )
  process.exit(2)
}
const { createCouncil, addMember } = await importTs('server/admin.ts')
const c = new pg.Client({ connectionString: url })
await c.connect()
try {
  const { id, policyVersion } = await createCouncil(c, {
    name,
    syntheticInventory: args.includes('--synthetic-inventory'),
    anchorEmail: arg('anchor-email') ?? null,
  })
  await addMember(c, { userId, councilId: id, email, name: adminName, role: 'admin', team: arg('team') ?? '' })
  const check = await c.query(
    `select c.name, c.synthetic, h.seq, (select count(*)::int from placement.properties p where p.council_id = c.id) as properties
       from placement.councils c join placement.chain_heads h on h.council_id = c.id where c.id = $1`,
    [id],
  )
  const r = check.rows[0]
  console.log(`Created council ${r.name} (${id})`)
  console.log(`  policy version ${policyVersion}; ${r.properties} properties; chain at record ${r.seq}; labelled ${r.synthetic ? 'synthetic' : 'live'} data`)
  console.log(`  first administrator: ${adminName} <${email}> (${userId})`)
  console.log(`  daily anchor emailed to: ${arg('anchor-email') ?? 'no council address (set one: docs/BACKUPS.md)'}`)
  console.log('Next: the administrator signs in, sets up the authenticator app, and invites staff from the Staff screen.')
} finally {
  await c.end()
}
