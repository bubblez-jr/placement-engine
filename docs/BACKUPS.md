# Backups and recovery (hosted mode)

What protects a council's records in hosted mode, what has been tested here, and what the live service must have switched on. Demo mode keeps everything in the browser and has no backups beyond the officer's own exports.

## What there is

| Layer                     | What it does                                                                                                                                                                                                                                       | Where                                                      |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| The chain in the database | Insert-only (updates, deletes and truncation refused by triggers, for every role including the owner unless a trigger is dropped), gapless sequence numbers, and every row hash checked by Postgres over the exact stored text when it is inserted | `supabase/migrations/`, [ARCHITECTURE.md](ARCHITECTURE.md) |
| Daily anchor              | A scheduled call (`/api/v1?op=anchor`, Vercel cron at 02:17 UTC, `CRON_SECRET`) copies every council's latest record number and hash into `chain_anchors`, itself insert-only. A later edit to an anchored record no longer matches its anchor     | `api/v1.ts`, `vercel.json`                                 |
| Backup export             | Every council's state and chain, with each record's exact hashed text, to one JSON file (`placement-backup/1`), read in one consistent snapshot                                                                                                    | `npm run backup:export -- <file>`                          |
| Backup verification       | Checks a file end to end with no database: links, hashes over the stored text, canonical form, the head, every anchor, every policy version's hash                                                                                                 | `npm run backup:verify -- <file>`                          |
| Supabase's own backups    | Daily physical backups on paid plans, and point-in-time recovery as an add-on                                                                                                                                                                      | Supabase dashboard (not confirmable from code)             |
| Restore drill             | Dump, restore into an empty database, verify every chain, compare with the source and count rows, check the triggers still refuse edits and the API carries on                                                                                     | `npm run drill:restore`                                    |

**The anchor is in the same database.** It detects an edit made through any route that leaves the anchors alone, and it makes a backup file self-checking, but someone with the database owner's password could change both. A copy of each day's anchor outside the database (a write-once storage bucket with object lock, or an emailed digest to the council) is a go-live step: [PILOT-READINESS.md](PILOT-READINESS.md).

## Running them

```bash
# Export (the database owner's connection: it reads past row-level security)
DATABASE_OWNER_URL='postgres://postgres:…@db.<ref>.supabase.co:5432/postgres' npm run backup:export -- backup-2026-12-02.json

# Verify a file, anywhere, with no database
npm run backup:verify -- backup-2026-12-02.json
```

A backup file holds everything the council's records hold (synthetic until the council goes live; then personal data). Store it as the council's retention policy and data processing agreement say, never in the repository.

## Restoring

- **From Supabase's backups** (the normal route): restore in the Supabase dashboard, then run `npm run backup:export` against the restored project and `backup:verify` on the file. Every chain must verify and the latest anchors must match.
- **From a `pg_dump`** (the drill's route): restore into an empty database with `pg_restore --disable-triggers` as a superuser. The triggers have to be off while the rows are copied in, because the chain's insert trigger refuses records arriving with the head already at its final value; `pg_restore` turns them back on. On Supabase this needs Supabase support (the `postgres` role is not a superuser) or a restore into a self-managed Postgres.
- **From a backup file alone**: the file has everything needed to rebuild the tables, but no import script exists yet. Writing and drilling one is open (see below).

## Recorded drill

`npm run drill:restore -- --record` runs the drill against a throwaway local Postgres and writes its output here. Last run:

<!-- drill:start -->

```
Restore drill, 2026-12-03T00:10:20.881Z, PostgreSQL 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1), pg_dump (PostgreSQL) 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)

[0.7s] 1. Source database: migrations, then activity through the API
  2 councils, searches, decisions, provider confirmations, an export, a staff change and a daily anchor, all through the API

[1.3s] 2. Backup export of the source, verified with no database
  PASS Drill Borough A (synthetic): 6 records verify from the file
  PASS Drill Borough B (synthetic): 6 records verify from the file

[1.3s] 3. pg_dump of the whole database, restored into an empty database
  PASS pg_dump
  PASS pg_restore into an empty database

[1.5s] 4. Every chain in the restored database verified and compared
  PASS Drill Borough A (synthetic): 6 records verify after restore
  PASS Drill Borough B (synthetic): 6 records verify after restore
  PASS restored chains, heads, anchors and data identical to the source
  PASS row count councils: 2 → 2
  PASS row count members: 6 → 6
  PASS row count policy_versions: 2 → 2
  PASS row count suppliers: 12 → 12
  PASS row count properties: 52 → 52
  PASS row count searches: 6 → 6
  PASS row count chain_heads: 2 → 2
  PASS row count chain_records: 12 → 12
  PASS row count chain_anchors: 2 → 2
  PASS row count reminder_log: 0 → 0
  PASS row count travel_usage: 0 → 0

[1.6s] 5. The restored database still protects the chain, and the API carries on
  PASS refused: update placement.chain_records set payload = payload: chain_records is insert-only: UPDATE refused
  PASS refused: delete from placement.chain_records: chain_records is insert-only: DELETE refused
  PASS refused: truncate placement.chain_records: chain_records is insert-only: TRUNCATE refused
  PASS Drill Borough A (synthetic): a new record appended after restore (#7) and the server verifies all 7
  PASS Drill Borough B (synthetic): a new record appended after restore (#7) and the server verifies all 7

DRILL PASSED in 1.9s
```

<!-- drill:end -->

## What the live service must have, and who confirms it

These cannot be confirmed from code; they go on the go-live checklist (phase D).

- Supabase project in London (eu-west-2), on a plan with daily backups; point-in-time recovery switched on, with the retention agreed with the council. Confirmed by Jorge in the Supabase dashboard.
- Who may restore: named people with access to the Supabase organisation, with two-step verification on their Supabase accounts. Confirmed by Jorge.
- A first restore of the live project into a separate project, followed by `backup:export` and `backup:verify`, recorded like the drill above. Done by Jorge before real data goes in.
- The daily anchor running: `chain_anchors` gains a row per council per day (Vercel → Cron Jobs shows the runs). Checked by Jorge a day after switch-on.
- A copy of the anchors outside the database (write-once storage). Not built.
- An import from a backup file into an empty project (`placement-backup/1` → tables). Not built; the drill restores from `pg_dump`.
