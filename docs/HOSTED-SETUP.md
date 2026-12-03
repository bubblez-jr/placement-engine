# Switching hosted mode on

The steps known so far for running Placement Engine with real sign-in and a shared database ([architecture](ARCHITECTURE.md#hosted-mode-v3-phase-b)). Phase C added email reminders, journey times on the server and loading a council's data (sections 6 to 8); phase D added request limits, security headers and the daily anchor's copy outside the database (section 9). The [go-live checklist](GO-LIVE-CHECKLIST.md) lists everything else that must be true before real data goes in. Until these steps are done, placement.book-flo.com stays the browser-only demo: with no hosted configuration the build is the demo and the API answers 503 to everything.

**None of this has been run against a real Supabase project or a Vercel deployment yet.** Everything was built and tested against a local PostgreSQL 16 with a test-only stand-in for Supabase's roles and Auth endpoints. Each step below says how to confirm it worked; if a confirmation fails, stop and fix it before the next step. The likely surprises are marked **Unverified**.

Decide first whether hosted mode replaces the demo at placement.book-flo.com or runs as a second Vercel project (for example pilot.book-flo.com) with the demo left alone. A second project is safer: the demo keeps working for sales while the pilot is set up. The steps are the same; the environment variables go on the pilot project only.

## 1. Create the Supabase project

1. supabase.com → New project. Region **London (eu-west-2)**. A strong database password, kept in the password manager: this is the owner (`postgres`) password.
2. Project Settings → API (or "API Keys"): note the **Project URL** and the **anon / publishable key**. These are public by design; they go into the browser build.
3. Project Settings → JWT Keys (or "JWT signing keys"): the project must sign tokens with an **asymmetric key (ECC P-256 or RSA)**. The API accepts only ES256 or RS256 tokens verified against the published keys; a project still on the legacy shared secret (HS256) will refuse every sign-in. **Unverified:** the exact name of this setting.
4. Authentication → Providers → Email: on; turn off "Allow new users to sign up" (staff are invited, never self-registered).
5. Authentication → Multi-Factor: TOTP enabled (enrolment and verification).
6. Authentication → URL Configuration: **Site URL** = the app's address (for example `https://pilot.book-flo.com`), and the same under Redirect URLs. Invitation and password-reset links land there.
7. Authentication → Sessions (if your plan has it): set an inactivity timeout to match `HOSTED_IDLE_MINUTES` (30 minutes), so the server side also ends idle sessions. The app already signs out an idle browser, after a warning.
8. JWT expiry (Project Settings → JWT Keys, or Authentication → Sessions): **15 minutes (900 seconds) or less**. The API checks each token's expiry but not the browser's inactivity, so a token copied out of a tab works until it expires ([SECURITY.md](SECURITY.md#not-covered-or-not-yet)). The app refreshes its token by itself. **Unverified:** where this setting lives in the current dashboard.

**Confirm:** `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` (open it in a browser) lists at least one key with `"alg": "ES256"` or `"RS256"`.

## 2. Run the migrations

In the Supabase SQL editor (as `postgres`), paste and run each file in `supabase/migrations/` in name order. They can be run again safely.

Then set the API role's password (a new long random value, not the owner's; keep it in the password manager):

```sql
alter role placement_api with login password '<new long random password>';
```

**Confirm:**

```sql
select count(*) from pg_tables where schemaname = 'placement';                         -- 12
select bool_and(relrowsecurity) from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'placement' and c.relkind = 'r';                                    -- true
select rolname, rolinherit, rolbypassrls from pg_roles where rolname like 'placement_%'; -- all false (api, app, anchor, reminder)
select has_schema_privilege('authenticated', 'placement', 'USAGE');                   -- false
```

**Unverified:** that Supabase's `postgres` role may `create role` and `grant placement_app to placement_api`. If the migration stops there, the error says so; ask Supabase support or run the role statements from the dashboard's role editor.

## 3. Create the first council and administrator

1. Authentication → Users → **Invite user**: the council's first administrator's email. Copy their **user id** (a UUID) from the users list.
2. On your machine (the owner's connection, direct port 5432):

```bash
DATABASE_OWNER_URL='postgres://postgres:<owner password>@db.<ref>.supabase.co:5432/postgres' \
npm run council:create -- --name "Example Borough Council" \
  --admin-user-id <uuid> --admin-email alex@example.gov.uk --admin-name "Alex Kim" --team "Digital services" \
  [--anchor-email records@example.gov.uk] [--synthetic-inventory]
```

`--anchor-email` is the council's own mailbox for the daily fingerprint of its sealed records (section 9): a shared mailbox the council keeps, ideally its information governance or records team, not a person. Set or change it later as the owner: `update placement.councils set anchor_email = '<address>' where id = '<council id>';`.

`--synthetic-inventory` loads the demo's invented properties and suppliers, for a trial with synthetic data. The council is labelled as holding **synthetic data**: every record made says so. Switching a council to real data is a decision for the council (DPIA, data processing agreement, solicitor's review: [PILOT-READINESS.md](PILOT-READINESS.md)), done by the owner in SQL: `update placement.councils set synthetic = false where id = '<council id>';`.

**Confirm:** the script prints the council, `26 properties` (or 0), `chain at record 0`, and the administrator.

## 4. Environment variables

| Variable                              | Where                           | Value                                                                                                                                                                       |
| ------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_BACKEND`                        | Vercel, build (Production)      | `hosted`                                                                                                                                                                    |
| `VITE_SUPABASE_URL`                   | Vercel, build                   | `https://<ref>.supabase.co`                                                                                                                                                 |
| `VITE_SUPABASE_ANON_KEY`              | Vercel, build                   | the anon / publishable key (public)                                                                                                                                         |
| `DATABASE_URL`                        | Vercel, server only             | `postgres://placement_api.<ref>:<api password>@aws-0-eu-west-2.pooler.supabase.com:6543/postgres` (the pooler's **transaction** mode; the username carries the project ref) |
| `SUPABASE_URL`                        | Vercel, server only             | `https://<ref>.supabase.co`                                                                                                                                                 |
| `SUPABASE_SERVICE_ROLE_KEY`           | Vercel, server only             | the service role / secret key: staff invitations only. Without it invitations are refused                                                                                   |
| `CRON_SECRET`                         | Vercel, server only             | a long random value; Vercel cron sends it to the daily anchor and the reminder job                                                                                          |
| `RESEND_API_KEY`                      | Vercel, server only             | Resend API key (section 6). Without it reminders are logged as not sent                                                                                                     |
| `REMINDER_EMAIL_FROM`                 | Vercel, server only             | `Placement Engine <reminders@book-flo.com>`: an address on a domain verified with Resend                                                                                    |
| `APP_URL`                             | Vercel, server only             | the app's address, for the link in reminders (`https://pilot.book-flo.com`)                                                                                                 |
| `TRAVELTIME_APP_ID`                   | Vercel, server only             | TravelTime application id (section 7)                                                                                                                                       |
| `TRAVELTIME_API_KEY`                  | Vercel, server only             | TravelTime key                                                                                                                                                              |
| `TRAVELTIME_DAILY_CAP_PER_COUNCIL`    | Vercel, server only             | optional, default 500: TravelTime requests each council may make per UK day                                                                                                 |
| `HOSTED_IDLE_MINUTES`                 | Vercel, server only             | optional, default 30 (5 to 240)                                                                                                                                             |
| `ANCHOR_EMAIL_TO`                     | Vercel, server only             | Book-flo's own addresses for the daily anchor email (comma-separated, at most 5), for example a records mailbox outside the Supabase account (section 9)                    |
| `RATE_LIMIT_MEMBER_PER_MINUTE`        | Vercel, server only             | optional, default 120: requests a signed-in person may make per minute                                                                                                      |
| `RATE_LIMIT_ADDRESS_PER_MINUTE`       | Vercel, server only             | optional, default 600: requests per minute from one address within one council (a council office shares one address)                                                        |
| `RATE_LIMIT_HEAVY_PER_MINUTE`         | Vercel, server only             | optional, default 20: searches, imports, exports, invitations and publishing per person per minute                                                                          |
| `RATE_LIMIT_FAILED_SIGNIN_PER_MINUTE` | Vercel, server only             | optional, default 30: failed sign-ins per address per minute, per function instance                                                                                         |
| `DATABASE_OWNER_URL`                  | your machine only, never Vercel | the owner connection, for `council:create` and `backup:export`                                                                                                              |
| `API_PAGE_BYTES`                      | your machine only, never Vercel | local runs only: a smaller page of the council's state than the 1.5 MB default (at least 20000), so a short history loads in several pages; ignored on Vercel               |

Vercel → Project → Settings → Environment Variables. Only the three `VITE_` values may be visible to the browser; never give a server value a `VITE_` prefix. `.env.example` lists them. Redeploy after setting them.

The build refuses `VITE_BACKEND=hosted` without both Supabase values. To check a build has no secret in it: `CHECK_SECRET_VALUES='<api password>,<service key>,<cron secret>' node scripts/check-bundles.mjs --hosted dist` after a local build with the same variables.

**Unverified:** connecting as `placement_api` through Supavisor (transaction mode, port 6543). The API sets the role and the caller's claims per transaction (`SET LOCAL`), which transaction pooling supports; if the pooler refuses the custom role, use the session-mode port (5432 on the pooler host) instead.

## 5. Confirm the deployment

1. `https://<site>/api/v1?op=state` with no token → `401 {"code":"no_token"}`. A `503 not_configured` means the server variables are missing; `503 misconfigured` means `DATABASE_URL` is not the `placement_api` role.
2. Open the site: it shows **Sign in** (email and password), not the demo's list of people.
3. The administrator opens the invitation email, chooses a password, scans the QR code with an authenticator app, enters the code, and sees the council's name in the menu and **Staff** in the navigation. **Unverified:** the invitation link landing on the "Choose your password" screen (it relies on the link carrying `type=invite`), and the real QR code.
4. Staff → invite a second person (an officer). They receive an email; their first sign-in sets up the authenticator. In **Audit log**, the invitation is a sealed record.
5. Sign in as the officer, run an example search and record a decision. **Audit log → Check every seal** says all records are intact.
6. Next morning: Vercel → Cron Jobs shows `/api/v1?op=anchor` ran, and `select * from placement.chain_anchors` has a row per council.
7. `npm run backup:export -- first.json` then `npm run backup:verify -- first.json`: every chain verifies.

## 6. Email reminders

Reminders are worked out on the server from the same tasks officers see, and emailed through Resend ([how they work](ARCHITECTURE.md#email-reminders-v3-phase-c1-design)). Until both email settings are set, every reminder is logged as "not sent: email is not configured", the Tasks screen says email reminders are not switched on, and nothing leaves the system.

1. **Resend account** (the one Book-flo's other products use). Domains → add the sending domain (for example `book-flo.com`, or a subdomain such as `notify.book-flo.com`) and add the DNS records Resend shows: the **SPF** (TXT) and **DKIM** (TXT or CNAME) records, and a **DMARC** TXT record (`_dmarc`, at least `v=DMARC1; p=none;`). Wait for Resend to show the domain as verified.
2. API Keys → create a key with **sending access only**, for this domain. Put it in Vercel as `RESEND_API_KEY` (server only), and `REMINDER_EMAIL_FROM` = `Placement Engine <reminders@<that domain>>`, and `APP_URL` = the app's address. Redeploy.
3. **The schedule.** `vercel.json` runs the reminder job once a day at 09:07 UTC (`/api/v1?op=reminders`, sent `CRON_SECRET` by Vercel), which any Vercel plan allows, so the live demo can never fail to deploy because of it. **A pilot needs it hourly**, because a hold can lapse within hours and non-urgent reminders are held to working hours: change the schedule to `7 * * * *` (minute 7 of every hour), which needs **Vercel Pro** (the Hobby plan runs crons at most once a day). Urgent reminders are also sent straight after any officer's command, so on a once-a-day schedule they still go out whenever someone is working; time-based urgent ones (a hold about to lapse at night) wait for the next run.

**Confirm:**

- Session check: sign in, open **Tasks**. It says "Task owners are also emailed …" (not "Email reminders are not switched on").
- An urgent reminder: as an officer, record a decision with an exception (choose an option other than the recommended one) and press **Placed out of hours, approval to follow**. Each team manager receives one email at once: subject "Placement Engine: 1 task needs you, 1 urgent", the case reference, the due time and a link, nothing about the household. The manager's **Tasks → Reminders sent to you** shows it as "emailed". In Resend → Emails, the message shows as delivered. **Unverified until a real key:** the request shape (`from`, `to`, `subject`, `text`, `html`), the `Idempotency-Key` header being honoured, and which status and message Resend returns for an unverified sending domain or sender address (read as "sender refused"), a bad key ("rejected key") or a suppressed address ("address refused", that person only). A sender or key fault is a set-up fault: the run stops sending (no point sending the same refused email to everyone), the Tasks screen says "an administrator must check the email settings", and every run tries again, so reminders go out once the setting is fixed. Other failures are retried up to 5 times. If the email does not arrive, `select outcome, detail, attempts from placement.reminder_log order by id desc limit 5;` gives the failure code.
- The job: Vercel → Cron Jobs → run `/api/v1?op=reminders` by hand; the function log shows `{"event":"reminders", … "sent": n}` with counts only. Running it again straight after sends nothing.
- Bounces: Resend reports a bounce after accepting a message (by webhook). Not built: check Resend's dashboard for bounces during the pilot.

## 7. Journey times (TravelTime)

In hosted mode a search runs on the server and calls TravelTime from there, behind sign-in. The public `/api/travel-*` functions answer "not available" on a hosted deployment (they stay open, rate-limited, for the demo). Each council may make `TRAVELTIME_DAILY_CAP_PER_COUNCIL` TravelTime requests per UK day (default 500; a search makes one request per 10 places it plans journeys to); after that, and whenever TravelTime is not configured or fails, searches use the labelled estimate and say why.

1. A TravelTime account; set `TRAVELTIME_APP_ID` and `TRAVELTIME_API_KEY` (server only). Redeploy.
2. Written permission from TravelTime to store their journey times in sealed decision records ([PILOT-READINESS.md](PILOT-READINESS.md)).

**Confirm:** run a search: the results say "Public transport times from TravelTime". `select * from placement.travel_usage;` shows the council's count for today. **Unverified until a real key:** everything listed in [ARCHITECTURE.md](ARCHITECTURE.md#journey-times) (request and response shapes, limits, status codes). On a hosted deployment there is no `/api/travel-status?check=1`: a search is the check.

## 8. The council's data

Load the council's suppliers, accommodation list, subsidy table and policy as described in [COUNCIL-DATA.md](COUNCIL-DATA.md) (`npm run council:load`, preview first, then `--apply`). Then run the migrations' confirmation again: the role list now includes `placement_reminder` (no inherit, no bypass).

## 9. Request limits, security headers and the anchor outside the database (phase D)

**Request limits** are on by default (section 4 lists the settings). They are counted in `placement.rate_limits`, shared by every function instance. Someone over a limit sees "Too many requests in a short time. Wait a minute, then try again. Nothing was saved."; the function log shows `{"event":"limit","op":…,"limit":"member"}`. If a busy council office sees that, raise `RATE_LIMIT_ADDRESS_PER_MINUTE` first.

**Security headers.** `vercel.json` sets a content security policy and the other headers for every page ([SECURITY.md](SECURITY.md#web-pages)). **Confirm:** `curl -sI https://<site>/ | grep -i -E 'content-security|strict-transport|x-frame|referrer|permissions'` shows all five; then open the site with the browser's developer tools → Console: no "Content Security Policy" errors through sign-in, a search, a decision and a PDF download. If the Supabase project uses a custom domain, add it to `connect-src` in `vercel.json`.

**The daily anchor outside the database.** Each morning the anchor job copies every council's latest record number and hash to `chain_anchors`, returns them to the scheduler, writes one line per council to the function log, and emails them: each council's to its own `anchor_email`, and all of them to `ANCHOR_EMAIL_TO`. The email holds counts and fingerprints only. **Confirm:** the next morning the addresses have an email "Placement Engine: daily record fingerprint, ⟨date⟩"; save a few and check them against a backup with `npm run anchor:check -- <backup.json> <saved emails.txt>` ([BACKUPS.md](BACKUPS.md#the-anchor-outside-the-database)). Keep the emails where a database administrator cannot change them (a mailbox in a different account from Supabase and Vercel).

## Council single sign-on

Not built. Supabase Auth supports SAML single sign-on on its paid plans; a council's Entra ID would replace email and password, with membership (council and role) still taken from our table. A later step.
