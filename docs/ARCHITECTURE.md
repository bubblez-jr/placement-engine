# Architecture

A single-page React app (Vite, TypeScript, Tailwind v4) and two small serverless functions that hold the journey-time key. The engine is plain TypeScript with no UI or storage dependencies, so the same code can later run in a Supabase Edge Function or a Node service.

```
api/               Vercel functions (Node.js runtime, London region): the only code that sees the TravelTime key
  travel-matrix.ts   POST coordinates and arrival times → minutes and distances (wires _lib/handlers.ts)
  travel-status.ts   GET whether TravelTime is configured; ?check=1 makes one small real request
  _lib/contract.ts   the browser ↔ function contract and its strict validation (shared with the client)
  _lib/traveltime.ts everything TravelTime-specific: request builder, response parser, limits, error mapping
  _lib/handlers.ts   the functions' logic as plain functions of a Request, tested with a mocked fetch
src/
  engine/          pure decision logic (no I/O)
    types.ts         domain model: Household, Property, Ruleset, Candidate, SearchResult, Decision, staff and actors
    validate.ts      validateHousehold(): errors and warnings; runSearch refuses a household with errors
    journeys.ts      the day journeys are planned for; what a search records about where its journey times came from
    householdImport.ts  reading a placement-household/1 file into a household for the form (never searches)
    subsidyTable.ts  checks on an official LHA table (CSV): columns, plausibility, duplicates, citation; the diff
    csvLine.ts       one CSV line into cells
    access.ts        access needs per person: required questions, effective needs (union of "yes"), labels
    permissions.ts   can(user, action, context): the role × action matrix; assertCan() throws PermissionError
    decision.ts      decision and consent rules; exceptions; the six-week emergency reason and move-on plan
    placement.ts     placement state machine: steps, what each needs, approval gating, extensions, foldPlacement()
    occupancy.ts     who holds or occupies which property when, as night ranges; units counted over time (capacityFor), messages
    transfer.ts      moves between placements and searches after an offer ended: when they are open, the links, decide-time checks
    inventory.ts     what an import would do to households already placed: removals and fewer units refused, availability flagged
    tasks.ts         deriveTasks(): every task at `now`, idempotent, with escalation; completion rules; taskCounts(), the one way to count
    policy.ts        hold, approval, ladder and task parameters (defaults for older policy versions)
    text.ts          quoting someone's words
    bedrooms.ts      LHA size criteria (bedroom need), family test
    gates.ts         hard gates with legal basis; required certificates
    scoring.ts       applicable factors, effective weights, value functions, location tiers
    cost.ts          subsidy, net TA cost, education and household costs, risks
    search.ts        runSearch(): journeys → gates → scores → cost → rank → sensitivity → explanation
    explain.ts       plain-English templates (recommendation, comparisons, rejections)
    clocks.ts        statutory deadlines from a decision
    dates.ts         dates, UK wall-clock time and working days, all from an instant passed in
  travel/
    provider.ts      TravelProvider interface: a matrix of minutes, each with its source, and a run summary
    estimate.ts      estimate from straight-line distance (the demo, and the fallback)
    traveltime.ts    the browser side of TravelTime: calls this site's functions, falls back to the estimate, says why
  places/
    postcodes.ts     a UK postcode to a location with postcodes.io (from the browser; postcode only)
  audit/
    canonical.ts     canonical JSON
    hash.ts          SHA-256 (Web Crypto)
    chain.ts         append-only hash chain + verification
    snapshot.ts      chain payloads: decision snapshots (v1, v2) and events
    records.ts       version-aware read views shared by every screen: decider, consent now, deadlines now,
                     placements, approvals, tasks, and the story of a decision for the audit pack
    provenance.ts    where a search's journey times and subsidy figures came from (older searches: estimate, illustrative)
    exports.ts       the case note, the placements CSV and the decision JSON, built from sealed records
    ruleset.ts       rule-set hashing
  auth/            AuthProvider interface, DemoAuth (labelled demo sign-in), session context
  data/            synthetic demo data (households, properties, places, staff) + CSV import/export (checked row by row, all or nothing)
  store/
    data.ts          AppData (schema 2), seed
    migrate.ts       schema 1 → 2 on load
    commands.ts      every change: takes the actor from the session, checks permissions and rules, returns new data;
                     also the household import (read only), exports (sealed first) and the subsidy table
    demo.ts          synthetic demo history, sealed through the same commands; demo reset
    app.tsx          React context wiring commands to state and localStorage; the coarse clock; nav.tsx in-page router
  ui/              screens and shared components
  pdf/             audit pack PDF (@react-pdf/renderer, lazy-loaded)
tests/             Vitest: engine units, five end-to-end scenarios, audit chain, CSV, the functions and providers with a mocked fetch
scripts/           headless-browser walkthrough with screenshots (both builds; outside services answered by Playwright routes)
docs/examples/     two synthetic household files in the import format
```

## Data flow

1. Nothing renders until someone signs in. `auth/` holds the `AuthProvider` interface; today's `DemoAuth` lets you pick a synthetic staff member, with no password, for the length of the browser tab. A pilot adds a single sign-on implementation behind the same interface.
2. `store/app.tsx` loads demo data from localStorage (key `placement-engine/v2`), migrating schema-1 data from the MVP's key if that is all there is, or seeds it: one hashed rule-set, 26 properties, 6 suppliers and the synthetic demo history (below).
3. Every change goes through `store/commands.ts`. Each command takes the actor from the session, calls `assertCan()` and the engine's validation, and returns new data. The React layer only reads the clock and the session at the edge and saves the result.
4. **New placement** builds a `Household`, typed, or imported from a file (`cmdImportHousehold` reads it and stamps who imported it; it never searches), with places picked from the synthetic examples or found by postcode. `cmdSearch` works out occupancy at that moment and calls `runSearch()`, which validates the household first and refuses on errors, then asks the travel provider for journeys (below). The `SearchResult` keeps the warnings, who ran it, where its journey times came from and which subsidy figures its costs used.
5. Screens read the stored result. Opening the results, property details and the comparison updates a review log kept in memory.
6. `cmdDecide` checks the decision, consent and six-week rules, checks again that nobody has taken the property since the search ran, builds a `placement-decision/2` snapshot with the signed-in actor, the consent record and the decision's terms (exceptions, hold, planned end, move-on plan), computes statutory clocks, appends it to the hash chain and stores it. A later consent answer is a `placement-event/1` record pointing to the decision.
7. The placement page, the Tasks and Approvals screens and the properties screen show what `audit/records.ts` and the engine work out from the chain, the inventory and `now`: placements, occupancy, approvals and tasks. Each step, approval, extension and task completion is a command that appends a `placement-event/1` record (step 6). Recording the move-in at a transfer's new placement appends two records in one command: the move-in, then the old placement's move-out on the same date pointing at the new decision.
8. **Find a move** and **Search again for this case** open the form with the sealed household of the linked decision; `cmdSearch` takes the link (`transferFrom`, `follows`, by record number), checks it (`validateSearchLinks`) and stores it on the search; `cmdDecide` checks a move is still a move (`transferDecisionBlock`) and seals the link in the decision's terms.
9. Property imports go through `cmdImportProperties`: the CSV is parsed and checked row by row (`data/csv.ts`), then `validateInventoryChange` (`engine/inventory.ts`) refuses a change that would take a room away from a household; any error and nothing changes.
10. The audit pack renders from the sealed records only, never from live data, through `audit/records.ts` so schema-1 and V2 records share one code path. The PDF does the same. Its only time-dependent line, where things stand now, is labelled as worked out when the pack was opened.
11. Exports (`cmdExport`) build the case note, CSV or JSON from sealed records, seal a `records_exported` event with a SHA-256 fingerprint of the content, and only then hand the content to the screen to download or copy ([INTEGRATION.md](INTEGRATION.md)).

## Journey times

`runSearch` works out the day to plan for from the date needed: the first Tuesday, Wednesday or Thursday on or after it, outside the summer, Christmas and Easter school holidays (`journeyPlanningDate`, pure). Each place keeps its own arrive-by time; the last settled area is planned for 09:00. It then calls the `TravelProvider` it was given.

- The **single-file demo** (`npm run build:demo`) always uses the estimate and contains no call to the functions.
- The **hosted build** uses `createTravelTimeProvider` (`src/travel/traveltime.ts`): it asks `/api/travel-status` once, and if TravelTime is configured posts coordinates and arrival times to `/api/travel-matrix` in pieces of at most 60 properties × 12 places. On any failure (not configured, the status check failing, a refused request, a bad key, a rate limit, a timeout, an answer of the wrong shape or size) it uses the estimate for every journey and records why. Pairs TravelTime does not answer are filled with the estimate and marked. A "no route" answer (nothing within 4 hours) is kept as no route.
- Seeded demo history and the tests use the estimate.

The search records, per journey, `source: 'traveltime' | 'estimate'`, and for the search: what was asked for, the outcome (`measured`, `estimated` or `mixed`), the fallback reason and how many journeys it covered, the planning day, and the counts. The results, the property page, the comparison, the audit pack, the PDF, the case note and the CSV say so in words. Searches recorded before phase 3 have none of these fields and read as the estimate.

**Unverified until a key exists.** `api/_lib/traveltime.ts` was written from TravelTime's public v4 `time-filter` documentation without a key or network access. Not verified: the request field names and nesting (`locations[].coords`, `arrival_searches[]` with `arrival_location_id`, `departure_location_ids`, `transportation.type`, `arrival_time`, `travel_time`, `properties`); the response shape (`results[].search_id`, `locations[].properties` as a list, `unreachable`); the limits used (4 hours as the most `travel_time`, 10 searches per request); whether `distance` comes back for public transport; which HTTP statuses mean a bad key, a rate limit or a bad request; and whether TravelTime plans on the exact date asked or maps it onto its own timetable period. Each wrong guess fails loudly (an error code, the estimate, a warning on the results) rather than producing plausible minutes. Also not verified: deployment on Vercel itself (the functions use the Web `Request`/`Response` handler signature and `.js` import specifiers for ESM; they compile and run under plain Node here, but no deployment was made).

**Switching it on:** a TravelTime account; `TRAVELTIME_APP_ID` and `TRAVELTIME_API_KEY` set as Vercel environment variables (Production); redeploy; open `/api/travel-status?check=1` and see `"configured": true` and `"check": { "ok": true, … }`; run a search and see "Public transport times from TravelTime" at the top of the results. Written permission from TravelTime to store their times in sealed records is still needed ([PILOT-READINESS.md](PILOT-READINESS.md)).

## Costs and the subsidy table

The rule-set's subsidy block has a status: `illustrative` (the shipped table, and every version published before phase 3, which has no status) or `official`, which also needs a citation, the source document's date and the day it was loaded (`subsidyStatusOf` in `engine/cost.ts`). The official table comes in only through `cmdPublishSubsidyTable`, which runs the CSV checks again and publishes a new signed version; the weights screen cannot change the table. Every cost basis, the cost explanation and every screen and record that shows a subsidy figure says which it is. School transport fares and taxi rates are labelled as the council's own assumptions.

## Time

The engine and the commands never read the clock: `now` is an argument. Hold expiry, due and escalation states, the six-week day counter and "10:00 the next working day" are all computed from it, in UK time (`Europe/London`, with summer time, from the standard time-zone data, so the answer is the same on every run).

The React store reads the clock at the edge. Screens use the store's `now`, which ticks every 30 seconds, when the tab regains focus and after every change, so a page left open does not go stale. Commands get a fresh time when they run. Nothing derived from the viewing time is sealed: a record holds only the time it was made and facts computed from that (a hold's end, an out-of-hours approval's due time).

## What is stored and what is worked out

Stored (sealed) facts: decisions with their terms, each placement step, changed planned ends, approvals and rejections, "placed out of hours", consent updates, and task completions, reassignments and cancellations. Worked out on demand by pure functions: a placement's state (including an expired hold), occupancy, the approval state, and the whole task list. Two derived things are sealed on purpose, as evidence of what applied at the time: a decision's terms (exceptions, hold end, planned end), and the title of a task when it is completed or moved, so a completed task still reads correctly after its trigger has gone.

## The chain and old data

A chain record is `{ seq, prevHash, rowHash, snapshot }` with `rowHash = sha256(seq|prevHash|canonical(snapshot))`, unchanged since the MVP. The payload under `snapshot` is a union: `placement-decision/1` (sealed by the MVP, read only), `placement-decision/2` (with `terms` from phase 2), or `placement-event/1` (consent updates, placement steps, changed planned ends, approvals, out-of-hours approval to follow, and task completions, reassignments and cancellations). An event points to its decision (`about`), or, for a task about a property, to the property (`about: null`, `propertyId`). The key keeps its MVP name so old records and exported JSON read the same way.

V3 phase A adds no storage change either. New facts are new optional fields: `units` on a property (absent: one), a room or unit reference on a provider confirmation, `transferFrom` and `follows` on a search and in a decision's terms, `transferredTo` on a move-out closed by a transfer. Old records read without them. `tests/matrix.test.ts` (Q18) loads both fixtures and checks every property reads as one unit and the chains verify.

Migration (`store/migrate.ts`) never touches a sealed record; schema-1 records verify as they are. Schema 2 is written under a new key and the schema-1 copy is left in place, so returning to the earlier deployment loses nothing. Phase 2 adds no storage change: its records are new payload types in the same chain. Phase 3 adds none either: its new fields (journey provenance, the subsidy status, place sources, the import record) are optional and read with defaults, and the export record is a new event type (`records_exported`; `about` and `caseRef` are null for an export of every placement). Decisions sealed before phase 2 have no `terms` and are read as a placement held from the decision time under the default policy, with no exceptions (`placementBaseOf()` in `audit/records.ts`). `tests/fixtures/schema1-localstorage.json` was produced by the MVP code and `tests/fixtures/schema2-localstorage.json` by the phase 1 code; both are regression fixtures.

## Demo history

A fresh browser, and "Reset demo data", get synthetic history from `store/demo.ts`: the same commands an officer uses, run at backdated times as the synthetic staff member who would have acted, so every permission and rule is checked and every record verifies. Each record carries a "Seeded demo history" note and the placement page labels it.

## Hosted mode (V3 phase B)

The app has two modes, chosen when it is built. **Demo mode** is everything above: browser storage, the demo sign-in, the tamper demo and the reset. **Hosted mode** (`VITE_BACKEND=hosted` with `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` at build time) has real sign-in and one shared Postgres database per deployment, with each council's data kept apart. Without that configuration the build is the demo, byte for byte in behaviour: the hosted code sits behind a build-time constant (`__HOSTED__`, set in `vite.config.ts`) and a dynamic import, so the demo bundles do not contain it (a test greps both builds).

```
supabase/migrations/   SQL Jorge runs once per project (idempotent: safe to run again as a set)
server/                the hosted API: plain TypeScript over the same engine and commands
  config.ts              environment variables, checked; anything missing means "not configured" (503), never open
  auth.ts                session token verification (jose: signature from the project's published keys, expiry, issuer, audience, aal2)
  db.ts                  the connection pool and asCaller(): one transaction under the caller's identity
  state.ts               load a council's state into AppData; write back exactly what a command changed
  routes.ts              THE route table: every operation, the permission it needs, whether it takes the council lock
  handler.ts             Request → Response: config, token, membership, permission, transaction, errors
  staff.ts               staff invitations through Supabase Auth's admin API (the only use of the service key)
api/v1.ts              the Vercel function: wires handler.ts (bundled to api/_lib/hosted.bundle.js by `npm run build:server`)
src/hosted/            the browser side, loaded only in a hosted build: sign-in, two-step verification, the remote store, staff admin
scripts/               create a council and its first admin, export and verify backups, the restore drill, the local hosted stack
tests/db/              the database suite (real Postgres): separation, chain, tokens, permissions, concurrency, staleness
```

### One writer, same code

The browser never writes to the database and never reads it directly. Every change is a call to `/api/v1?op=<name>`. The function verifies the token, opens one transaction under the caller's identity, takes the council's lock (for writes), loads the council's state into the same `AppData` the demo keeps in the browser, runs the same `cmd*` function from `src/store/commands.ts` with the caller as the actor and the server's clock as `now`, writes back what changed, and commits. The rules are therefore enforced on the server by the code that hundreds of tests already cover; there is no second implementation in SQL.

What "write back what changed" means (`server/state.ts`, `persistChange`): new chain records are inserted (the chain only grows: anything else throws); new searches are inserted; new policy versions are inserted and the active version updated; properties are compared by canonical JSON and inserted, updated or deleted; suppliers and the staff list must be unchanged (a command that changed them would be refused, loudly). The council's `revision` is bumped on every write so clients can tell they are behind.

**Where it stops scaling.** Every command loads the council's whole chain (a decision snapshot is roughly 60–120 KB of JSON, because it freezes every option the officer saw). That is fine for a pilot council (hundreds of records: a few MB per command, tens of milliseconds) but not for years of records. The next step is a projection table of placements and open tasks maintained in the same transaction, and loading only the chain records of live placements; the commands already work from `placementsFrom(chain)`, so the change is in `state.ts`, not the engine.

### Tables, roles and policies

All tables live in the schema `placement`, which is not exposed by Supabase's data API, and every row carries `council_id`.

| Table                          | What                                                                        | The application role may                                 |
| ------------------------------ | --------------------------------------------------------------------------- | -------------------------------------------------------- |
| `councils`                     | name, synthetic-data flag, active policy version, inventory label, revision | read its own; update the version, label and revision     |
| `members`                      | staff: Auth user id, council, name, role, team, email, active               | read its own council; an admin inserts and updates       |
| `policy_versions`              | each published rule-set: version, hash, exact canonical text                | read; insert (never update or delete: trigger)           |
| `suppliers`                    | approved suppliers                                                          | read                                                     |
| `properties`                   | the inventory                                                               | read, insert, update, delete                             |
| `searches`                     | search results (the household as searched, every candidate)                 | read, insert                                             |
| `chain_records`                | the sealed records: seq, prev hash, row hash, the exact text hashed         | read, insert (never update, delete or truncate: trigger) |
| `chain_heads`                  | each council's latest seq and hash; the row the council lock takes          | read (moved only by the insert trigger)                  |
| `chain_anchors`                | the daily copy of each head                                                 | read (written only by the anchor function)               |
| `reminder_log`, `travel_usage` | empty, for phase C (reminders sent; TravelTime use per day)                 | read, insert                                             |

Roles: `placement_api` is the login role the function connects as; it is `NOINHERIT` and has no privileges of its own. Each transaction starts with `SET LOCAL ROLE placement_app` (the role that holds the table privileges above) and sets `request.jwt.claims` to the verified token's claims, as Supabase's own data API does. Every table has row-level security on, with one policy for `placement_app`: `council_id = placement.current_council()`. `current_council()` reads the claims and returns the caller's council only if the member exists, is active, and the token is at `aal2` (two-step verification completed). So a query the function forgets to filter returns the caller's council's rows or nothing; a deactivated member, an unknown user or a token without two-step verification sees nothing at all, whatever our code does. `anon`, `authenticated` and `service_role` (Supabase's roles for the data API) have no privileges on the schema at all, so a user's own token cannot reach the tables directly. `placement_anchor` may only execute the anchor function.

### The chain in the database

- `chain_records` stores, for each record, `payload` as **the exact canonical JSON text that was hashed** (a `json`-free `text` column: Postgres never re-serialises it). The row hash is `sha256(seq|prev_hash|payload)`, as in the browser; verification hashes the stored text.
- A `BEFORE INSERT` trigger (`placement.chain_insert`) locks the council's head row, refuses a record whose `seq` is not head + 1, whose `prev_hash` is not the head's hash, or whose `row_hash` is not the SHA-256 of exactly that text (computed by Postgres), and moves the head. Sequence numbers can therefore neither repeat nor skip, and a record cannot be inserted with a hash that does not match its content, even by a bug in our code.
- `BEFORE UPDATE`, `BEFORE DELETE` and `BEFORE TRUNCATE` triggers refuse every change, and no application role is granted those privileges. The same holds for `policy_versions` and `chain_anchors`. (The database owner can still drop a trigger; the daily anchor and the backups make that detectable.)
- Old records (browser exports, the fixtures) verify exactly as before: the canonical text of a parsed record is the text that was hashed.

### Locking: no simultaneous double booking

Every write runs as: `BEGIN` → `SET LOCAL ROLE placement_app` → claims → `SELECT placement.lock_council()` (a `SELECT … FOR UPDATE` on the caller's council's `chain_heads` row) → load → command → write → `COMMIT`. A second command for the same council waits at the lock until the first commits, then loads state that includes the first's records, so the engine's decide-time re-check (`capacityFor` in `cmdDecide`), the extension check (`cmdExtendStay`), the import check (`validateInventoryChange`) and the transfer move-in all see every earlier booking. The transfer move-in's two records are written in the one transaction. Councils do not wait for each other. The insert trigger's head check is a second barrier: even without the lock, two commands built on the same head cannot both append.

### Routes

One function, `api/v1.ts`, with the operation in the query string (`/api/v1?op=decide`). `server/routes.ts` is the single table of operations: method, the permission from `engine/permissions.ts` checked before anything is loaded (the command checks again inside), whether it takes the council lock, and the handler. Phase D's authorisation tests iterate over this table; a route added without a test fails `tests/db/routes.test.ts`.

The demo-only actions (`run_tamper_demo`, `reset_demo`) have no route, so they do not exist in hosted mode.

### Sign-in and token verification

Supabase Auth, email and password, with a TOTP second step required. The browser uses `@supabase/auth-js` for sign-in, enrolment and the challenge, and sends the access token as `Authorization: Bearer` to the API. `server/auth.ts` verifies the token itself with `jose`: the signature against the project's published keys (`<SUPABASE_URL>/auth/v1/.well-known/jwks.json`, asymmetric keys only: ES256 or RS256), the expiry, the issuer (`<SUPABASE_URL>/auth/v1`) and the audience (`authenticated`), and requires `aal: "aal2"`. Council and role come only from `members`; nothing in the token's metadata or the request body decides them. Two-step verification can be switched off only for local development (`AUTH_ALLOW_NO_MFA=1` is ignored when `VERCEL_ENV` is `production` or `preview`, and the member must also be marked `mfa_exempt` by the database owner, because the database refuses `aal1` tokens too).

### Staying in step

The hosted store (`src/hosted/store.tsx`) provides the same `AppApi` as the demo store, so screens do not know the mode. It fetches the council's state from the API on sign-in, on focus, every 15 seconds and after every command (each command's response carries the new state). Each command carries the revision the screen was built on; a refusal when the revision has moved says so and reloads. Policy publishing also checks the version the draft was built on. Searches run on the server.

### Backups

`scripts/backup-export.ts` writes each council's state and chain (with the exact hashed text) to a JSON file; `scripts/backup-verify.ts` verifies a file end to end; `scripts/restore-drill.sh` dumps the database, restores it into an empty one, verifies every chain and compares row counts. A daily scheduled call (`/api/v1?op=anchor`, Vercel cron, authenticated by `CRON_SECRET`) copies every council's head into `chain_anchors`. See [BACKUPS.md](BACKUPS.md).

### Decisions and deviations (phase B)

Kept up to date as the build goes; see the end of this section in the final version.

## Notes for the hosted backend (phase B)

- Every phase A rule is in a pure engine function and enforced by a `cmd*` command, so a server can run the same commands inside one transaction: `capacityFor` for room counts (search gate, `cmdDecide`, `cmdExtendStay`), `validateInventoryChange` for imports, `validateSearchLinks` and `transferDecisionBlock` for moves.
- `cmdTransition` for a transfer's move-in appends two records (the move-in, then the old placement's move-out). They must be written in the same transaction; the browser version builds both before saving either.
- Commands that must be serialised per council for the occupancy guarantee: `cmdDecide` (a room can be taken), `cmdExtendStay` (nights added), `cmdImportProperties` (units reduced or a property removed), `cmdTransition` (move-in closing another placement). The decide-time and extension checks read occupancy at that moment, so with the council's chain lock they become a guarantee.
- Imports are not yet sealed records; phase C makes each one a recorded event (who, when, the file's fingerprint, what changed). `cmdImportProperties` already returns what was added, updated and removed, and the warnings.
- Task closure when a placement ends is derived, not stored (`closedWithPlacement`), so reminder emails (phase C) should be generated only for `status: 'open'` tasks.

## Moving to a pilot

| MVP                                           | Pilot                                                                                                                                                                         |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| localStorage per browser                      | Supabase (London, eu-west-2): tables per entity, row-level security per council, MFA. Occupancy shared by every officer, with the decide-time check in one transaction        |
| In-app reminders                              | Scheduled job on the server works out tasks at its own `now` and emails owners and escalation targets                                                                         |
| Demo sign-in (no password)                    | Council single sign-on with MFA behind `AuthProvider`; the permission matrix enforced again on the server                                                                     |
| Chain in JSON                                 | `decision_snapshot` insert-only table; trigger blocks UPDATE/DELETE; `chain_head` updated in the same transaction; nightly head hash to write-once storage                    |
| Estimate, or TravelTime once the keys are set | TravelTime with written storage rights (verified with a live key), or self-hosted r5 on BODS + rail GTFS, behind the same `TravelProvider`; the functions behind real sign-in |
| Synthetic places and postcode lookup          | GIAS schools, NHS ODS GP and hospital codes as pick lists; postcodes.io or OS Open UPRN                                                                                       |
| CSV inventory                                 | Import from the council's Adam / DPS export and leased-stock list (council-sponsored API access)                                                                              |
| Typed or file-imported household              | A server-side connector to the case system (Jigsaw, Locata, NEC) producing the same `placement-household/1` format                                                            |
| Illustrative LHA table, official import built | The DWP January 2011 table loaded by the head of service, with the subsidy formula confirmed by the council's benefits team                                                   |
| Exports per browser                           | Exports recorded centrally; case notes pushed to the case system by a connector                                                                                               |

The engine API doesn't change: `runSearch(input) → SearchResult`.
