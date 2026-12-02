-- TEST ONLY. A small stand-in for what a Supabase project already has, so the
-- migrations can be applied to a plain local Postgres. Never run against a
-- Supabase project, and never part of supabase/migrations/.
--
-- Supabase provides: the roles anon, authenticated and service_role (which
-- bypasses row-level security); the auth schema with auth.users, auth.uid()
-- and auth.jwt(), which read the `request.jwt.claims` setting its data API
-- sets per request. The migrations do not depend on these; the tests use them
-- to show that a user's own token, used directly against the database, reaches
-- nothing.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit bypassrls; end if;
end
$$;

create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role;

create table if not exists auth.users (
  id uuid primary key,
  email text
);

create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim', true), ''), nullif(current_setting('request.jwt.claims', true), ''))::jsonb
$$;

create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
$$;

-- What Supabase grants on public by default, so the tests can check our schema is not reachable that way.
grant usage on schema public to anon, authenticated, service_role;
