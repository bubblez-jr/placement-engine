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

The app has two modes, chosen when it is built. **Demo mode** is everything above: browser storage, the demo sign-in, the tamper demo and the reset. **Hosted mode** (`VITE_BACKEND=hosted` with `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` at build time) has real sign-in and one shared Postgres database, with each council's data kept apart. Without that configuration the build is the demo: the hosted code sits behind a build-time constant (`__HOSTED__`, set in `vite.config.ts`) and a dynamic import, so the demo bundles do not contain it, and `npm run check:bundles` (in CI) fails if they do. A hosted build without both Supabase settings refuses to build.

```
supabase/migrations/   SQL Jorge runs once per project; idempotent, so safe to run again as a set
server/                the hosted API: plain TypeScript over the same engine and commands
  config.ts              environment variables, checked; anything missing means 503 "not configured", never open
  auth.ts                session token verification (jose)
  db.ts                  the pool and asCaller(): one transaction under the caller's identity; refuses a strong login role
  state.ts               load a council's state into AppData; write back exactly what a command changed
  routes.ts              THE route table: every operation, the permission it needs, whether it writes (takes the lock)
  handler.ts             Request → Response: configuration, route, token, membership, permission, transaction, errors
  errors.ts              what went wrong → status, code, plain words (the browser rebuilds the same error classes)
  staff.ts               staff invitations through Supabase Auth's admin API (the only use of the service key)
  travel.ts              journey times for server-side searches (the same provider, answered in-process)
  admin.ts, backup.ts    owner-only set-up (a council, its first admin) and backups (export, verify)
  vercel.ts              the entry bundled into api/_lib/hosted.bundle.js (npm run build:server; committed; CI checks it)
api/v1.ts              the Vercel function over that bundle; also the daily anchor (cron)
src/hosted/            the browser side, loaded only by a hosted build: sign-in, two-step verification, the remote store, staff admin
src/Shell.tsx          the app shell, shared by both modes (moved out of App.tsx)
scripts/               create-council, backup-export/verify, restore-drill, hosted-local, walkthrough-hosted, db-test, check-bundles
scripts/lib/           throwaway Postgres, the Supabase Auth stand-in (test only), the local hosted stack
tests/db/              the database suite (real Postgres): npm run test:db
```

### One writer, same code

The browser never reads or writes the database. Every read and change is a call to `/api/v1?op=<name>` with the session token. For a change the function verifies the token, opens one transaction under the caller's identity, takes the council's lock, loads the council's state into the same `AppData` the demo keeps in the browser, runs the same `cmd*` function from `src/store/commands.ts` with the caller (from the membership table) as the actor and the server's clock as `now`, writes back what changed, and commits. The rules are enforced on the server by the code the existing tests cover; nothing is re-implemented in SQL.

"Write back what changed" (`persistChange` in `server/state.ts`): new chain records are inserted (the loaded records must be unchanged, or the transaction is refused); new searches and policy versions are inserted, never edited; properties are compared by canonical JSON and inserted, updated or deleted; suppliers and the staff list must be unchanged except on the two staff routes. The council's `revision` goes up by one on every write.

Small changes to shared code were needed: the staff directory now comes from the data (`AppData.staff`: the council's active members; absent in the demo, which keeps the synthetic directory), a council marked as holding live data leaves the "synthetic" label off its records (`CommandCtx.liveData`; every council starts synthetic), and staff changes are sealed (`cmdRecordStaffChange`, event `staff_changed`, a new action `manage_staff` for administrators). Demo behaviour is unchanged.

**Where it stops scaling.** Every command and every refresh after a change loads the council's whole chain, and a decision record is large on purpose: it freezes every option the officer saw. Measured on the demo history, a decision record is about 200 KB of JSON and a later event under 1 KB. A pilot council with a hundred decisions therefore moves about 20 MB per command (and per changed refresh, to each browser): workable for the first weeks of a pilot, not for months of use. Not measured at scale. The next step is a projection table (placements, occupancy, open tasks) maintained in the same transaction, loading the full chain only for the audit pack, and sending the browser the records it has not seen (`since=<seq>`); the commands already work from `placementsFrom(chain)`, so the change is in `state.ts` and the hosted store, not the engine.

### Tables, roles and policies

All tables live in the schema `placement`, which Supabase's data API does not expose, and every row carries `council_id`.

| Table                          | What                                                                        | `placement_app` may                                                                        |
| ------------------------------ | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `councils`                     | name, synthetic-data flag, active policy version, inventory label, revision | read its own; update the version, label and revision                                       |
| `members`                      | staff: Auth user id, council, email, name, role, team, active, `mfa_exempt` | read its own council; administrators insert and update (not `mfa_exempt`, not the council) |
| `policy_versions`              | each published rule-set: version, hash, exact canonical text                | read; insert (update, delete, truncate refused by trigger)                                 |
| `suppliers`                    | approved suppliers                                                          | read                                                                                       |
| `properties`                   | the inventory                                                               | read, insert, update, delete                                                               |
| `searches`                     | search results (the household as searched, every candidate)                 | read, insert                                                                               |
| `chain_records`                | sealed records: seq, prev hash, row hash, the exact text hashed             | read, insert (update, delete, truncate refused by trigger)                                 |
| `chain_heads`                  | each council's latest seq and hash; the row the council lock takes          | read (moved only by the insert trigger)                                                    |
| `chain_anchors`                | the daily copy of each head                                                 | read (written only by `anchor_heads()`)                                                    |
| `reminder_log`, `travel_usage` | empty, for phase C                                                          | read, insert (`travel_usage`: update the count)                                            |

**Roles.** `placement_api` is the login role the function connects as: `NOINHERIT`, no privileges of its own, a member of `placement_app` and `placement_anchor`. Each transaction starts with `SET LOCAL ROLE placement_app` and sets `request.jwt.claims` (transaction-local) to the verified token's claims, as Supabase's own data API does. `server/db.ts` refuses to run on a connection whose login role is a superuser, bypasses row-level security, or inherits privileges. `placement_anchor` may only execute `placement.anchor_heads()`. `anon`, `authenticated` and `service_role` have no privileges on the schema, so a user's own token used directly against the database reaches nothing.

**Row-level security** is on for every table, with one kind of policy, for `placement_app` only: `council_id = placement.current_council()`. `current_council()` returns the caller's council only if the member exists, is active, and the token is at `aal2` (or the owner marked the member `mfa_exempt`, for local development). So a query that forgets to filter returns the caller's own rows or nothing; a deactivated member, an unknown user or a token without two-step verification sees nothing, whatever the function's code does. The `members` table adds: only an administrator (`member_role() = 'admin'`) may insert or update.

### The chain in the database

- `chain_records.payload` is `text`: **the exact canonical JSON that was hashed**. Postgres never re-serialises it, so verification hashes exactly what was sealed. Searches and properties (not hashed) are stored as `json`, which also keeps the text as sent.
- `chain_a_scope` (caller's rights, fires first) refuses an insert by `placement_app` for any council but the caller's. It exists because row-level security's own check runs after `BEFORE` triggers; without it a cross-council insert reached the next trigger first, and its refusal would have told the caller another council's record count (found by the tests).
- `chain_insert` (owner's rights) locks the council's head row, refuses a record whose `seq` is not head + 1, whose `prev_hash` is not the head's hash, or whose `row_hash` is not `sha256(seq|prev_hash|payload)` computed by Postgres, then moves the head. Sequence numbers can neither repeat nor skip; a record cannot go in with a hash that does not match its text, even through a bug.
- `refuse_update`, `refuse_delete`, `refuse_truncate` triggers on `chain_records`, `policy_versions` and `chain_anchors`; no application role has those privileges either. The database owner could still drop a trigger: the anchors and backups make that detectable, not impossible.
- Old records (browser exports, the schema-1 and schema-2 fixtures) load and verify unchanged: the canonical text of a parsed record is the text that was hashed (tested).

### Locking: no simultaneous double booking

Every write runs as `BEGIN` (read committed) → `SET LOCAL ROLE placement_app` → claims → `SELECT placement.lock_council()` (`SELECT … FOR UPDATE` on the caller's council's head row) → load → command → write → `COMMIT`. A second write for the same council waits at the lock until the first commits, then loads state that includes it, so the decide-time re-check (`capacityFor` in `cmdDecide`), the extension check (`cmdExtendStay`), the import check (`validateInventoryChange`) and the transfer rules all see every earlier booking. A transfer's move-in writes its two records in the one transaction. Councils never wait for each other. The insert trigger's head check is a second barrier: two commands built on the same state cannot both append (tested with the lock bypassed). Reads use a read-only repeatable-read transaction and take no lock.

### Routes

One function, `api/v1.ts`, with the operation in the query string. `server/routes.ts` is the single table: method, the permission from `engine/permissions.ts` (checked before anything is loaded; the command checks again), whether it writes, and the handler.

| Operation                     | Method | Permission           |     | Operation                       | Method | Permission             |
| ----------------------------- | ------ | -------------------- | --- | ------------------------------- | ------ | ---------------------- |
| `session`                     | GET    | member               |     | `task-complete`                 | POST   | `complete_task`        |
| `state` (`&known=<revision>`) | GET    | member               |     | `task-reassign`                 | POST   | `reassign_task`        |
| `search`                      | POST   | `run_search`         |     | `task-cancel`                   | POST   | `cancel_task`          |
| `decide`                      | POST   | `record_decision`    |     | `publish-policy`                | POST   | `publish_policy`       |
| `consent`                     | POST   | `record_consent`     |     | `publish-subsidy`               | POST   | `publish_policy`       |
| `transition`                  | POST   | `act_on_placement`   |     | `import-properties`             | POST   | `edit_properties`      |
| `extend`                      | POST   | `act_on_placement`   |     | `confirm-availability`          | POST   | `confirm_availability` |
| `approval`                    | POST   | `approve_exception`  |     | `export`                        | POST   | `export_records`       |
| `out-of-hours`                | POST   | `act_on_placement`   |     | `import-household` (reads only) | POST   | `import_household`     |
| `verify`                      | GET    | `view_audit_log`     |     | `staff`                         | GET    | `manage_staff`         |
| `staff-invite`                | POST   | `manage_staff`       |     | `staff-update`                  | POST   | `manage_staff`         |
| `anchor` (cron)               | GET    | `CRON_SECRET` bearer |     |                                 |        |                        |

`tests/db/separation.test.ts` and `tests/db/routes.test.ts` iterate over this table; a route added without an attack in the separation matrix fails. The demo-only actions (`run_tamper_demo`, `reset_demo`) have no route. Request bodies are limited to 4 MB and their shapes checked before the commands see them. The function logs the route, status, an outcome code and the time only.

### Sign-in and token verification

Supabase Auth, email and password, then a TOTP code. The browser uses `@supabase/auth-js` (sign-in, invitation and password-reset links, enrolment, the challenge), keeps the session in `sessionStorage`, and sends the access token as a bearer token. `server/auth.ts` verifies it with `jose`: the signature against the project's published keys (`<SUPABASE_URL>/auth/v1/.well-known/jwks.json`; ES256 or RS256 only, so a legacy shared-secret HS256 project is refused), expiry, issuer (`<SUPABASE_URL>/auth/v1`), audience (`authenticated`), `role: authenticated`, a UUID subject, and `aal: aal2`. Council and role come only from `members`; nothing in the token's metadata or the request body decides them, and the actor on every record is built on the server. The aal1 exemption needs both `AUTH_ALLOW_NO_MFA=1` (ignored when `VERCEL_ENV` is `production` or `preview`) and the owner setting `mfa_exempt` on the member, because the database refuses aal1 too. The browser signs out after `HOSTED_IDLE_MINUTES` (default 30) without input, saying so on the sign-in screen; the same person signing in again in that tab goes back to the page they were on (`src/hosted/returnTo.ts`: only the view and record ids are kept, in `sessionStorage`; unsaved typing is deliberately not kept, because the screen was left unattended). A deliberate sign-out forgets the page. The server does not enforce inactivity (Supabase's session settings can; see HOSTED-SETUP). Council single sign-on is a later step behind the same session context.

### Staying in step

`src/hosted/store.tsx` provides the same `AppApi` as the demo store, so screens do not know the mode. It loads the council's state on sign-in and refreshes it on focus, when the tab becomes visible, every 15 seconds (`state&known=<revision>` returns "unchanged" cheaply) and after every command (each command's answer carries the new state). Each command carries the revision its screen was built on (`basis`); a refusal when the council's data has moved on is marked `stale` and reloads the state, and the screen shows the command's own plain message (for a decision, "taken after this search ran … Run the search again", with the button). Publishing a policy also checks the draft was made from the version still in use. Searches run on the server, with the same travel provider answered in-process (TravelTime when its keys are set, else the labelled estimate; phase C adds a daily cap). Reading a household file runs in the browser (it changes nothing); the server re-stamps who imported it when the search runs.

### Backups

`npm run backup:export` (owner connection) writes every council's state and chain, with each record's exact hashed text, to one file; `npm run backup:verify` checks a file with no database; `npm run drill:restore` dumps, restores into an empty database, verifies and compares. The daily anchor copies every head into `chain_anchors`. See [BACKUPS.md](BACKUPS.md).

### For phases C and D

- **Reminders (C.1):** a scheduled function can load each council with the same `loadCouncil`, but it has no member's token: give it its own role (like `placement_anchor`) with a security-definer function per council, rather than the owner's connection. `reminder_log` exists (empty); tasks with `status: 'open'` only (closure is derived).
- **Journey times (C.2):** `server/travel.ts` is where the per-council cap goes; `travel_usage` exists (empty). The public `/api/travel-*` functions still exist for the demo build.
- **Council data (C.3):** imports are not yet sealed; `import-properties` already returns what was added, updated and removed. A preview route is a read-only route (`write: false`) that runs `cmdImportProperties` without persisting.
- **Security (D.1):** the route table above is the list to test; `tests/db/routes.test.ts` already runs every route as every role, and `tests/db/tokens.test.ts` the token cases. Not yet: security headers and a content security policy for hosted mode, rate limits, a dependency audit.

### Email reminders (V3 phase C.1): design

Written before the code; the section "As built" below says where it differs.

- **What is reminded.** The job works out every open task at its own `now` with the same `tasksFrom()` the screens use, so done, cancelled and "closed with the placement" tasks (derived, never stored) are never reminded. Three levels per task, each sent **once per recipient**: `due_soon` (the task entered its due-soon window; an **urgent** task gets it as soon as it opens), `overdue` (past due; supersedes `due_soon` if that was never sent), and `escalated` (overdue by the policy's days: sent to the people holding the role the ladder names, team manager then head of service).
- **Who.** A task owned by a person goes to that person; a role queue goes to everyone currently holding the role; an escalation goes to everyone holding the target role. Only active members: a deactivated member gets nothing. Recipients come from `placement.members`, never from the chain.
- **The log's key.** `reminder_log` has one row per (council, task id, recipient, level), unique. A run **claims** a row before sending (`insert … on conflict do update … where reclaimable … returning id`), commits the claim, sends, then records `sent`, `failed` (with the failure code) or `not_sent` (permanent: email not configured, address refused). Only the run that claimed a row sends it, so two overlapping runs, or a run and an officer's command, never send the same reminder twice. A row is reclaimable if it `failed` (up to 5 attempts), if it is `not_sent` because email was not configured and email is now configured, or if it was claimed more than 15 minutes ago and never recorded (the sender died).
- **Retries.** A failed send stays `failed` and is retried by the next run while that level is still the task's current one; if the task has moved on (done, or a higher level reached), the newer reminder supersedes it.
- **Triggers.** (1) A scheduled run (`/api/v1?op=reminders`, Vercel cron, the `CRON_SECRET` bearer compared in constant time) does every council: one digest email per person per run, holding every level they are due. (2) After every write command commits, the server sends any **urgent** reminder that is due for that council (an out-of-hours approval, a hold about to lapse, the last week before the six-week limit, a rejected exception with the family in place), each person's in one email. A failed or slow send never fails or rolls back the officer's action (it runs after the commit, inside a time budget, every error swallowed and logged as a code); whatever it did not send, the next scheduled run picks up.
- **Working hours.** Urgent reminders go at any time. Non-urgent ones (due soon, overdue, escalations) are held outside working hours (09:00 to 17:00 UK, Monday to Friday, the engine's `inWorkingHours`) and go in the first run inside them, so a manager is not emailed at 23:00 about a certificate. The escalation itself already follows the engine's ladder (days overdue).
- **Roles.** The scheduled job has no member token. It runs as `placement_reminder`: no table privileges at all, only `execute` on four security-definer functions (list councils; load one council's chain, inventory, policy versions and active members' names, roles and emails; claim a log row; record an outcome). The after-commit path runs as the caller (`placement_app`, row-level security, the caller's own council only), with insert and update of the outcome columns on `reminder_log`.
- **What an email contains.** The kind of task ("Hold ending", "Notice to another council"), its due time in UK time, the pseudonymous case reference, why it came to this person ("Your task", "Your role's queue", "Escalated to you as team manager") and a link to the Tasks screen. Never the task's own title or detail (they can name the property, which is where the family lives, or quote the household), no names, addresses, health, safeguarding or household details, and the subject line names only counts ("2 tasks need you, 1 overdue"). The council's name is in the footer.
- **Sending.** `server/email.ts`: one function for Resend's HTTP API (`POST https://api.resend.com/emails`, bearer key, `from`, `to`, `subject`, `text`, `html`, an `Idempotency-Key` per log row), and a stand-in for tests and local runs. Each failure is explicit: `not_configured` (no key or sending address: recorded as not sent), `rejected_key` (401/403), `rate_limited` (429), `address_refused` (422: an invalid or suppressed address; not retried), `provider_error` (5xx), `timeout`, `network`, `bad_response`. Bounces after acceptance are reported by Resend later (webhooks): not built.

### Decisions and deviations (phase B)

- **The API does not run as `authenticated`.** The spec says the API runs each request "under the caller's identity" so row-level security applies. It does (the caller's verified claims drive every policy), but as a dedicated role, `placement_app`, rather than Supabase's `authenticated`. Giving `authenticated` the write privileges the API needs would let any signed-in user write to the tables directly with their own token through Supabase's data API, bypassing the commands' rules. With a separate role in an unexposed schema, a user's own token reaches nothing.
- **Reads also go through the API**, as the spec says; the browser holds a copy of its council's state (as the demo does) and works out tasks and placements itself with the same functions.
- **Two-step verification is also enforced by the database**, not only the API (`current_council()` requires `aal2`).
- **The chain head moves in the insert trigger** (owner's rights), so no application role can move it, and the trigger checks every hash. The spec asked for a chain lock taken first; that is `lock_council()`, on the same row.
- **Staff changes are sealed as `placement-event/1` records** (`staff_changed`) with name, role and team, never the email address. The first administrator is created by `scripts/create-council.mjs` and is not sealed (there is no actor yet).
- **The daily anchor is in the same database**, in its own insert-only table, and in every backup file. A copy outside the database is a go-live item: someone with the owner's password could change both.
- **The Vercel function runs a committed bundle** (`api/_lib/hosted.bundle.js`), because Node's ES modules need file extensions and the engine is written for a bundler, and because Vercel builds functions from the repository rather than from the build output. CI rebuilds it and fails if the committed copy is stale.
- **No "forgot password" form of our own**: the sign-in page asks Supabase Auth to email a reset link, and the same "choose a password" screen handles invitation and reset links.
- **`import-household` stays a route** but the hosted browser reads files locally, as the demo does; the server re-stamps the importer at search time.

### What has not run against real Supabase or Vercel

Everything above ran against PostgreSQL 16 locally (and in CI's Postgres service), with a test-only stand-in for what a Supabase project provides (`tests/db/supabase-compat.sql`: the `anon`, `authenticated` and `service_role` roles, `auth.uid()`, `auth.jwt()`) and a stand-in for Supabase Auth's HTTP endpoints (`scripts/lib/auth-standin.mjs`, written from `@supabase/auth-js`'s own requests). Not yet run for real: the migrations on a Supabase project (in particular `create role` and `grant placement_app to placement_api` as Supabase's non-superuser `postgres`); connecting as `placement_api` through Supavisor in transaction mode (`SET LOCAL ROLE` and `set_config(…, true)` per transaction, unnamed prepared statements); the JWKS endpoint and the claims of a real Supabase access token (issuer, audience, `aal`, key algorithm); the invitation endpoint and its email link; the TOTP enrolment's real QR code and the challenge; password-reset emails; the Vercel function, its bundle and the cron. Each fails loudly if wrong (a refused migration, a 503, a 401, an invitation refused with the status). [HOSTED-SETUP.md](HOSTED-SETUP.md) says how to confirm each one at switch-on.

## Moving to a pilot

| MVP                                           | Pilot                                                                                                                                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| localStorage per browser                      | Built (V3 phase B, hosted mode): one Postgres (Supabase, London), row-level security per council, two-step verification, the decide-time check under a per-council lock                          |
| In-app reminders                              | Scheduled job on the server works out tasks at its own `now` and emails owners and escalation targets                                                                                            |
| Demo sign-in (no password)                    | Built (V3 phase B): Supabase Auth with TOTP, the permission matrix enforced again on the server; council single sign-on later                                                                    |
| Chain in JSON                                 | Built (V3 phase B): insert-only `chain_records` with the exact hashed text, triggers refusing change, head moved by the insert trigger, a daily anchor (a copy outside the database still to do) |
| Estimate, or TravelTime once the keys are set | TravelTime with written storage rights (verified with a live key), or self-hosted r5 on BODS + rail GTFS, behind the same `TravelProvider`; the functions behind real sign-in                    |
| Synthetic places and postcode lookup          | GIAS schools, NHS ODS GP and hospital codes as pick lists; postcodes.io or OS Open UPRN                                                                                                          |
| CSV inventory                                 | Import from the council's Adam / DPS export and leased-stock list (council-sponsored API access)                                                                                                 |
| Typed or file-imported household              | A server-side connector to the case system (Jigsaw, Locata, NEC) producing the same `placement-household/1` format                                                                               |
| Illustrative LHA table, official import built | The DWP January 2011 table loaded by the head of service, with the subsidy formula confirmed by the council's benefits team                                                                      |
| Exports per browser                           | Exports recorded centrally; case notes pushed to the case system by a connector                                                                                                                  |

The engine API doesn't change: `runSearch(input) → SearchResult`.
