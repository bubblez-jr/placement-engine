# Go-live checklist

Everything that must be true before a council puts a real household through the Placement Engine, in one place: each item on Spenser's list (2 December 2026) and each item in [PILOT-READINESS.md](PILOT-READINESS.md), marked one of three ways.

| Mark        | Meaning                                                                                                                                                                          |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Done**    | Built and evidenced in this repository by an automated test, a walkthrough check or a recorded drill (named).                                                                    |
| **Account** | Built and tested here, but switching it on needs a key, an account or a setting only Jorge can provide, followed by the confirmation step in [HOSTED-SETUP.md](HOSTED-SETUP.md). |
| **Person**  | Needs a named kind of person: a solicitor, a penetration tester, a screen-reader user, the council, or Jorge's own decision. Code cannot do it.                                  |

"Tested" never means tested against the real Supabase, Vercel, Resend or TravelTime: none of them was reachable from where this was built.

**One blocker found in phase D.** In hosted mode the API sends the browser the council's whole state, and each placement decision adds about 370 KB to it (the decision record freezes every option the officer saw, and the search behind it is kept too). Vercel caps a function's response at 4.5 MB, so after about a dozen decisions sign-in, refreshes and commands would fail. Nothing else here matters until that is fixed: [ARCHITECTURE.md](ARCHITECTURE.md#hosted-mode-v3-phase-b) ("Where it stops scaling") gives the fix in order. Not confirmed on Vercel; the sizes are measured on the demo's own records.

## Spenser's list

| #   | His point                                                        | Done (evidence)                                                                                                                                                                                                                                      | Account                                                                                                 | Person                                                                                |
| --- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 1   | Changing the planned end date failed                             | Fixed; `tests/placement.test.ts`, `tests/lifecycle.test.ts`; walkthrough `plannedEndChangesInEveryLaterState`                                                                                                                                        |                                                                                                         |                                                                                       |
| 2   | The overdue task counter                                         | One definition (`taskCounts`); `tests/tasks.test.ts`; walkthrough `tasksCountInRail`                                                                                                                                                                 |                                                                                                         |                                                                                       |
| 3   | Room quantities, imports, cancellations, refusals, transfers     | `docs/TEST-MATRIX.md`, `tests/matrix.test.ts`, `tests/transfer.test.ts`, `tests/occupancy.test.ts`                                                                                                                                                   |                                                                                                         | Officers to try them on the council's own properties                                  |
| 4   | Secure staff logins and a shared database                        | Hosted mode; `tests/db/tokens.test.ts`, `authz.test.ts`, `routes.test.ts`; `walkthrough:hosted`                                                                                                                                                      | Supabase project in London, keys, migrations, first council (HOSTED-SETUP 1–5)                          |                                                                                       |
| 5   | Two officers cannot book the same property at once               | `tests/db/concurrency.test.ts` (100, 30, 50 and 30 races; exactly one wins every time); `walkthrough:hosted` race                                                                                                                                    | The same proof on the live project (HOSTED-SETUP 5)                                                     |                                                                                       |
| 6   | Separation of each council's data                                | `tests/db/separation.test.ts`, `schema.test.ts`, `authz.test.ts` (every table, every route, every role)                                                                                                                                              |                                                                                                         | Independent penetration tester                                                        |
| 7   | Email reminders                                                  | `tests/reminders.test.ts`, `tests/db/reminders.test.ts` (ladder, no duplicates, retries, set-up faults); `walkthrough:hosted`                                                                                                                        | Resend key, verified sending domain, hourly cron on Vercel Pro (HOSTED-SETUP 6)                         |                                                                                       |
| 8   | Real journey times                                               | Behind sign-in with a daily cap; `tests/db/travel.test.ts`, `tests/travel.test.ts`                                                                                                                                                                   | TravelTime account and keys; a check with a live key (HOSTED-SETUP 7)                                   | TravelTime's written permission to store journey times                                |
| 9   | Council-approved accommodation and figures                       | Shared, previewed, sealed imports; `tests/council-data.test.ts`, `tests/db/council-data.test.ts`                                                                                                                                                     |                                                                                                         | The council: its accommodation list, suppliers, policy and the official subsidy table |
| 10  | Security, accessibility, backups tested and confirmed            | [SECURITY.md](SECURITY.md), [ACCESSIBILITY.md](ACCESSIBILITY.md), [BACKUPS.md](BACKUPS.md): authorisation over every route, request limits, CSP, axe at zero serious issues, keyboard-only run, contrast, restore drill, anchor outside the database | Supabase backups and point-in-time recovery switched on; JWT expiry; headers confirmed on the live site | Penetration tester; screen-reader user; a first restore of the live project (Jorge)   |
| 11  | Legal notices and emergency approvals need specialist validation | [LEGAL-REVIEW-PACK.md](LEGAL-REVIEW-PACK.md), each faults it found fixed with a test (`tests/legal-fixes.test.ts`)                                                                                                                                   |                                                                                                         | A housing solicitor marks every item in the pack                                      |

## Legal review

| Item                                                                                                  | Status | Who                                          |
| ----------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------- |
| Wording and references for every gate and factor                                                      | Person | Housing solicitor (pack 1, 2 and appendix A) |
| Decision support, not an automated decision (UK GDPR Art.22A–D)                                       | Person | Solicitor / council DPO (pack 11)            |
| s213AA consent: what counts, who may give it, follow-up; no change after a placement did not go ahead | Person | Solicitor (pack 8)                           |
| Six-week limit: counting and the ladder                                                               | Person | Solicitor (pack 4)                           |
| Refusals wording                                                                                      | Person | Solicitor (pack 7)                           |
| Exceptions and the out-of-hours route                                                                 | Person | Solicitor (pack 5 and 6)                     |
| Access needs questions                                                                                | Person | Solicitor (pack 3)                           |
| Cost tie-break and location tiers against the council's policy                                        | Person | Solicitor and the council                    |
| Procurement route                                                                                     | Person | The council's procurement team               |

## Data protection and equality

| Item                                                                       | Status | Who                                                                                                                    |
| -------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------- |
| DPIA support pack                                                          | Person | Jorge, with the council's DPO                                                                                          |
| Article 28 data processing agreement                                       | Person | Jorge and the council                                                                                                  |
| Pseudonymous case references only                                          | Done   | The household model has no name or address fields; imports report what was not used ([INTEGRATION.md](INTEGRATION.md)) |
| Retention period for decision records                                      | Person | The council                                                                                                            |
| Sub-processors listed (Supabase, Vercel, Resend, TravelTime, postcodes.io) | Person | Jorge, in the DPA                                                                                                      |
| Where exported files may be kept                                           | Person | The council                                                                                                            |
| Equality impact assessment template; outcome monitoring                    | Person | The council                                                                                                            |
| Sign-off log per rule-set version                                          | Done   | Built; `tests/store.test.ts` (publishing)                                                                              |
| Transparency record (ATRS style)                                           | Person | Jorge, pre-filled for the council                                                                                      |

## Security

| Item                                                                                 | Status         | Evidence or who                                                                                                   |
| ------------------------------------------------------------------------------------ | -------------- | ----------------------------------------------------------------------------------------------------------------- |
| Threat model with the test behind each defence                                       | Done           | [SECURITY.md](SECURITY.md)                                                                                        |
| Authorisation over every route and both scheduled jobs                               | Done           | `tests/db/authz.test.ts`, `routes.test.ts`, `separation.test.ts`, `tokens.test.ts`                                |
| Database functions checked as each role; search paths pinned                         | Done           | `tests/db/authz.test.ts`                                                                                          |
| Request limits                                                                       | Done           | `tests/db/limits.test.ts`                                                                                         |
| Content security policy and headers                                                  | Done / Account | Both walkthroughs run under them with 0 violations; confirm on the live site (HOSTED-SETUP 9)                     |
| Input handling (formula injection, encodings, body size), no error leaks, log fields | Done           | `tests/input-safety.test.ts`, `tests/logging.test.ts`, `tests/db/limits.test.ts`, `routes.test.ts`                |
| No server secret in the browser bundle                                               | Done           | `npm run check:bundles`; `walkthrough:hosted` `hostedBundleHasNoServerSecrets`                                    |
| `npm audit`: production 0                                                            | Done           | SECURITY.md; the test runner's advisories need a separate upgrade (vitest 4.1.12 or later), with the suite re-run |
| UK hosting: Supabase London, Vercel functions in London                              | Account        | HOSTED-SETUP 1; check the function region in the Vercel dashboard                                                 |
| JWT expiry 15 minutes or less; session inactivity timeout                            | Account        | HOSTED-SETUP 1                                                                                                    |
| Two-step verification on every Supabase and Vercel account with owner access         | Person         | Jorge                                                                                                             |
| Cyber Essentials                                                                     | Person         | Jorge (in progress)                                                                                               |
| Independent penetration test, with fixes                                             | Person         | A CREST or CHECK tester (scope: SECURITY.md "Not covered")                                                        |
| Incident response plan; cyber and professional indemnity insurance                   | Person         | Jorge                                                                                                             |
| Staff directory from the council                                                     | Person         | The council's administrator, by invitation                                                                        |

## Accessibility

| Item                                                             | Status | Evidence or who                                                     |
| ---------------------------------------------------------------- | ------ | ------------------------------------------------------------------- |
| axe on every screen and state, light and dark, desktop and phone | Done   | Both walkthroughs (0 issues; serious or critical fail the run)      |
| Keyboard-only run of the main journey                            | Done   | `walkthrough` keyboard section                                      |
| Contrast of every colour pair, both themes                       | Done   | `tests/contrast.test.ts`                                            |
| Reflow at 320 px and 200% zoom                                   | Done   | `walkthrough` reflow section                                        |
| Idle warning; pasting codes and passwords                        | Done   | `walkthrough:hosted`                                                |
| Screen-reader pass (NVDA, JAWS, VoiceOver)                       | Person | A specialist, or officers who use assistive technology              |
| Firefox and Safari                                               | Person | Anyone, with the screen-reader pass                                 |
| Accessibility statement published                                | Person | The council, from the draft in [ACCESSIBILITY.md](ACCESSIBILITY.md) |

## Backups and records

| Item                                                                         | Status         | Evidence or who                                                                    |
| ---------------------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------------- |
| Insert-only chain, gapless, hash-checked by the database                     | Done           | `tests/db/chain.test.ts`                                                           |
| Backup export and verification                                               | Done           | `tests/db/backup.test.ts`                                                          |
| Restore drill                                                                | Done           | `npm run drill:restore`, recorded in BACKUPS.md                                    |
| Daily anchor, and its copy outside the database                              | Done / Account | `tests/db/backup.test.ts`; set `ANCHOR_EMAIL_TO` and each council's `anchor_email` |
| Supabase daily backups and point-in-time recovery, retention agreed          | Account        | Jorge, in the Supabase dashboard; retention with the council                       |
| Who may restore                                                              | Person         | Jorge names them                                                                   |
| A first restore of the live project, with `backup:verify` and `anchor:check` | Person         | Jorge, before real data                                                            |
| Import from a backup file into an empty project                              | Not built      | Restores use Supabase's backups or `pg_dump`                                       |

## Product

| Item                                                                                             | Status        | Evidence or who                                                                                          |
| ------------------------------------------------------------------------------------------------ | ------------- | -------------------------------------------------------------------------------------------------------- |
| Hosted mode switched on                                                                          | Account       | HOSTED-SETUP 1–5                                                                                         |
| Email reminders                                                                                  | Account       | HOSTED-SETUP 6                                                                                           |
| TravelTime journey times, checked with a live key                                                | Account       | HOSTED-SETUP 7                                                                                           |
| TravelTime permission to store journey times                                                     | Person        | Jorge, with TravelTime                                                                                   |
| The council's term dates                                                                         | Person        | The council                                                                                              |
| Official LHA table loaded; subsidy formula confirmed                                             | Person        | The council's head of service and benefits team                                                          |
| Council systems (case management, booking platform) connectors                                   | Person        | A council sponsoring API access                                                                          |
| Accommodation list and suppliers loaded                                                          | Person        | The council (`npm run council:load`)                                                                     |
| Out-of-hours flow on a phone                                                                     | Done / Person | Walkthrough at 390 px; a real out-of-hours officer to try it                                             |
| Bank holidays in the working-day rule                                                            | Not built     | PILOT-READINESS                                                                                          |
| Policy parameters editable on screen                                                             | Not built     | PILOT-READINESS                                                                                          |
| Bounce reports from Resend                                                                       | Not built     | Watch Resend's dashboard during the pilot                                                                |
| **Blocker: the state sent to the browser outgrows a Vercel response at about a dozen decisions** | Not built     | Must be fixed before a pilot does real work: ARCHITECTURE.md "Where it stops scaling" (found in phase D) |
