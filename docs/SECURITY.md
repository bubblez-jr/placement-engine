# Security: threat model for hosted mode

What the hosted Placement Engine protects, from whom, how, which test proves each defence, and what is not covered. Written for phase D of the pilot-readiness work (Spenser's point 10). The demo (no sign-in, synthetic data, nothing stored on a server) is covered at the end.

**What was tested and how.** Everything below marked _tested_ runs in this repository: `npm run check` (unit tests), `npm run test:db` (a real Postgres 16 with the production migrations and a stand-in for Supabase Auth's tokens) and the two browser walkthroughs (`npm run walkthrough`, `npm run walkthrough:hosted`, Chromium). **Nothing here has run against the real Supabase, Vercel or Resend**: those services are unreachable from where this was built. Where a defence depends on how they behave, it says _unverified_.

## What we protect

1. **Household case data**: names, circumstances, health and safeguarding flags, decisions and the reasons for them. One council's data must never reach another council, or anyone not signed in.
2. **The sealed record**: the hash chain of decisions, overrides, imports and staff changes. Nobody, including us, should be able to change it without it showing.
3. **The council's reference data**: accommodation, suppliers, policy and the subsidy table, which drive every recommendation.
4. **Keys**: the Supabase service key, the database password, the email and TravelTime keys, the scheduler's secret.
5. **Availability** for officers during a working day, and our TravelTime and email bills.

## Who might attack, and how they would get in

| Attacker                                                    | Routes in                                                                                    |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Anyone on the internet                                      | The API (`/api/v1`), the scheduled-job URLs, the demo's journey-time function, the web pages |
| A signed-in officer of council A curious about council B    | Their own valid session, with council B's ids guessed or copied                              |
| An officer acting above their role, or after being removed  | A valid session with the wrong role; a session issued before they were switched off          |
| Someone with a stolen session or password                   | The token in a browser tab; a password without the authenticator                             |
| Malicious content in a file an administrator imports        | CSV cells, odd encodings, huge files                                                         |
| A database administrator (ours or the host's) changing rows | Direct SQL on the tables                                                                     |
| A compromised or careless dependency                        | npm packages in the build or the server                                                      |
| A script hammering the API                                  | Many requests with one session or one address                                                |

## Defences and the tests that prove them

### Sign-in and sessions

- **The API checks every token itself**: signature against the project's published keys (asymmetric algorithms only), expiry, issuer, audience, the `authenticated` role and a user id (`server/auth.ts`). _Tested_: `tests/db/tokens.test.ts` (not a JWT, expired, another audience, another issuer, no user id, a user id that is not one, the service role, another key claiming the project's key id, `alg: none`, HS256 with the public key as the secret, another RSA key, a tampered payload).
- **Two-step verification is required** by the API and again by the database (`current_council()` returns nothing without `aal2`). The development switch that allows `aal1` is never honoured on a Vercel deployment. _Tested_: `tokens.test.ts`, `authz.test.ts`.
- **Council and role come from `placement.members`, never from the token or the body.** A member switched off is refused on their next request, with a token issued before. _Tested_: `tokens.test.ts`, `routes.test.ts` ("a deactivated member is refused on their very next request"), `authz.test.ts`.
- **The browser keeps the session in that tab only** (`sessionStorage`), and signs out after `HOSTED_IDLE_MINUTES` (default 30) without activity, after a warning.

### Authorisation on every route

- **Every operation is in one route table** (`server/routes.ts`) with its permission; the scheduled jobs are the only other operations (`CRON_OPS`). Any other name is 404.
- **Every route refuses** no token, a Basic header, the scheduler's secret, an expired token, a forged token, another issuer's token, a session without two-step verification and a signed-in person who is not a member, and reveals nothing and changes nothing. A coverage test fails if a route is added without being attacked. _Tested_: `tests/db/authz.test.ts` (8 ways in × every route), `separation.test.ts` ("every route in the route table is attacked here").
- **Each role, each route**: the permission matrix is enforced before anything is loaded. _Tested_: `routes.test.ts` "every route as each role"; context rules (nobody approves their own decision; the person on a record is the signed-in member whatever the body says).
- **Councils are separated twice**: the API runs each request as `placement_app` with the caller's verified claims, and every table has row-level security that denies by default. A member of council A using council B's ids on every route reads, changes and reveals nothing of B. _Tested_: `separation.test.ts`, `schema.test.ts` (every table, RLS on, policies, cross-council insert/update/delete refused).

### The scheduled jobs

- The anchor and reminder jobs need the scheduler's secret (`CRON_SECRET`) and nothing else opens them: no secret, a wrong one, a near miss, a member's session and POST are refused; with no secret configured they refuse everyone. The secret opens no member route. Each job answers with counts, record numbers and hashes only. _Tested_: `authz.test.ts` "the scheduled jobs".
- Each job runs as its own database role that can do only its job: `placement_anchor` (anchor functions only, reads nothing), `placement_reminder` (four functions, no table privileges). _Tested_: `authz.test.ts` "the database's own functions".

### The database's own functions

- All 17 functions in the `placement` schema pin `search_path` to empty, so a caller cannot make them resolve a table or operator they planted. Each can be executed by exactly the roles listed in the test and by nobody through PUBLIC; the security-definer ones were called as every role, including a role made only for the test, to check what each can and cannot do. _Tested_: `authz.test.ts`.

### The sealed record

- The chain is insert-only for every role the application uses; sequence numbers cannot repeat or skip; the database checks every hash over the exact stored text. _Tested_: `chain.test.ts`, `schema.test.ts`.
- **A copy outside the database**: the daily anchor (each council's latest record number and hash) is written to `chain_anchors`, and since phase D also returned to the scheduler, written to the function log, and emailed to the council's own address and the operator's (`ANCHOR_EMAIL_TO`). An administrator who rewrote the chain and the anchors table would still not match the emailed copies: `npm run anchor:check` compares them with a backup. _Tested_: `backup.test.ts` (a fully rewritten chain, with matching anchors in the database, is caught). See [BACKUPS.md](BACKUPS.md).

### Request limits

- **Before sign-in is checked**: failed sign-ins per address are counted in memory, per function instance; past 30 a minute that address is turned away before any database work.
- **After sign-in**: counts in Postgres (`placement.rate_limits`, row-level security, stored as SHA-256 fingerprints, never addresses or user ids), shared by every instance: 120 requests a minute per member, 600 per address within a council, 20 a minute per member on the expensive routes (search, imports, exports, publishing, verify, invitations). Over the limit: 429 with Retry-After, and nothing runs. If the count cannot be taken the request is refused (fails closed). All four are settings (`RATE_LIMIT_*`). _Tested_: `tests/db/limits.test.ts`.
- **Loading a council's records page by page** counts against the member limit like any request (not the expensive-route limit, which would make a first sign-in of a long history take minutes): a council with 300 decisions signs in with 48 requests. A browser that is told to wait (429) waits for Retry-After and carries on; paging is not a way round the limit. _Tested_: `tests/db/sync.test.ts` ("catch-up pages count against the member limit"), `tests/hosted-sync.test.ts`.
- **Journey times**: a daily cap per council in `travel_usage` (fails closed). _Tested_: `tests/db/travel.test.ts`.

### Input handling

- **The browser's cursor** (what it says it already holds, on `state` and on every command) is a hint, never authority: a malformed one is refused (400); one that names a record or search this council does not have, with that hash, gets a fresh start of the caller's own council, the same answer as no cursor, so another council's cursor reveals nothing. Answers stay under a fixed size whatever the history (ARCHITECTURE "Answer sizes"). _Tested_: `tests/db/sync.test.ts`, `separation.test.ts` (council B's cursor sent by council A's members).
- **Bodies**: JSON only, at most 4 MB, read a piece at a time and abandoned past the limit whatever Content-Length says. _Tested_: `routes.test.ts`, `travel.test.ts`.
- **Every command's input is validated** by the same code the demo runs; a refusal is a 400 with a plain message. Any other failure is a 500 with a generic message: no database, network or stack text reaches the caller (a leak found and fixed in phase D: a plain error's message used to be returned). _Tested_: `limits.test.ts` ("fails closed"), `routes.test.ts`.
- **Spreadsheet formula injection**: text in an export that a spreadsheet would run (starting `=`, `+`, `-`, `@`, a tab or a carriage return) is written with a leading apostrophe, which imports take off again, so exports round-trip. Numbers stay numbers. _Tested_: `tests/input-safety.test.ts`.
- **Encodings and file types**: a CSV not saved as UTF-8 is refused with what to do; a UTF-16 file, an .xlsx or a PDF is not taken for CSV; over-size files are refused before parsing. _Tested_: `input-safety.test.ts`.

### What leaves the server

- **Every API answer** is `no-store`, `nosniff`, `Referrer-Policy: no-referrer` and its own deny-all CSP. _Tested_: `authz.test.ts` "what every answer carries".
- **Logs carry codes, counts and timings only**: the route name (only if it is a real route), status, outcome code, milliseconds, anchor lines (ids and hashes). A static test reads every log call in `server/` and `api/` and fails on any other field. _Tested_: `tests/logging.test.ts`, `routes.test.ts`, `backup.test.ts`.
- **Emails** carry the kind of task, its due time, the case reference and a link: no names, addresses, health or safeguarding details. _Tested_: `tests/db/reminders.test.ts`.
- **Keys stay on the server**: the hosted browser bundle is checked for the server's environment variable names and, in the hosted walkthrough, for the stand-in stack's actual secret values. _Tested_: `npm run check:bundles`, `walkthrough:hosted` (`hostedBundleHasNoServerSecrets`).

### Email set-up faults

- A refusal from the email service is classified: about the recipient (`address_refused`, that person only), about our sender address or domain (`sender_refused`) or key (`rejected_key`), or anything else (`request_refused`). A set-up fault stops the rest of that run (no point sending the same refused email to everyone) and is retried every run, so reminders go out once it is fixed, instead of being marked failed for good as a bad address would have been. _Tested_: `tests/reminders.test.ts`, `tests/db/reminders.test.ts`.

### Web pages

- `vercel.json` sets, for every page: a content security policy (scripts only from the site, plus `wasm-unsafe-eval` for the PDF renderer; styles from the site and Google Fonts; connections to the site, Supabase and postcodes.io; no frames, objects or plugins; `frame-ancestors 'none'`), HSTS, nosniff, `X-Frame-Options: DENY`, a referrer policy, a permissions policy (camera, microphone, location and others off), and cross-origin opener and resource policies. _Tested_: both walkthroughs serve exactly these headers and fail on any CSP violation (0 in both). _Unverified_: that Vercel applies them as written; check with the browser's developer tools on the first deployment (GO-LIVE-CHECKLIST).
- No `dangerouslySetInnerHTML` or `innerHTML` in the app; React escapes all text.

### Dependencies

`npm audit`, 3 December 2026:

| Scope                         | Result                                                                                                                                                                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Production (`--omit=dev`)     | **0 vulnerabilities**                                                                                                                                                                                                                                              |
| All, including build and test | 3: `vitest` 3.2.7 through `tinypool` (2 critical, prototype pollution to code execution via worker options) and `@vitest/mocker` (moderate). Test runner only: never built into the app or the server, and not reachable from outside a developer's machine or CI. |

The fix is a major upgrade of the test runner (to 4.1.12 or later). An attempt during phase D failed in npm itself and was rolled back; it is on the go-live checklist as a separate change, with the full suite re-run after it.

### Outbound calls

All to fixed hosts from server configuration; nothing a caller sends chooses a URL (no server-side request forgery route):

| Call                               | From                                                              | Timeout           |
| ---------------------------------- | ----------------------------------------------------------------- | ----------------- |
| Supabase signing keys (JWKS)       | API, cached 10 minutes                                            | jose default, 5 s |
| Supabase Auth invite (service key) | API, administrators only                                          | 8 s               |
| Resend (email)                     | Reminder job, urgent sends, anchor                                | 8 s               |
| TravelTime                         | API behind sign-in (hosted); the demo's function                  | 8 s               |
| postcodes.io                       | The officer's browser (postcode lookup; a postcode, nothing else) | browser           |

### The demo

The demo has no server data: everything is in the visitor's browser and synthetic. Its one server function, the journey-time proxy, is closed on a hosted deployment, refuses other sites (Origin check), accepts coordinates and times only (no ids, no names), and is rate-limited per function instance: 20 a minute per address and 600 an hour per instance. **Review finding (low):** an in-memory limit is per instance, so parallel instances each allow their own 600 an hour; the real ceiling on TravelTime spend is the TravelTime account's own plan limit. Set a spend or request alert on the TravelTime account before putting a key on the public demo (GO-LIVE-CHECKLIST). The address used for the limit is the first `X-Forwarded-For` entry, which Vercel sets; that Vercel overwrites a client-supplied value is _unverified_ here.

## Not covered, or not yet

- **Server-side inactivity.** The browser signs out after 30 idle minutes, but the server only checks the token's expiry. A token copied out of a tab stays usable until it expires (Supabase's JWT expiry, default one hour) and the refresh token can renew it. Mitigations on go-live: set Supabase's JWT expiry to 15 minutes or less and, where the plan has it, Authentication → Sessions → inactivity timeout to match `HOSTED_IDLE_MINUTES`. Switching someone off is immediate either way (the membership check runs on every request).
- **Failed sign-in limits at Supabase.** Password and authenticator attempts go to Supabase Auth directly; its own rate limits apply and are not tested here. The API's in-memory failed-token count is per instance.
- **Single sign-on** with the council's identity provider is a later step.
- **Malware in uploaded files**: imports are parsed as text and never stored as files; there is no file upload store to scan.
- **The hosting platforms' own controls** (Vercel and Supabase account security, who has owner access, backups and point-in-time recovery): on the go-live checklist, not testable from code.
- **An independent penetration test.** Everything above is our own testing of our own design. What only an independent tester can confirm: that the deployed headers, TLS and CSP are as written; authentication flows against the real Supabase (password reset, invitation links, authenticator enrolment and recovery, session refresh); attacks on the live API with real tokens, including timing and race attacks we did not think of; the email links; the Vercel and Supabase configuration; social engineering of the invitation route.
