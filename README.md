# Placement Engine

**Decision support for council temporary accommodation placements.**

A housing officer enters a homeless household's needs. The engine:

- checks every available property against the legal and policy rules;
- ranks the ones that pass by suitability and net public cost;
- explains its recommendation in plain English.

The officer accepts the recommendation or chooses another option with a reason. Everything they saw and decided is sealed into a tamper-evident record, ready for a review, an Ombudsman complaint or a court.

![Placement options for a family of four: recommendation, map and cost against suitability](docs/images/results.png)

> **Status: V2 on synthetic data.** Every household, property, supplier and member of staff is invented, and so are the example places and the demo history the app opens with. Sign-in is a labelled demo with no password: you choose who to be. There is no server for data: it lives in your browser, so two people on two devices do not see each other's bookings, and reminders are in the app only. Journey times are a labelled estimate until the site's TravelTime keys are set, and the housing benefit subsidy figures are illustrative until the head of service loads the official table; every screen and record says which. A solicitor should check the legal references before any pilot ([pilot readiness](docs/PILOT-READINESS.md)).
>
> **Hosted mode (V3 phases B and C) is built and tested but not switched on.** With build-time configuration the same app runs with real sign-in (password and authenticator code), one shared database, each council's data kept apart by the database itself, and two officers unable to book the same room at the same moment (proven against a real Postgres). Phase C adds email reminders for tasks (a scheduled digest and urgent sends, each reminder once), journey times from TravelTime on the server with a daily cap per council, and the council's accommodation, suppliers, policy and subsidy table as shared data changed by a previewed, sealed import. It needs a Supabase project, a Resend key and a TravelTime key to go live: [hosted set-up](docs/HOSTED-SETUP.md). The live demo is unaffected.

## Why

English councils spent about **£2.9bn** on temporary accommodation in 2025-26. Booking platforms already cover supply, compliance and invoicing; in most of London that platform is Access Adam Housing. What no product does is rank that supply _for this household_, explain the choice and keep the evidence.

The law already asks for that evidence. _Nzolameso v Westminster_ [2015] UKSC 22, _Abdikadir v Ealing_ [2022] EWCA Civ 979 and _R (Imam) v Croydon_ [2023] UKSC 45 expect a council to show four things:

- how it weighed location;
- how it weighed the children's needs;
- that it followed its own placement policy;
- the steps it took to find accommodation.

Since 5 February 2026, the automated-decision rules also require meaningful human review when health or disability data is used. Placement Engine produces that record as a by-product of booking.

## What it does

|                                    |                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Checks every property**          | Availability, size, access, safety certificates, approved supplier, safeguarding zones, affordability, and the rule against shared rooms for families. Each check cites its legal basis.                                                                                                                                                           |
| **Ranks what passes**              | A suitability score from factors the council weights: school, work, treatment and care journeys; location; facilities; condition; whether the property covers the whole stay. Each factor maps to the 2012 Suitability Order.                                                                                                                      |
| **Shows the real cost**            | The nightly charge minus the housing benefit subsidy the council can reclaim, plus any cost to other budgets (education transport) and to the family. Cost sits beside suitability, never inside it. Every subsidy figure says whether it is illustrative or from the official table, which the head of service loads from a checked, cited file.  |
| **Says where journeys come from**  | Timetable-based public transport times from TravelTime once the keys are set, through the site's own server so the key never reaches the browser; otherwise a labelled estimate. Each journey says which, and a failure falls back to the estimate and says why. Real places can be added by postcode.                                             |
| **Works with council systems**     | Imports a household from a case-system file into the form for the officer to check (never searching by itself), reporting anything it does not use. Exports the PDF, a case note, the sealed record and a placements spreadsheet, each export itself recorded. No pretend live connectors.                                                         |
| **Explains itself**                | Plain-English reasons, a map, cost against suitability, side-by-side comparison, and a check that the pick still holds if the policy weights move 20% either way. No AI computes or invents anything.                                                                                                                                              |
| **Checks what is entered**         | Missing or impossible details stop the search with a summary that links to each field. A wheelchair user or a disability opens explicit access questions per person; every "yes" is checked, by name.                                                                                                                                              |
| **Records the officer's decision** | Accept, or override with a reason code and the officer's own words. The signed-in officer is recorded, never a typed name. Consent to notify school and health services is recorded, never assumed. What they reviewed first is logged.                                                                                                            |
| **Seals the evidence**             | Canonical JSON snapshot in a SHA-256 hash chain; editing any past record breaks the chain. Later facts (each booking step, an approval, a consent answer, a task done) are new records. Audit pack as a page and a PDF, telling the whole story in order.                                                                                          |
| **Tracks the booking**             | Hold, provider confirmation (with the room or unit), offer, acceptance or refusal, move-in and move-out, each recorded with who and when. The planned end can be shortened or extended, with a reason. A hold not confirmed in 24 hours lapses. A refusal is recorded in the household's words, goes to a manager, and a new search can follow it. |
| **Stops double bookings**          | A held, booked or occupied property is ruled out of every search for overlapping dates, with the dates and nothing about the other household. Recording a decision checks again at that moment.                                                                                                                                                    |
| **Counts rooms**                   | A property can stand for several identical rooms or flats (a hotel's family rooms). It is ruled out only when every room is taken on some night of the stay, counting the most taken on any one night. "2 of 3 rooms free today"; an import cannot take a room away from a household.                                                              |
| **Moves households on**            | "Find a move" from a placement starts a linked search for the same case. The household keeps its room until it moves; recording the move-in at the new place closes the old one on the same date, and stops the six-week count there. A refused, cancelled or lapsed move leaves the old placement as it was.                                      |
| **Routes exceptions to a manager** | Overrides, out-of-area and shared-accommodation placements wait for a manager who did not make the decision. A family at the door at 2am can go ahead "out of hours, approval to follow", on the record.                                                                                                                                           |
| **Owns the six-week limit**        | A family in B&B or shared rooms needs an emergency reason and a move-on plan with a named owner; weekly reviews and escalation to the team manager and head of service as the limit nears; a day counter on the record.                                                                                                                            |
| **Turns warnings into tasks**      | Notices, consent follow-ups, certificates, holds, approvals, refusals and stays ending become tasks with an owner, a due time and escalation. Completing one needs evidence. Reminders are in the app only in the demo; hosted mode emails them.                                                                                                   |
| **Knows who may do what**          | Officers search, decide and act on placements; managers approve exceptions and reassign tasks; only the head of service (or admin) publishes policy; the auditor reads everything and changes nothing. Enforced in the store, not only by hiding buttons.                                                                                          |
| **Starts the statutory clocks**    | s208 notice to the receiving council, the 6-week limit for families in shared accommodation, s213AA school/GP notification, s202 review window, with draft notices.                                                                                                                                                                                |
| **Keeps policy versioned**         | The council's weights and rules are published as signed, hashed versions with an equality note; every decision records the version it used.                                                                                                                                                                                                        |

<table>
  <tr>
    <td><img src="docs/images/overview.png" alt="Overview with summary figures, example households, approvals waiting and my tasks" /></td>
    <td><img src="docs/images/placement.png" alt="Placement page: a family placed out of hours, approval to follow, with the status stepper and the six-week counter" /></td>
  </tr>
  <tr>
    <td><img src="docs/images/tasks.png" alt="Tasks screen with overdue and escalated tasks and the in-app reminders note" /></td>
    <td><img src="docs/images/approvals.png" alt="Approvals queue for a manager" /></td>
  </tr>
  <tr>
    <td><img src="docs/images/property.png" alt="Property detail with factor-by-factor score and legal basis" /></td>
    <td><img src="docs/images/compare.png" alt="Side-by-side comparison of options" /></td>
  </tr>
  <tr>
    <td><img src="docs/images/audit-pack.png" alt="Sealed audit pack" /></td>
    <td><img src="docs/images/results-dark.png" alt="Results in dark mode" /></td>
  </tr>
  <tr>
    <td><img src="docs/images/access-needs.png" alt="Access needs asked per person, with an error summary linking to each unanswered question" /></td>
    <td><img src="docs/images/consent.png" alt="Decision record with consent recorded later as a new sealed record" /></td>
  </tr>
  <tr>
    <td><img src="docs/images/sign-in.png" alt="Demo sign-in with synthetic staff and a plain warning that it is not security" /></td>
    <td><img src="docs/images/held-ruled-out.png" alt="A second search: the property held for another case is ruled out, with the time the hold ends" /></td>
  </tr>
  <tr>
    <td><img src="docs/images/journeys-fallback.png" alt="Results when TravelTime fails (simulated in the walkthrough): the estimate is used and a warning says why" /></td>
    <td><img src="docs/images/postcode-place.png" alt="A place added by postcode, labelled as located from its postcode, beside the synthetic example places" /></td>
  </tr>
  <tr>
    <td><img src="docs/images/import.png" alt="A household imported from a case-system file: what was read, what was not used, and the questions still to answer; nothing searched" /></td>
    <td><img src="docs/images/subsidy-import.png" alt="The head of service loading a subsidy table (walkthrough test values): checked, previewed and compared with the table in use before publishing" /></td>
  </tr>
  <tr>
    <td><img src="docs/images/exports.png" alt="Audit log with exports recorded, and the placements export" /></td>
    <td><img src="docs/images/planned-end.png" alt="Changing the planned end of a family's B&B stay: a warning that it goes past the six-week limit, shown before saving" /></td>
  </tr>
  <tr>
    <td><img src="docs/images/rooms.png" alt="Properties: a B&B with three identical family rooms, all taken today, and who holds each by case reference" /></td>
    <td><img src="docs/images/transfer.png" alt="A B&B placement closed by a transfer: moved to a self-contained flat, the move-on plan completed and the six-week count stopped" /></td>
  </tr>
</table>

## Try it

```bash
npm install
npm run dev            # http://localhost:5173
```

Sign in as one of the synthetic staff (an officer to search and decide; switch to the manager or the auditor from the rail to see what changes), then start from one of the five example households on the overview:

| Example                                         | What it shows                                                                                                          |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Parent and three children, needed tonight       | The concept brief's example. The cheaper property 51 minutes from school loses on suitability.                         |
| Single adult on dialysis, working               | Priority flags raise the treatment and work weights; the cost tie-break picks between two near-equal options.          |
| Wheelchair user and two children, fleeing abuse | Access answers for the wheelchair user, an assistance dog and a safeguarding exclusion zone. Only two properties pass. |
| Two adults and five children, exam year         | Scarce four-bedroom supply. The cheap Luton unit would add about £33k of special-school taxi to the education budget.  |
| Pregnant, alone, out of hours                   | Nothing self-contained tonight: shared rooms only as a last resort, with the six-week clock and remedy risk.           |

The demo opens with some synthetic history already sealed, so you can see the booking flow at once: a family in B&B on day 31 of 42 with its move-on reviews, in room 3 of Atlas Lodge's three family rooms, a family moved in at Ilford Gardens 9 (run the first example and that property is ruled out with its dates), and an officer's override waiting for a manager. Sign in as the team manager to approve it from **Approvals**, or work through **Tasks**.

To see V3 phase A: open the B&B family's placement (case HN-26-0412) and press **Find a move**, or **Change the planned end**. On **Properties**, Atlas Lodge says "2 of 3 rooms free today"; place two single adults there and it fills up, cancel one and it frees. Refuse an offer and press **Search again for this case**.

Then record a decision (with the parent's consent answer), take it through provider confirmation, the offer, move-in and move-out on its record, open the audit pack, and try **Audit log → Edit record #1 behind the system's back** to see tamper detection. Try the "Pregnant, alone, out of hours" example for a B&B placement with a move-on plan and "placed out of hours, approval to follow". To see the checks, open **New placement** and press **Find placements** on the blank form, or tick **Wheelchair user** on someone.

To see phase 3: on **New placement**, press **Import from the case system** and try the wheelchair-user example file (it fills the form, lists what it did not use, and will not search until the access questions are answered), or **Add a place by postcode**. Open any audit pack and copy the case note, then see the export recorded in its story. Sign in as the head of service and open **Placement policy → Housing benefit subsidy table** to see how the official table is loaded.

Data saved by the earlier version in this browser is carried over: its sealed records still verify and show as recorded under the earlier version.

## Development

| Command                      | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                | Local dev server                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `npm test`                   | Engine, scenario, validation, access, permission, consent, placement, occupancy, task, lifecycle, transfer, test-matrix (room quantities, imports, cancellations, refusals: [TEST-MATRIX.md](docs/TEST-MATRIX.md)), demo history, migration, store, audit, PDF, CSV, travel, subsidy, import and export tests, plus colour contrast, input safety and log fields (Vitest)                                                                                                                                      |
| `npm run check`              | Typecheck + tests + formatting (what CI runs)                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `npm run build`              | Production build (`dist/`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `npm run build:demo`         | One self-contained HTML file (`dist-demo/index.html`) for a shareable click-through                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `npm run test:db`            | The hosted-mode proofs against a real Postgres (a throwaway local cluster, or `TEST_DATABASE_URL`): separation of councils over every table and route, the chain, token checks, every route as every role, the double-booking races, every route attacked eight ways in, request limits, backups and the anchor check, and answer sizes: a council with 60 decisions signs in, refreshes and runs every kind of command with every answer under the 1.5 MB page budget. Fails, never skips, without a database |
| `npm run walkthrough:hosted` | The hosted build end to end on a local stack (Postgres, the API, stand-ins for Supabase Auth and Resend): two officers racing for one room, live updates, staff admin, reminders, an import, a second council, a council's records loading in pages behind the loading state, the idle warning; accessibility checks (axe) on every screenshot and no CSP violations. Run `npm run build:server` first if `server/` changed                                                                                    |
| `npm run anchor:check`       | Checks the daily anchors kept outside the database (saved emails or log lines) against a backup file ([backups](docs/BACKUPS.md#the-anchor-outside-the-database))                                                                                                                                                                                                                                                                                                                                              |
| `npm run drill:restore`      | The restore drill ([backups](docs/BACKUPS.md)); `-- --record` writes its output into the doc                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `npm run hosted:local`       | Try hosted mode on this machine with one synthetic council                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `npm run walkthrough`        | Signs in and clicks through every flow in headless Chromium (light, dark, phone), runs named checks and saves screenshots to `screenshots/`, with accessibility checks (axe, WCAG 2.2 AA) at every screenshot, a keyboard-only journey, reflow at 320 px and 200% zoom, and the site's content security policy applied. Run `build` and `build:demo` first: it serves the hosted build locally, and answers the journey-time functions and postcodes.io with stand-ins                                         |

Stack: React 19, TypeScript, Vite, Tailwind CSS 4, Vitest, `@react-pdf/renderer`. Node 22.

## Documentation

- [How it decides](docs/HOW-IT-DECIDES.md): gates, factors, weights, cost model, recommendation, seal.
- [Architecture](docs/ARCHITECTURE.md): code layout, data flow, the path from MVP to pilot.
- [Pilot readiness](docs/PILOT-READINESS.md): legal, data protection, equality and security checklist before any real household; the [go-live checklist](docs/GO-LIVE-CHECKLIST.md) marks each item done (with its evidence), needing an account, or needing a person.
- [Security](docs/SECURITY.md): the threat model, each defence and the test behind it, and what only a penetration test can confirm. [Accessibility](docs/ACCESSIBILITY.md): what was tested, the gaps, and a draft accessibility statement.
- [Integration](docs/INTEGRATION.md): the household import and export formats, the subsidy table file, the journey-time functions, and the route to live connectors.
- [Hosted set-up](docs/HOSTED-SETUP.md): switching on real sign-in, the shared database, email reminders and journey times. [Council data](docs/COUNCIL-DATA.md): loading a council's accommodation, suppliers, policy and subsidy table. [Backups](docs/BACKUPS.md): export, verification, the restore drill.
- [Test matrix](docs/TEST-MATRIX.md): every scenario for room quantities, property imports, cancellations, refusals and transfers, with the test that covers it.
- [V2 spec](docs/specs/v2-officer-feedback.md) and the [reply to the officer's review](docs/specs/v2-reply-to-spenser.md); the [V3 spec](docs/specs/v3-pilot-readiness.md) and the [reply to the second review](docs/specs/v3-reply-to-spenser.md).

The market research, competitor review and commercial plan behind the product are in the ops vault (`bookflo-ops/plans/placement-engine/`).

## Deploy

Live demo: **placement.book-flo.com** (Vercel project `placement-engine`, deploys on every push to `main`).

Setup, once:

1. Vercel → **Add New → Project** → import `bubblez-jr/placement-engine`. `vercel.json` sets the build (Vite, `npm run build`, `dist`), the two functions in `api/` (Node.js runtime) and their region, London (`lhr1`), so just press **Deploy**.
2. Project → **Settings → Domains** → add `placement.book-flo.com`.

**Real journey times (optional).** Without these the site uses the labelled estimate and says so.

1. Create a TravelTime account and an application; note its Application ID and API key.
2. Vercel → Project → **Settings → Environment Variables** → add `TRAVELTIME_APP_ID` and `TRAVELTIME_API_KEY` for Production (and Preview if wanted). They are read only by the functions; the key never reaches the browser.
3. Redeploy (Deployments → the latest → **Redeploy**), so the functions pick up the variables.
4. Open `https://placement.book-flo.com/api/travel-status?check=1`. Expect `"configured": true`, `"region": "lhr1"` and `"check": { "ok": true, "minutes": … }`. A `"check"` with `"ok": false` gives the reason (`bad_key`, `rejected`, `bad_response`, …): the request format in `api/_lib/traveltime.ts` was written from TravelTime's documentation without a key and may need adjusting ([architecture](docs/ARCHITECTURE.md#journey-times)).
5. Run any example search: the top of the results should say "Public transport times from TravelTime" and the day planned for. Function logs (Vercel → Logs) show only outcome codes and counts.

Storing TravelTime's times in sealed records needs their written permission before real use.

The demo is kept out of search engines (`noindex`). There is no server for data yet, so all data lives in the viewer's browser and each person sees their own demo; **Audit log → Reset demo data** starts fresh.

## Not in the MVP, on purpose

Supplier portal or marketplace, reverse placement requests, cross-council supply, invoicing, case management, and live integrations with Adam, Jigsaw, Locata or NEC (they need a council sponsoring API access: [integration](docs/INTEGRATION.md)). Properties come in by CSV; households by file.

---

Private repository. All rights reserved by its owners.
