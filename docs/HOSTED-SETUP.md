# Switching hosted mode on

The steps known so far for running Placement Engine with real sign-in and a shared database ([architecture](ARCHITECTURE.md#hosted-mode-v3-phase-b)). Phase D finishes this guide (email reminders, journey times, the reminder job, the go-live checklist). Until these steps are done, placement.book-flo.com stays the browser-only demo: with no hosted configuration the build is the demo and the API answers 503 to everything.

**None of this has been run against a real Supabase project or a Vercel deployment yet.** Everything was built and tested against a local PostgreSQL 16 with a test-only stand-in for Supabase's roles and Auth endpoints. Each step below says how to confirm it worked; if a confirmation fails, stop and fix it before the next step. The likely surprises are marked **Unverified**.

Decide first whether hosted mode replaces the demo at placement.book-flo.com or runs as a second Vercel project (for example pilot.book-flo.com) with the demo left alone. A second project is safer: the demo keeps working for sales while the pilot is set up. The steps are the same; the environment variables go on the pilot project only.

## 1. Create the Supabase project

1. supabase.com → New project. Region **London (eu-west-2)**. A strong database password, kept in the password manager: this is the owner (`postgres`) password.
2. Project Settings → API (or "API Keys"): note the **Project URL** and the **anon / publishable key**. These are public by design; they go into the browser build.
3. Project Settings → JWT Keys (or "JWT signing keys"): the project must sign tokens with an **asymmetric key (ECC P-256 or RSA)**. The API accepts only ES256 or RS256 tokens verified against the published keys; a project still on the legacy shared secret (HS256) will refuse every sign-in. **Unverified:** the exact name of this setting.
4. Authentication → Providers → Email: on; turn off "Allow new users to sign up" (staff are invited, never self-registered).
5. Authentication → Multi-Factor: TOTP enabled (enrolment and verification).
6. Authentication → URL Configuration: **Site URL** = the app's address (for example `https://pilot.book-flo.com`), and the same under Redirect URLs. Invitation and password-reset links land there.
7. Authentication → Sessions (if your plan has it): set an inactivity timeout to match `HOSTED_IDLE_MINUTES` (30 minutes), so the server side also ends idle sessions. The app already signs out an idle browser.

**Confirm:** `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` (open it in a browser) lists at least one key with `"alg": "ES256"` or `"RS256"`.

## 2. Run the migrations

In the Supabase SQL editor (as `postgres`), paste and run each file in `supabase/migrations/` in name order. They can be run again safely.

Then set the API role's password (a new long random value, not the owner's; keep it in the password manager):

```sql
alter role placement_api with login password '<new long random password>';
```

**Confirm:**

```sql
select count(*) from pg_tables where schemaname = 'placement';                         -- 11
select bool_and(relrowsecurity) from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'placement' and c.relkind = 'r';                                    -- true
select rolname, rolinherit, rolbypassrls from pg_roles where rolname like 'placement_%'; -- all false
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
  [--synthetic-inventory]
```

`--synthetic-inventory` loads the demo's invented properties and suppliers, for a trial with synthetic data. The council is labelled as holding **synthetic data**: every record made says so. Switching a council to real data is a decision for the council (DPIA, data processing agreement, solicitor's review: [PILOT-READINESS.md](PILOT-READINESS.md)), done by the owner in SQL: `update placement.councils set synthetic = false where id = '<council id>';`.

**Confirm:** the script prints the council, `26 properties` (or 0), `chain at record 0`, and the administrator.

## 4. Environment variables

| Variable                    | Where                           | Value                                                                                                                                                                       |
| --------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_BACKEND`              | Vercel, build (Production)      | `hosted`                                                                                                                                                                    |
| `VITE_SUPABASE_URL`         | Vercel, build                   | `https://<ref>.supabase.co`                                                                                                                                                 |
| `VITE_SUPABASE_ANON_KEY`    | Vercel, build                   | the anon / publishable key (public)                                                                                                                                         |
| `DATABASE_URL`              | Vercel, server only             | `postgres://placement_api.<ref>:<api password>@aws-0-eu-west-2.pooler.supabase.com:6543/postgres` (the pooler's **transaction** mode; the username carries the project ref) |
| `SUPABASE_URL`              | Vercel, server only             | `https://<ref>.supabase.co`                                                                                                                                                 |
| `SUPABASE_SERVICE_ROLE_KEY` | Vercel, server only             | the service role / secret key: staff invitations only. Without it invitations are refused                                                                                   |
| `CRON_SECRET`               | Vercel, server only             | a long random value; Vercel cron sends it to the daily anchor                                                                                                               |
| `HOSTED_IDLE_MINUTES`       | Vercel, server only             | optional, default 30 (5 to 240)                                                                                                                                             |
| `DATABASE_OWNER_URL`        | your machine only, never Vercel | the owner connection, for `council:create` and `backup:export`                                                                                                              |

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

## Council single sign-on

Not built. Supabase Auth supports SAML single sign-on on its paid plans; a council's Entra ID would replace email and password, with membership (council and role) still taken from our table. A later step.
