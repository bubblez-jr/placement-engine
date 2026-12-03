# Before a pilot with real household data

The MVP is safe to demo because nothing in it is real. This list is what has to be true before a council puts one real household through it, even in shadow mode.

## Legal review (solicitor, about 2 hours)

- [ ] Wording and paragraph references for every gate and factor (`src/engine/gates.ts`, `src/data/ruleset.ts`): 2012 Suitability Order art.2–3, 2003 B&B Order, 1996 affordability Order, Code of Guidance ch.17, s208, s210, s213AA, s202.
- [ ] Decision support vs automated decision under UK GDPR Art.22A–D (in force 5 Feb 2026): confirm the review log and the override flow count as meaningful human involvement.
- [ ] s213AA consent: confirm what counts as consent, who in the household may give it, and the 7-day follow-up task the product sets when it was not asked.
- [ ] Six-week limit for families in B&B and shared accommodation: confirm how days are counted (the product counts nights from the move-in date, else the planned start; over the limit from day 43), and the ladder (manager on day 28, urgent on day 35, head of service on day 42).
- [ ] Refusals: confirm the product's wording. It records the household's reason and sends it to a manager; it deliberately draws no conclusion about suitability or the duty.
- [ ] Exceptions needing approval and the "placed out of hours, approval to follow" route: confirm the list and that approval may follow by 10:00 the next working day.
- [ ] Access needs: confirm the six questions, and the rule that only a "yes" adds a check, against the Equality Act duty and Code ch.17.
- [ ] Whether the cost tie-break and the location tiers fit the council's published placement policy (_Nzolameso_, _Abdikadir_).
- [ ] Procurement route for the pilot (under £30k inc VAT, no notice needed; direct award under £207,720 inc VAT).

## Data protection

- [ ] DPIA support pack. Special category data (health, disability) and safeguarding data are in scope.
- [ ] Article 28 data processing agreement; Book-flo acts as processor.
- [ ] Data minimisation: pseudonymous case references only; names stay in the case system.
- [ ] Retention period for decision snapshots, agreed with the council.
- [ ] Sub-processors listed: hosting; TravelTime (receives coordinates and arrival times only, from the server); postcodes.io (receives the postcode an officer looks up, from the browser). Confirm the council is content for officers to look up the postcodes of schools, workplaces and services there; the form tells them not to enter the household's own address.
- [ ] Exports: decide where exported case notes, records and CSVs may be saved. Each export is recorded with a fingerprint, but what happens to the file afterwards is outside the product.

## Equality

- [ ] Equality impact assessment template for the council's weights.
- [ ] Sign-off log for each rule-set version (built: version history with an equality note).
- [ ] Outcome monitoring by protected characteristic, where lawfully held.
- [ ] Transparency record (ATRS style), pre-filled.

## Security (minimum for real data)

- [ ] Cyber Essentials certificate (Book-flo's is in progress).
- [ ] UK hosting: Supabase London; Vercel functions pinned to London (built: `regions: ["lhr1"]` in `vercel.json`; confirm in the Vercel dashboard after the first deployment with functions).
- [ ] Journey times behind sign-in. Built (V3 phase C): in hosted mode searches call TravelTime from the server, behind sign-in, with a daily cap per council (`TRAVELTIME_DAILY_CAP_PER_COUNCIL`, default 500 requests) recorded in `travel_usage`, and the public function is closed on a hosted deployment. The demo's public function now has a small per-instance rate limit (20 a minute from one address, 600 an hour), which slows abuse but cannot stop parallel instances: watch the TravelTime account's own usage alerts. Needs: the TravelTime keys and a check with a live key.
- [ ] Real sign-in. Built in hosted mode (V3 phase B): Supabase Auth, email and password plus an authenticator code, verified by the API itself; council and role from our membership table; administrators invite and switch off staff, each change sealed. Needs: a Supabase project and the switch-on steps in [HOSTED-SETUP.md](HOSTED-SETUP.md), each confirmed (none has run against real Supabase yet). Council single sign-on is a later step. The demo sign-in still has no password and proves nothing about identity.
- [x] Role-based access enforced on the server as well as in the browser store, with tested row-level isolation: built and tested against a real Postgres (`npm run test:db`: every route as every role, the two-council separation matrix over every table and route, row-level security as the second barrier). Still needs the independent penetration test below.
- [ ] Staff directory from the council (the demo's eight staff are synthetic).
- [x] Security assurance by us (V3 phase D): a threat model with the test behind each defence ([SECURITY.md](SECURITY.md)); every route and both scheduled jobs attacked eight ways in; the database's functions checked as each role; request limits shared through Postgres; a content security policy and security headers that both walkthroughs run under; CSV formula injection, odd encodings and over-size bodies handled; log lines checked to carry codes and counts only; `npm audit`: 0 in production code.
- [ ] Independent web app / API penetration test, with fixes (about £4–10k). What only a tester can confirm is listed in [SECURITY.md](SECURITY.md#not-covered-or-not-yet).
- [ ] Supabase JWT expiry at 15 minutes or less, and the session inactivity timeout where the plan has it (the server checks a token's expiry, not the browser's inactivity: [SECURITY.md](SECURITY.md#not-covered-or-not-yet)).
- [ ] Incident response plan; cyber and professional indemnity insurance.

## Product

- [ ] Real travel times: a TravelTime account, the two keys in Vercel, and a check with a live key of everything marked unverified in `api/_lib/traveltime.ts` (request and response shapes, limits, error codes, how the planning date is treated). Until then the site uses the labelled estimate (built: the provider, the fallback and the record of which was used).
- [ ] Written permission from TravelTime to store their journey times in sealed decision records (every decision snapshot keeps them).
- [ ] The council's term dates for the journey planning day (today: summer, Christmas and Easter only; half-terms not modelled).
- [ ] Official DWP January 2011 LHA table loaded by the head of service from a cited file (built: the import with its checks, preview and comparison; needed: the file). Current subsidy caps confirmed in the policy.
- [ ] The subsidy formula confirmed with the council's benefits or subsidy team: 90% of the January 2011 rate, the caps, the one-bedroom rate for shared facilities, and any rule specific to bed and breakfast.
- [ ] Real schools (GIAS) and GPs (ODS) as destination lists (built: a place by postcode, through postcodes.io).
- [ ] Council systems: a council sponsoring API access with its case management supplier (Jigsaw, Locata, NEC) and Adam, for server-side connectors using the import and export formats in [INTEGRATION.md](INTEGRATION.md) (built: file import with validation and a report of what was not used; exports recorded with a fingerprint). Confirm the H-CLIC field mapping against the specification the council submits.
- [ ] Inventory import from the council's booking platform export; "confirmed at" kept honest. Built (V3 phase C): in hosted mode the property and supplier lists are the council's shared data, imported by an authorised person with a preview applied exactly as shown, each import sealed with the file's fingerprint and a summary; the first data set loads with `npm run council:load` ([COUNCIL-DATA.md](COUNCIL-DATA.md)). Needs: the council's files.
- [ ] Server-side storage and the insert-only snapshot table: built and tested (hosted mode, [ARCHITECTURE.md](ARCHITECTURE.md#the-chain-in-the-database)); needs the Supabase project. A copy of the daily anchor outside the database is built (V3 phase D): emailed each morning to the council's own mailbox and to Book-flo's, and checked against a backup with `npm run anchor:check`; needs the addresses set at switch-on. Backups: [BACKUPS.md](BACKUPS.md), including what the live service must have switched on (point-in-time recovery, retention, who may restore) and a first restore of the live project.
- [ ] Accessibility: automated checks (axe) on every screen in both walkthroughs at zero serious issues, a keyboard-only run of the main journey, computed contrast for every colour pair, reflow at 320 px and 200% zoom, and a draft statement are built (V3 phase D, [ACCESSIBILITY.md](ACCESSIBILITY.md)). Needs: a screen-reader pass by a person, then the statement published with the council.
- [ ] Out-of-hours flow on a phone (built and checked at 390px in the walkthrough; needs a real out-of-hours officer to try it).
- [ ] Shared data between officers. Built in hosted mode: one database, commands run one at a time per council, and two officers racing for the last room proven against a real Postgres (exactly one wins, every time; [ARCHITECTURE.md](ARCHITECTURE.md#locking-no-simultaneous-double-booking)). Needs the Supabase project switched on. In the demo, data is still per browser. The phase D blocker (the API sent the browser the council's whole state, about 370 KB more per decision, past Vercel's 4.5 MB response cap after about a dozen decisions) is fixed: each answer now carries only what the browser lacks, a page of at most about 1.5 MB at a time, checked to link to what it holds. Remaining ceilings: 400 properties per council, and every command still loads the whole chain on the server (fine at hundreds of decisions; a projection table is the next step past the low thousands; ARCHITECTURE.md "Where it still stops scaling").
- [ ] Emailed reminders. Built and tested with a stand-in sender (V3 phase C): a scheduled job and urgent sends after each command, each reminder once, retries, no household details in an email. Needs: a Resend key, a verified sending domain, the cron schedule a pilot needs (hourly: Vercel Pro) and the confirmation steps in [HOSTED-SETUP.md](HOSTED-SETUP.md#6-email-reminders). Bounces after Resend accepted a message are not yet fed back (webhooks not built).
- [ ] Bank holidays in the working-day rule (today Monday to Friday only), from the council's calendar or GOV.UK's bank holiday feed.
- [ ] Editing the placement, approval and task parameters on the policy screen, with validation (today they are part of the signed policy version but set in the policy file).
- [ ] Provider confirmation from the booking platform (Adam) instead of a typed contact name and reference.
- [ ] A rule for equipment or a carer that changes the bedroom need (today a warning only).
