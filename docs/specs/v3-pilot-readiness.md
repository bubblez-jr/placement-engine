# V3 build spec: from demo to pilot-ready (Spenser's second review, 2 Dec 2026)

Spenser confirmed the main booking journey works and listed what remains. This spec turns his list into buildable work. It is the source of truth for the V3 build; if code and spec disagree, fix one of them in the same commit.

Read first: `CLAUDE.md`, `README.md`, `docs/HOW-IT-DECIDES.md`, `docs/ARCHITECTURE.md`, `docs/PILOT-READINESS.md`, and `docs/specs/v2-officer-feedback.md` (its ground rules still apply).

## Spenser's list and where each item lands

| #   | His point                                                                                        | Phase | Can code finish it?                                                               |
| --- | ------------------------------------------------------------------------------------------------ | ----- | --------------------------------------------------------------------------------- |
| 1   | Changing the planned end date failed                                                             | A     | Yes                                                                               |
| 2   | Check the overdue task counter                                                                   | A     | Yes                                                                               |
| 3   | Hotel room quantities, property imports, cancellations, refusals and transfers need full testing | A     | Yes (quantities and transfers are also new features)                              |
| 4   | Proper secure staff logins and a shared database                                                 | B     | Built and tested locally; going live needs a Supabase project and keys from Jorge |
| 5   | Confirm two officers cannot book the same property simultaneously                                | B     | Yes, proven against a real Postgres                                               |
| 6   | Separation of each council's data                                                                | B     | Yes, proven by tests; a penetration test is still a pilot step                    |
| 7   | Email reminders for outstanding tasks                                                            | C     | Built and tested with a stand-in sender; sending needs an email key and domain    |
| 8   | Real journey times                                                                               | C     | Moved behind sign-in in hosted mode; switching on still needs a TravelTime key    |
| 9   | Council-approved accommodation and figures database                                              | C     | Shared storage and imports yes; the data itself comes from the council            |
| 10  | Security, accessibility, backups tested and confirmed                                            | D     | Automated checks and drills yes; independent testing remains                      |
| 11  | Legal notices and emergency placement approvals need specialist validation                       | D     | No: we prepare the pack a solicitor reviews                                       |

## Ground rules

- Everything in `CLAUDE.md` and the V2 ground rules holds: pure deterministic engine, rules enforced in the engine and the store (now also the server), append-only backward-compatible chain, no invented facts, honest limits, the design system, accessibility, tests for every rule.
- **The demo must keep working exactly as it does.** placement.book-flo.com runs in demo mode (browser storage, demo sign-in). Nothing in this build may change demo-mode behaviour except the fixes and features in Phase A. Hosted mode is switched on only by configuration; with no configuration the app is the demo.
- **Never claim a confirmation we did not perform.** "Tested" means an automated test or a recorded drill in this repo. Things only a person or a third party can confirm (a solicitor, a penetration tester, a screen-reader user, the live hosting settings) are listed as open in `docs/GO-LIVE-CHECKLIST.md`, with who must do them.
- Work on branch `v3-pilot-readiness`. Never commit to or push `main`.
- Done for a phase = `npm run check`, `npm run build`, `npm run build:demo`, `npm run walkthrough` (overflow 0, no console errors, all checks) and any new suites all pass; screenshots looked at; docs updated; small commits that each typecheck and pass tests; pushed.

## Phase A: fixes and the booking edge cases (points 1, 2, 3)

### A.1 Changing the planned end date failed

Reproduce before fixing. Drive "Change the planned end" through the real UI for a placement in every live state (held, provider confirmed, offered, accepted, moved in; with and without a pending approval; self-contained and B&B; seeded history and a fresh placement; shortening and extending; on the hosted build and the single-file demo build). Find every way it fails or looks like it failed (an error that is wrong, an error that is right but unclear, a save that works but shows no confirmation, a control that does nothing). Fix the cause, add a regression test at the engine or store level and a walkthrough check, and write up what the failure was in the commit message. If more than one cause is found, fix them all. If it cannot be reproduced, say so plainly and add the walkthrough coverage anyway.

Whatever the cause, a refused change must say in plain words why and what the officer can do instead, next to the field.

### A.2 The overdue task counter

On the Tasks screen an escalated task is, by definition, overdue, yet the summary showed "Overdue 0, Escalated 3" for three tasks that were days overdue. Audit every task count in the product (the Tasks summary tiles, the rail badge, the Overview tile and "my tasks", the Approvals badge, per-placement and per-property counts) against one definition, in one tested pure function: open, due soon, overdue (past due, including escalated), and escalated (a subset of overdue). Make the labels say what they count. Add tests with fixed `now` values at each boundary.

### A.3 Hotel and B&B room quantities

A provider often offers several identical rooms. Model that instead of one row per room.

- A property has `units` (whole number, default 1): identical rooms or flats of that description.
- Occupancy counts units: a property is ruled out only when every unit is held or occupied for some part of the requested stay. Messages say how many are taken and when one frees up, with nothing about other households.
- The decide-time re-check uses the same count. Holds, expiries, refusals, cancellations, move-outs and changed end dates all free or take a unit correctly.
- Provider confirmation can record the room or unit reference the provider gives.
- The properties screen shows "3 of 5 free today" and who holds each unit by case reference. CSV import and export gain a `units` column (absent means 1; reject 0, negatives, fractions and absurd values).
- Reducing `units` below the number currently held or occupied is refused with a clear reason.
- Old data has no `units`: it reads as 1. Sealed records are never edited.

### A.4 Transfers

Moving a household from one placement to another (out of B&B into self-contained, or away from a problem) is the normal end of an emergency placement.

- From a live placement, "Find a move" starts a new search for the same case, pre-filled from the sealed household details for the officer to review and update, and linked to the placement it replaces.
- The new decision records the link. The old placement stays live (and keeps its room) until the household has actually moved.
- When the household moves in to the new placement, one recorded step closes the old one as moved out with reason "transferred", and both records point at each other. If the new placement is refused, cancelled or lapses, the old one is untouched.
- A transfer out of shared accommodation completes the move-on plan and stops the six-week ladder at the real move date; the day count uses the real dates.
- The same case reference having two live placements is allowed only as a linked transfer; anything else keeps the existing duplicate warning.
- The audit pack tells the transfer as one story across both records.

### A.5 Full testing of imports, cancellations and refusals

Write `docs/TEST-MATRIX.md`: every scenario for room quantities, property imports, cancellations, refusals and transfers, each with the automated test that covers it. Build the tests, and fix what they find. At least:

- **Property imports:** good file; wrong or missing columns; bad values per row with row numbers; duplicate ids in the file; add versus replace; an import that would remove or shrink a property with a live hold or stay (refuse, and say which); changing availability dates under a live stay; certificates in the past; very large files; a non-CSV file; who may import.
- **Cancellations:** from every state before move-in; reason required; who may cancel; the unit is freed at once; pending approvals and open tasks for it close with a clear note; a cancelled placement cannot be acted on; cancelling one side of a transfer.
- **Refusals:** the household's reason recorded; the manager-review task created and completable; the unit freed; what the officer can do next (a new search for the same case, linked to the refusal); no legal conclusion drawn by the product; refusal of a transfer offer.
- **Transfers and quantities:** as A.3 and A.4, including two transfers competing for the last room.

### Phase A: what was built (branch `v3-pilot-readiness`)

- **A.1.** Reproduced through the real UI on both builds, as an officer and a manager, on the seeded placements and on a fresh one in every live state, shortening and extending. No change threw an error, but on a held placement (every fresh decision, and the seeded override) the page never showed the planned end, so after saving the only date on the page was the original one ("first planned for …"): the change looked as if it had failed. No change ever said it was saved, and in later states the previous step's "Saved as record #N" stayed on screen. A household still living there could have its planned end put in the past, which silently made its stay open-ended. Refusals did not say what to do instead. All fixed (`validateExtension` in `engine/placement.ts`, `ExtendStay` and `PlannedStay` in `ui/placement.tsx`); regression tests in `tests/placement.test.ts` and `tests/lifecycle.test.ts`; walkthrough checks in every live state.
- **A.2.** `taskCounts()` in `engine/tasks.ts` is the one definition; every count uses it, and the labels say what they count.
- **A.3.** `units` on a property; `capacityFor()` counts the most held or occupied on any one night (`engine/occupancy.ts`), used by the search gate, the decide-time re-check and a changed planned end. Property imports are checked by `cmdImportProperties` (`data/csv.ts`, `engine/inventory.ts`). The seeded Atlas Lodge has three family rooms, one taken.
- **A.4.** `engine/transfer.ts`; `cmdSearch` and `cmdDecide` take and seal the link; `cmdTransition` closes the old placement with the move-in. "Find a move" and "Search again for this case" on the placement page (`MovePanel`).
- **A.5.** `docs/TEST-MATRIX.md`, `tests/matrix.test.ts`, `tests/transfer.test.ts`.

### Phase A decisions and deviations

- **"Find a move" is offered once the household has moved in**, not from every live state. Before move-in, placing the household elsewhere is a cancellation followed by **Search again for this case** (linked to the cancelled placement); a "move" from a placement nobody lives in would leave two holds for one household and nothing for the move-in to close.
- **The old placement's move-out on a transfer** records the destination "other temporary accommodation", the reason "Transferred to <property> (decision #N)", and a structured `transferredTo` link (record number and hash). The spec's reason "transferred" is carried by that link; the words say where.
- **Only one move from a placement can be live** at a time; a second is refused at decision time with what to do ("Carry that on, or cancel it first"). A move decided after the household has left the old placement is refused.
- **A move-in at the new placement cannot be dated before the household moved in at the old one**, because the old placement is closed on that date.
- **A new search can follow a refused offer, a cancelled placement or a lapsed hold**, not only a refusal; the decision seals `follows` the same way. After a refused move it carries both links. A "no suitable option" decision on a move search also seals the link, as evidence the move was looked for.
- **Changing the planned end:** a new rule refuses a planned end in the past for a live stay (for a household in residence the message says to record the move-out). Only the nights being added are checked for clashes; shortening needs no check. Going past the six-week limit or past the provider's availability date is a warning shown before saving, not a refusal: the officer may need to record a longer stay that is already happening. The rule-set's "beyond the six-week limit" exception is raised only at decision time, as before; a later extension past the limit does not create a new approval (the day-42 task and the breach still follow from the real dates).
- **Rooms are counted, not tracked.** The provider's room or unit reference is recorded with the confirmation and shown, but two bookings could carry the same reference; nothing checks it, because the rooms are identical and the count is what matters. The properties screen lists each booking with its case reference and room reference, rather than a numbered list of rooms.
- **At most 200 units** per property row: more looks like a typing error.
- **Import refusals give the property, counts and dates**, not the case references of the households affected (the properties screen shows those to staff who need them).
- **Moving availability dates under a live stay is allowed, with a warning**, because the supplier's statement is the supplier's; the placement's "availability ending" task follows. Fewer units or a removal under a live stay is refused. Past stays never count.
- **Imports are still not sealed in the chain.** Phase C makes each import a recorded event; `cmdImportProperties` already returns what was added, updated and removed, and the warnings.
- **Tasks close with their placement.** When a placement is refused, cancelled or its hold lapses, the tasks open just before close with a note saying why, rather than vanishing; this is derived, not stored, and a completion sealed earlier stands. Placements recorded before tasks existed are not given closed tasks.
- **The refusal review is due at the next 17:00 on a working day** (the same day if recorded before 17:00 on a working day), as it already was; the documentation now says so rather than "17:00 the next working day".

## Phase B: hosted mode (points 4, 5, 6)

The product gains a second mode. **Demo mode** is today's app. **Hosted mode** has real sign-in and one shared database, and is what a council pilot uses.

### B.1 Shape

- **Database and sign-in:** Supabase (Postgres and Auth), London region, to match Book-flo's other products.
- **One writer:** the browser never writes to the database. Every change is a command sent to our own functions in `api/` (Vercel, Node runtime, London). The function authenticates the caller, loads the council's state, runs the same engine and command code the demo runs, and writes the result in one database transaction. Rules are therefore enforced on the server by the code that is already tested.
- **Reads** also go through the functions in this version.
- **Mode switch:** build-time configuration (`VITE_BACKEND=hosted` with the Supabase URL and anon key). Absent, the app is the demo. The demo sign-in, demo reset and tamper demo do not exist in hosted mode.
- The client talks to a small backend interface with two implementations (local, remote), so screens do not know which mode they are in.

### B.2 Sign-in

- Supabase Auth, email and password, with two-step verification (TOTP) required: the API refuses any session that has not completed it (configurable off only for local development).
- The API verifies the session token itself (signature, expiry, issuer) and takes the person's council and role from our own membership table, never from anything the client can set.
- An admin screen (hosted mode) to invite staff by email, set a role, and deactivate someone. Each change is recorded in the chain. The first council and first admin are created by a script.
- Sign-out, and automatic sign-out after a period of inactivity.
- Council single sign-on is a later step; say so in the docs.

### B.3 Data and separation of councils

- Tables for councils, staff membership, policy versions, suppliers, properties, searches, the chain and its head, plus what Phase C needs. Migrations live in `supabase/migrations/`.
- Every row belongs to a council. Row-level security is on for every table and denies by default. The API runs each request's queries under the caller's identity, so row-level security applies to our own code as a second barrier: a bug in a function must not be able to read or write another council's rows.
- The chain is insert-only at the database level: updates, deletes and truncation are refused by the database itself, for every role the application uses. Sequence numbers cannot repeat or skip.
- Hashes are computed over the canonical text. Store what was hashed so that verification never depends on how the database re-serialises JSON; prove round-trip verification with a test.
- **Tests against a real Postgres** (one is installed locally): two councils, and for every table and every API route, a user of council A cannot read, list, write or infer council B's data, including by guessing ids. An unauthenticated caller gets nothing. A deactivated user gets nothing.

### B.4 No simultaneous double booking

- Each command runs in one transaction that first takes the council's chain lock, so commands for a council run one at a time and the engine's existing decide-time occupancy re-check becomes a guarantee.
- **Prove it:** a test fires two officers' decisions for the last free unit of the same property and overlapping dates at the same instant, against a real Postgres, many times over. Exactly one succeeds every time; the other gets the plain "taken since your search" message. Do the same for two transfers and for a decision racing an extension.
- The second officer's screen must recover gracefully: the message, and a fresh search.

### B.5 Staying in step

- Officers see each other's changes without reloading: refresh on focus and on a short interval, and after every command. A command built on stale data is re-checked on the server and refused cleanly if the facts have changed.
- Searches run on the server in hosted mode.

### B.6 Backups and recovery

- A script exports each council's chain and state to a file, and a script verifies an export's chain end to end.
- **A recorded restore drill** against the local Postgres: dump, restore into an empty database, verify every chain, compare row counts. Keep the drill as a runnable script and record its output in `docs/BACKUPS.md`.
- The latest chain hash for each council is written daily to a separate anchor record, so tampering with the database itself is detectable.
- What the live service must have switched on (point-in-time recovery, backup retention, who can restore) goes in the go-live checklist: we cannot confirm hosting settings from code.

### Phase B: what was built (branch `v3-pilot-readiness`)

The design as built, the tables, roles, routes and the list of what has not run against real Supabase are in [ARCHITECTURE.md](../ARCHITECTURE.md#hosted-mode-v3-phase-b); the switch-on steps in [HOSTED-SETUP.md](../HOSTED-SETUP.md); backups in [BACKUPS.md](../BACKUPS.md).

- **B.1.** `VITE_BACKEND=hosted` (with the Supabase URL and anon key) builds hosted mode; without it the build is the demo and contains no hosted code (`npm run check:bundles`). The API (`api/v1.ts` over `server/`) runs the demo's `cmd*` functions in one transaction per request under the caller's identity; the browser reads and writes only through it (`src/hosted/store.tsx` gives screens the same `AppApi`).
- **B.2.** Supabase Auth with TOTP (`src/hosted/HostedApp.tsx`); the API verifies tokens itself (`server/auth.ts`) and takes council and role from `placement.members`; the Staff screen invites, changes roles and switches access off, each change sealed; `npm run council:create` makes the first council and administrator; sign-out, and sign-out after inactivity.
- **B.3.** `supabase/migrations/`: every table has row-level security, deny by default; the API runs as `placement_app` with the caller's claims; the chain is insert-only, gapless and hash-checked by the database over the exact stored text. `tests/db/schema.test.ts`, `separation.test.ts`, `chain.test.ts`, `tokens.test.ts`.
- **B.4.** A per-council lock before every write; `tests/db/concurrency.test.ts` races two decisions for the last unit (100 trials), two transfers (30), a decision against an extension (50) and an import against a decision (30): exactly one wins every time; a transfer's two records are written together or not at all. The losing officer sees "taken after this search ran" and **Run the search again** (`npm run walkthrough:hosted`).
- **B.5.** Refresh on focus, every 15 seconds and after every command; commands carry the revision they were built on and a refusal after the data moved on is marked stale and reloads. Searches run on the server.
- **B.6.** `npm run backup:export`, `backup:verify`, the daily anchor (Vercel cron), and `npm run drill:restore`, recorded in BACKUPS.md.

### Phase B decisions and deviations

- **The API's database role is `placement_app`, not Supabase's `authenticated`**, so a user's own token cannot reach the tables through Supabase's data API; the caller's verified claims still drive every row-level policy ("under the caller's identity").
- **Two-step verification is enforced by the database as well as the API.** "Configurable off for local development" needs both a server setting (ignored on Vercel production and preview) and the database owner marking the member exempt.
- **The chain lock is the head row**, taken by `lock_council()`; the head moves only in the insert trigger, which also checks every hash.
- **Staff changes are sealed records without email addresses**; the first administrator, created by the set-up script, is not sealed.
- **The daily anchor is a table in the same database** (and in every backup file); a copy outside the database is open.
- **The tables phase C needs**: `reminder_log` and `travel_usage` exist, empty.
- **Commands load the council's whole chain**: about 200 KB per decision record, so this suits the first weeks of a pilot; the next step (projections) is described in ARCHITECTURE.md.
- **The Vercel function runs a committed bundle** of `server/` (`npm run build:server`, checked in CI).

## Phase C: reminders, journey times, council data (points 7, 8, 9)

### C.1 Email reminders

- A scheduled function works out each council's tasks from the engine and emails the people who own them: when a task becomes due soon, overdue, and at each escalation step (to the manager, then the head of service, as the task's ladder says). One digest per person per run, never the same reminder twice (keep a log), nothing sent for completed or cancelled tasks.
- Urgent items (an out-of-hours approval, a hold about to lapse, the last week before the six-week limit) are emailed when they arise, not at the next digest.
- Emails contain the task, its due time, the case reference and a link. No names, addresses, health or safeguarding details.
- Sending goes through one small sender module (Resend's HTTP API, matching Book-flo's other products) with a stand-in for tests and for running without a key. With no key configured, reminders are logged as "not sent: email is not configured" and the Tasks screen says reminders are not switched on.
- Each person can see on the Tasks screen what reminders they were sent. The Tasks screen wording changes with the mode: in-app only in the demo; emailed in hosted mode when configured.
- Tests: the full ladder at fixed times, no duplicates across runs, recipients for person and queue owners, the urgent path, the no-key path, a failing sender retried next run.

### C.2 Journey times

- In hosted mode searches run on the server, so TravelTime is called from the server behind sign-in and the public journey-time endpoint is no longer needed there. Add a per-council daily cap and record usage.
- In demo mode keep today's behaviour, but protect the open endpoint as far as a serverless function can (strict origin check exists; add a small rate limit) and keep the warning in the docs.
- Everything in the V2 report about TravelTime being unverified until a key exists still stands; keep the switch-on steps current.

### C.3 Council data

- In hosted mode the approved accommodation list, suppliers, policy versions and the subsidy table are shared, council-wide data: imports by an authorised person are visible to every officer at once, and every import is a recorded event with who, when, the file's fingerprint and a summary of what changed.
- A property import can be previewed (what will be added, changed, and refused) before it is applied.
- Provide the scripts and a short guide for loading a council's first data set.

### Phase C: what was built (branch `v3-pilot-readiness`)

The design and the code are in [ARCHITECTURE.md](../ARCHITECTURE.md#email-reminders-v3-phase-c1-design); switching on in [HOSTED-SETUP.md](../HOSTED-SETUP.md) sections 6 to 8; loading data in [COUNCIL-DATA.md](../COUNCIL-DATA.md).

- **C.1.** `engine/reminders.ts`, `server/email.ts`, `server/reminders.ts`, migration `20261203000200_reminders.sql`. A scheduled job (`op=reminders`, Vercel cron, `CRON_SECRET`) as `placement_reminder` (four functions, no table privileges) sends one digest per person per run; urgent reminders go straight after the command that makes them due, as the caller, never failing the command. Each (task, person, level) is claimed in `reminder_log` before sending, so nothing is sent twice; failures are retried; without a key reminders are logged as not sent. The Tasks screen says how reminders reach people in each mode and lists each person's reminders. Tests: `tests/reminders.test.ts`, `tests/db/reminders.test.ts` (the ladder day 0 to 46, overlap, retries, no key, content, separation), the hosted walkthrough.
- **C.2.** `server/travel.ts`: TravelTime from the server behind sign-in, a daily cap per council in `travel_usage` (fails closed), the labelled estimate when capped, unconfigured or failing; the public functions closed on a hosted deployment and rate-limited for the demo. Tests: `tests/db/travel.test.ts`, `tests/travel.test.ts`.
- **C.3.** `engine/referenceImport.ts` and the commands: property and supplier imports previewed, then applied exactly as previewed or refused because the facts changed; every import and policy or subsidy change sealed with who, when, the file's fingerprint and a summary; `npm run council:load` for the first data set; supplier writes (migration `20261203000100_council_data.sql`). Tests: `tests/council-data.test.ts`, `tests/db/council-data.test.ts`, the import race in `tests/db/concurrency.test.ts`, the hosted walkthrough.
- **Faults from the legal review pack**, each with a regression test in `tests/legal-fixes.test.ts` and walkthrough checks: one six-week limit date everywhere (`sixWeekLimit`), provisional before move-in, and the day-42 wording; no live notice or deadline for a placement that did not go ahead; the address withheld from drafts for a household with a safeguarding flag unless a recorded choice; one s213AA draft per recipient and per school; consent wording; the out-of-area note; the shared unit's real type; HOW-IT-DECIDES's legal bases matching the code; the data and sign-in labels following the record and the mode. The pack's quotations are updated.

### Phase C decisions and deviations

See [ARCHITECTURE.md, Decisions and deviations (phase C)](../ARCHITECTURE.md#decisions-and-deviations-phase-c). In short: reminders are once per person per level, not per task; "overdue" supersedes an unsent "due soon"; urgent tasks are emailed as soon as they open; emails carry the kind of task, never its title; non-urgent reminders wait for working hours; the repository's cron is daily (any Vercel plan) and a pilot needs hourly on Vercel Pro; suppliers are never deleted by an import; sealing of imports and policy changes is hosted only (the demo is unchanged); the review window is left as sealed when a placement ends (a new question for the solicitor, 10.1(d)).

## Phase D: assurance and close-out (points 10, 11)

### D.1 Security

- A written threat model for hosted mode (`docs/SECURITY.md`): what we protect, from whom, and how; what is not yet covered.
- Automated authorisation tests over every API route: each role, each action, each council boundary, unauthenticated, expired, tampered token, no two-step verification, deactivated user.
- Input limits and validation on every route; security headers and a content security policy that the app actually runs under; no secrets in the client bundle (test it); dependency audit; rate limiting on sign-in-adjacent and expensive routes.
- Fix what the review finds. List what only an independent penetration test can confirm.

### D.2 Accessibility

- Automated accessibility checks (axe) on every screen and state the walkthrough reaches, in light and dark, fixed to zero serious or critical issues, and kept as a check that fails the walkthrough.
- A keyboard-only run of the main journey as an automated test (sign in, new placement with errors corrected, decide, placement steps, complete a task): every control reachable and operable, focus always visible and never lost.
- Contrast checked for every text and state colour token in both themes.
- `docs/ACCESSIBILITY.md`: what was tested and how, known gaps, and a draft accessibility statement. A screen-reader pass by a person stays on the go-live checklist.

### D.3 Specialist validation pack

- `docs/LEGAL-REVIEW-PACK.md`, written for a housing solicitor who has never seen the product: every rule the product applies and every notice or draft it produces, each with the exact wording, the legal basis we cite, and the specific question we need answered. Cover the suitability checks, the six-week rule and how days are counted, the emergency placement and out-of-hours approval route, refusals, consent, the s208 and s213AA notices, the review window, the automated-decision safeguards, and the record's evidential weight. Include screenshots or verbatim text of each notice. Make it easy to mark each item confirmed, change needed, or remove.
- Nothing in the product is presented as legally validated.

### D.4 Close-out

- `docs/GO-LIVE-CHECKLIST.md`: every item on Spenser's list and in `PILOT-READINESS.md`, marked as done and evidenced (with the test or drill), done but needs a key or account, or needs a named kind of person.
- `docs/HOSTED-SETUP.md`: the exact steps for Jorge to switch hosted mode on (create the Supabase project in London, run the migrations, set each environment variable and where, create the first council and admin, switch on email, switch on TravelTime, schedule the reminder job, confirm each step worked).
- A plain-English reply to Spenser, `docs/specs/v3-reply-to-spenser.md`, in his order: what was wrong with the planned end date and the counter, what is now built and tested, and what still needs a key, an account, a specialist or a council.
- Final pass over README and the other docs.

### Phase D: what was built (branch `v3-pilot-readiness`)

The summary of what is left is [GO-LIVE-CHECKLIST.md](../GO-LIVE-CHECKLIST.md); the reply is [v3-reply-to-spenser.md](v3-reply-to-spenser.md).

- **D.1.** [SECURITY.md](../SECURITY.md). `tests/db/authz.test.ts`: every route refuses eight ways in with a coverage test; deactivated members; unknown operations; the scheduled jobs' secret; the 17 database functions as each role, search paths pinned. Request limits (`server/limits.ts`, `placement.rate_limits`, `rate_take()`; migration `20261204000100_phase_d_security.sql`; `tests/db/limits.test.ts`). The anchor handed back by `anchor_now()` and sent outside the database (job answer, log, email; `server/anchor.ts`, `npm run anchor:check`). Email set-up faults (`sender_refused`, `rejected_key`) held and retried every run, apart from a bad address. A CSP and security headers (`vercel.json`; both walkthroughs serve them and fail on a violation); no-store, nosniff and a deny-all CSP on every API answer. Input: bodies read with a running limit, spreadsheet formula injection guarded on export and undone on import, files not in UTF-8 refused. Logs: only known route names, a static test over every log call. `npm audit`: production 0.
- **D.2.** [ACCESSIBILITY.md](../ACCESSIBILITY.md). axe-core at every full-page screenshot of both walkthroughs, fixed to 0 issues; a keyboard-only journey; `tests/contrast.test.ts`; reflow at 320 px and 200% zoom; screen titles; a skip button; focus management on screen changes, saves and task completion; a visible focus ring on every control; the idle warning; pasting the authenticator code.
- **D.3.** The legal review pack was written in phase C; its 8.3 now covers consent on a placement that did not go ahead.
- **D.4.** The consent button on a refused, cancelled or lapsed placement (UI, command and API refuse; `tests/legal-fixes.test.ts`; walkthrough). The hosted "Reminders sent to you" list fetches the state once for a task it has not heard of (walkthrough check that fails without the fix). GO-LIVE-CHECKLIST, HOSTED-SETUP section 9 and the new settings, BACKUPS (the anchor outside the database), the reply to Spenser, and this pass over the docs.

### Phase D decisions and deviations

- **The response-size blocker was documented, not fixed, in phase D** (fixed afterwards: see "Response sizes" below). Measuring for D.1 showed each decision adds about 370 KB to the state the API returns, so a council would pass Vercel's 4.5 MB response limit at about a dozen decisions. The fix (send only what the browser has not seen; drop decided searches' candidate lists; load decisions on demand; then projections) changes the hosted store's contract and deserves its own phase with tests; doing it overnight without review risked the separation and staleness guarantees. It is the first item on the go-live checklist.
- **Rate limits count in Postgres, not in memory**, so every function instance shares them; a failed-sign-in count stays in memory per instance, because it must cost no database work. Limits fail closed. Buckets are stored as SHA-256 fingerprints, never addresses or user ids.
- **The anchor's outside copy is email** (to the council's own mailbox and Book-flo's), not write-once storage: it needs no new vendor and puts a copy with the council. `anchor:check` reads the emails or the log. A write-once bucket can be added later.
- **The test runner's advisories are not fixed here.** Production dependencies have none; `vitest` 3 (development only) has three, fixed only by a major upgrade, which npm itself failed to install during the attempt. A separate change.
- **axe is evaluated through the browser's debugging protocol** with asset preloading off, so the content security policy is not loosened for testing.
- **Wide tables become focusable regions only while they overflow** (a small effect on the shell), so a wide screen gets no extra Tab stops.
- **Text boxes now draw the same focus ring as every other control**, replacing the faint glow; a visible design change.
- **Server-side inactivity is not enforced by the API**: the browser signs out after the idle time, and the go-live steps set Supabase's JWT expiry to 15 minutes or less and its inactivity timeout where the plan has it (SECURITY.md).
- **Two tests changed their timing, not their meaning**: they recorded consent on an old record after its hold had lapsed, which is now refused; they record it while the hold stood.
- **The ops board was not updated** by this phase's session (the vault was not part of this work).

### Response sizes: the phase D blocker, fixed

**Rule:** no API answer grows with the size of a council's history. Every answer carries at most one page of about 1.5 MB of JSON (before compression), plus at most one whole item when that item alone is larger.

**Built:** `src/hosted/sync.ts` (the protocol, shared: the cursor, `mergePage`, `catchUp`), `server/sync.ts` (`pageFor`: one page of what the browser lacks, read straight from the tables; `parseCursor`; the inventory cap), `server/handler.ts` (`state` and every write answer with a page), `src/hosted/store.tsx` (one exchange at a time; refresh and commands follow pages; the copy on screen replaced only when complete; 429 waited out), `src/hosted/HostedApp.tsx` (the loading state), migration `20261205000100_search_order.sql` (a per-council `ord` on searches, set by an insert trigger). The protocol is in ARCHITECTURE.md ("Staying in step", "Paging").

**Tests:** `tests/db/sync.test.ts` (a council with 60 decisions: every answer of a sign-in, a refresh and each kind of command under the budget, and every browser copy merged from deltas equal to the server's own state and verifying; a record larger than the page; a hash mismatch; gaps, out-of-order and unlinked pages refused; another officer's write between two pages; forged and absurd cursors; another council's cursor; the request limit; the inventory cap; a large export answered alone), `tests/hosted-sync.test.ts` (merge and catch-up, restart, waiting out 429), `tests/db/separation.test.ts` (council B's cursor sent by A's members, on `state` and on a command), `walkthrough:hosted` at a 250 KB page budget (every sign-in and command in it pages; three sign-ins show the loading state, light, dark and phone, and check the paged copy has every record and verifies), and `tests/db/measure.test.ts` (opt-in: `MEASURE_SYNC=1 NODE_OPTIONS=--expose-gc npm run test:db -- tests/db/measure.test.ts`).

**Measured on the local database (PostgreSQL 16), not on Vercel:**

| Decisions | Sign-in load                  | Largest answer | One command (search / decide / confirm availability) | Refresh after 3 commands | Server: `loadCouncil` per command           |
| --------- | ----------------------------- | -------------- | ---------------------------------------------------- | ------------------------ | ------------------------------------------- |
| 60        | 14 pages, 19 MB, 0.5 to 1.2 s | 1.46 MB        | 0.18 to 0.33 s / 0.18 to 0.27 s / 0.16 to 0.27 s     | 17 to 34 ms, 0.4 MB      | 0.3 s, 19 MB of JSON, 68 MB of heap         |
| 300       | 48 pages, 68 MB, 1.6 to 1.9 s | 1.50 MB        | 0.45 to 0.60 s / 0.48 to 0.58 s / 0.54 to 0.72 s     | 17 to 29 ms, 0.4 MB      | 0.5 to 1.0 s, 68 MB of JSON, 237 MB of heap |

(Ranges are two runs; the heap figure was taken after a forced collection.)

**Decisions and deviations:**

- **Searches get a per-council order, not a global sequence and not `created_at`.** A global number sent to the browser would tell one council how many searches the others ran; `created_at` comes from each function instance's clock, which need not agree. The order is set by an insert trigger from the council's own rows; searches are only inserted under the council lock, so it is the commit order. A new migration; none was edited.
- **A cursor that does not match is answered with a fresh start (`reset`) in the same answer**, not an error the browser must act on: one round trip less, and another council's cursor gets exactly the answer no cursor gets (tested equal).
- **The small parts are sent only when their fingerprint changes**, the fingerprint the server sent last time, not a cursor of their own. They are bounded by the inventory, the staff and the policy versions (about 35 KB on the synthetic council; about 0.5 MB at 400 properties and a few dozen policy versions).
- **The browser holds the 40 most recent searches, as the server's own state does**, not every search ever; a page carries searches only once the chain is complete.
- **Decided searches keep their candidate lists.** The Results, Compare and Property screens of a decided search still read `candidates` (with "Decision recorded as #N"), and the decision record's frozen options are in a different shape, so trimming would change what those screens show. Searches are capped at 40 and paged, so they no longer grow with history. Left as is, as the brief allowed when in doubt.
- **New refusal in hosted mode: at most 400 properties per council.** Each search and decision record keeps every option (measured 6.6 KB and 7.8 KB per property) and is sent whole; at about 520 properties one decision record would pass 4 MB and could not be sent at all. The import preview, the import and `council:load` refuse an inventory over 400 before anything is saved, in plain words. The demo is unchanged.
- **A command whose own result is large (over 64 KB: an export's content) is answered with the result alone**; the records the browser lacks follow by `state`. Otherwise a 3 MB decision export plus a 3 MB record could share one answer.
- **Exports are not paged**: their fingerprint is sealed before they are handed over; ceilings are recorded (ARCHITECTURE "Sizes, route by route").
- **Rate limits: `state` stays an ordinary route** (120 a minute per member), not an "expensive" one (20 a minute would make a first sign-in at 300 decisions take over two minutes). Pages count like any request; a 429 is waited out with Retry-After and the loading state says so. At 300 decisions a sign-in takes 48 requests.
- **The page budget can be lowered only off Vercel** (`API_PAGE_BYTES`, 20 KB to 1.5 MB; ignored when `VERCEL_ENV` is production or preview), so tests and the walkthrough page without weakening production.
- **The 60-decision council is built by a seeding helper** (`tests/db/history.ts`): the real `cmdSearch` and `cmdDecide` as the member, in memory, written through `persistChange` under the council lock in batches of ten. Every record is a real decision of realistic size and the chain verifies; through the API each command reloads the whole chain, so 300 decisions would have meant loading it 600 times.
- **The database test harness follows pages as the browser does** by default (`raw: true` for the answer as sent), so every database test now goes through the merge.
- **If a command succeeds but the browser cannot load its answer** (the connection drops mid-way), the officer is told the change was saved and to reload, not that it failed.
- **Not done here:** the projection table (the next fix for the server's per-command load), sending a single record in parts, compression. Vercel's real limit, and whether it applies before or after compression, could not be checked from here.
- **The ops board was not updated** by this session (the vault was not part of this work).

## What needs Jorge, not code

- A Supabase project (London) and its keys, to switch hosted mode on.
- An email sending key and a sending address on the Book-flo domain, for reminders.
- A TravelTime account and keys, and their permission to store journey times.
- The council's approved accommodation list and the official subsidy table.
- A housing solicitor for the validation pack; an independent penetration test; a screen-reader accessibility check; hosting backup settings confirmed.
