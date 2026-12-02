-- Placement Engine, hosted mode: schema, roles, row-level security, the chain.
--
-- Run as the project's database owner (on Supabase: the `postgres` role, in
-- the SQL editor or with `supabase db push`). Safe to run again: every
-- statement is idempotent, so the migrations can be re-applied as a set.
--
-- Nothing here holds a secret. The login password for `placement_api` is set
-- by hand after this runs (docs/HOSTED-SETUP.md), never in a file.

create schema if not exists placement;
revoke all on schema placement from public;

-- ---------------------------------------------------------------------------
-- Roles
--   placement_app     holds the table privileges; every API transaction runs as it
--   placement_api     the login role the API connects as: NOINHERIT, no privileges
--                     of its own, may only SET ROLE to placement_app or placement_anchor
--   placement_anchor  may only run the daily anchor function
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'placement_app') then
    create role placement_app nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'placement_anchor') then
    create role placement_anchor nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'placement_api') then
    create role placement_api nologin noinherit;
  end if;
end
$$;

grant placement_app to placement_api;
grant placement_anchor to placement_api;
grant usage on schema placement to placement_app, placement_anchor;

-- ---------------------------------------------------------------------------
-- Tables. Every row belongs to a council.
-- ---------------------------------------------------------------------------
create table if not exists placement.councils (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 200),
  -- True until the council has agreed real data may go in: every record made then says it is synthetic.
  synthetic boolean not null default true,
  active_policy_version text,
  properties_version text not null default '',
  revision bigint not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists placement.members (
  user_id uuid primary key,
  council_id uuid not null references placement.councils (id),
  email text not null check (length(email) between 3 and 320),
  name text not null check (length(name) between 1 and 200),
  role text not null check (role in ('ta_officer', 'ooh_officer', 'team_manager', 'head_of_service', 'compliance_officer', 'auditor', 'admin')),
  team text not null default '' check (length(team) <= 200),
  active boolean not null default true,
  -- Local development only, set by the database owner: lets an aal1 token through. Never set in a live project.
  mfa_exempt boolean not null default false,
  invited_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists members_council_email on placement.members (council_id, lower(email));
create index if not exists members_council on placement.members (council_id);

create table if not exists placement.policy_versions (
  council_id uuid not null references placement.councils (id),
  version text not null,
  hash text not null check (hash ~ '^[0-9a-f]{64}$'),
  -- The rule-set as canonical JSON text, exactly as hashed
  body text not null,
  ord bigint generated always as identity,
  published_at timestamptz not null default now(),
  primary key (council_id, version)
);

create table if not exists placement.suppliers (
  council_id uuid not null references placement.councils (id),
  id text not null,
  body json not null,
  primary key (council_id, id)
);

create table if not exists placement.properties (
  council_id uuid not null references placement.councils (id),
  id text not null,
  body json not null,
  updated_at timestamptz not null default now(),
  primary key (council_id, id)
);

create table if not exists placement.searches (
  council_id uuid not null references placement.councils (id),
  id text not null,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  body json not null,
  primary key (council_id, id)
);
create index if not exists searches_recent on placement.searches (council_id, created_at desc);

create table if not exists placement.chain_heads (
  council_id uuid primary key references placement.councils (id),
  seq integer not null default 0,
  row_hash text not null default repeat('0', 64),
  updated_at timestamptz not null default now()
);

create table if not exists placement.chain_records (
  council_id uuid not null references placement.councils (id),
  seq integer not null check (seq >= 1),
  prev_hash text not null check (prev_hash ~ '^[0-9a-f]{64}$'),
  row_hash text not null check (row_hash ~ '^[0-9a-f]{64}$'),
  -- Exactly the canonical JSON text that was hashed. Stored as text so Postgres never re-serialises it.
  payload text not null,
  recorded_at timestamptz not null default now(),
  recorded_by uuid,
  primary key (council_id, seq)
);

create table if not exists placement.chain_anchors (
  council_id uuid not null references placement.councils (id),
  anchored_at timestamptz not null default now(),
  seq integer not null,
  row_hash text not null,
  primary key (council_id, anchored_at)
);

-- For phase C: reminders sent (never the same one twice), and TravelTime use per council per day.
create table if not exists placement.reminder_log (
  council_id uuid not null references placement.councils (id),
  id bigint generated always as identity primary key,
  task_id text not null,
  recipient uuid not null,
  step text not null,
  outcome text not null,
  at timestamptz not null default now()
);

create table if not exists placement.travel_usage (
  council_id uuid not null references placement.councils (id),
  day date not null,
  requests integer not null default 0 check (requests >= 0),
  primary key (council_id, day)
);

-- ---------------------------------------------------------------------------
-- Who is asking: the verified claims the API sets for the transaction
-- (`request.jwt.claims`, as Supabase's own data API does).
-- ---------------------------------------------------------------------------
create or replace function placement.claims() returns jsonb
language sql stable set search_path = '' as $$
  select nullif(current_setting('request.jwt.claims', true), '')::jsonb
$$;

-- The caller's council: only for an active member whose token completed two-step verification.
create or replace function placement.current_council() returns uuid
language sql stable security definer set search_path = '' as $$
  select m.council_id
  from placement.members m
  where m.user_id = (placement.claims() ->> 'sub')::uuid
    and m.active
    and (coalesce(placement.claims() ->> 'aal', '') = 'aal2' or m.mfa_exempt)
$$;

create or replace function placement.member_role() returns text
language sql stable security definer set search_path = '' as $$
  select m.role
  from placement.members m
  where m.user_id = (placement.claims() ->> 'sub')::uuid
    and m.council_id = placement.current_council()
$$;

-- The council lock: every write takes it first, so a council's commands run one at a time.
create or replace function placement.lock_council() returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  c uuid := placement.current_council();
begin
  if c is null then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  perform 1 from placement.chain_heads h where h.council_id = c for update;
  if not found then
    raise exception 'no_chain_head' using errcode = 'P0001';
  end if;
  return c;
end
$$;

-- ---------------------------------------------------------------------------
-- The chain: insert-only, gapless, and every hash checked by the database.
-- ---------------------------------------------------------------------------
create or replace function placement.refuse_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception '% is insert-only: % refused', tg_table_name, tg_op using errcode = '42501';
end
$$;

create or replace function placement.chain_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  h placement.chain_heads%rowtype;
begin
  select * into h from placement.chain_heads where council_id = new.council_id for update;
  if not found then
    raise exception 'chain_conflict: no chain head for this council' using errcode = 'P0001';
  end if;
  if new.seq <> h.seq + 1 then
    raise exception 'chain_conflict: expected record %, got %', h.seq + 1, new.seq using errcode = 'P0001';
  end if;
  if new.prev_hash <> h.row_hash then
    raise exception 'chain_conflict: record % does not link to record %', new.seq, h.seq using errcode = 'P0001';
  end if;
  if new.row_hash <> encode(sha256(convert_to(new.seq::text || '|' || new.prev_hash || '|' || new.payload, 'UTF8')), 'hex') then
    raise exception 'chain_hash_mismatch: record % does not hash to its row hash', new.seq using errcode = 'P0001';
  end if;
  perform new.payload::json;
  new.recorded_at := now();
  update placement.chain_heads set seq = new.seq, row_hash = new.row_hash, updated_at = now() where council_id = new.council_id;
  return new;
end
$$;

-- Row-level security's check runs after BEFORE triggers, so the chain trigger
-- (which runs as the owner) would otherwise see another council's insert
-- first. This one runs with the caller's rights and fires first (triggers fire
-- in name order): the application role may only append to its own council's chain.
create or replace function placement.chain_scope() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user = 'placement_app' and new.council_id is distinct from placement.current_council() then
    raise exception 'new row violates row-level security policy for table "chain_records"' using errcode = '42501';
  end if;
  return new;
end
$$;
drop trigger if exists chain_a_scope on placement.chain_records;
create trigger chain_a_scope before insert on placement.chain_records for each row execute function placement.chain_scope();

drop trigger if exists chain_insert on placement.chain_records;
create trigger chain_insert before insert on placement.chain_records for each row execute function placement.chain_insert();

do $$
declare
  t text;
begin
  foreach t in array array['chain_records', 'policy_versions', 'chain_anchors'] loop
    execute format('drop trigger if exists refuse_update on placement.%I', t);
    execute format('create trigger refuse_update before update on placement.%I for each row execute function placement.refuse_change()', t);
    execute format('drop trigger if exists refuse_delete on placement.%I', t);
    execute format('create trigger refuse_delete before delete on placement.%I for each row execute function placement.refuse_change()', t);
    execute format('drop trigger if exists refuse_truncate on placement.%I', t);
    execute format('create trigger refuse_truncate before truncate on placement.%I for each statement execute function placement.refuse_change()', t);
  end loop;
end
$$;

-- A council's head row exists from the start, so the lock always has a row to take.
create or replace function placement.council_created() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into placement.chain_heads (council_id) values (new.id) on conflict do nothing;
  return new;
end
$$;
drop trigger if exists council_created on placement.councils;
create trigger council_created after insert on placement.councils for each row execute function placement.council_created();

-- Daily anchor: copy every council's head. Runs as placement_anchor, which can do nothing else.
create or replace function placement.anchor_heads() returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  n integer;
begin
  insert into placement.chain_anchors (council_id, seq, row_hash)
  select h.council_id, h.seq, h.row_hash from placement.chain_heads h;
  get diagnostics n = row_count;
  return n;
end
$$;

-- ---------------------------------------------------------------------------
-- Privileges: nothing for anyone by default, then exactly what placement_app needs.
-- anon, authenticated and service_role (Supabase's data API roles) get nothing.
-- ---------------------------------------------------------------------------
revoke all on all tables in schema placement from public;
revoke all on all functions in schema placement from public;
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema placement from %I', r);
      execute format('revoke all on all tables in schema placement from %I', r);
      execute format('revoke all on all sequences in schema placement from %I', r);
      execute format('revoke all on all functions in schema placement from %I', r);
    end if;
  end loop;
end
$$;

grant execute on function placement.claims() to placement_app;
grant execute on function placement.current_council() to placement_app;
grant execute on function placement.member_role() to placement_app;
grant execute on function placement.lock_council() to placement_app;
grant execute on function placement.chain_scope() to placement_app;
grant execute on function placement.anchor_heads() to placement_anchor;

grant select on placement.councils to placement_app;
grant update (active_policy_version, properties_version, revision) on placement.councils to placement_app;
grant select on placement.members to placement_app;
grant insert (user_id, council_id, email, name, role, team, active, invited_by) on placement.members to placement_app;
grant update (name, role, team, active, updated_at) on placement.members to placement_app;
grant select, insert on placement.policy_versions to placement_app;
grant select on placement.suppliers to placement_app;
grant select, insert, delete on placement.properties to placement_app;
grant update (body, updated_at) on placement.properties to placement_app;
grant select, insert on placement.searches to placement_app;
grant select on placement.chain_heads to placement_app;
grant select, insert on placement.chain_records to placement_app;
grant select on placement.chain_anchors to placement_app;
grant select, insert on placement.reminder_log to placement_app;
grant select, insert on placement.travel_usage to placement_app;
grant update (requests) on placement.travel_usage to placement_app;

-- ---------------------------------------------------------------------------
-- Row-level security: on for every table, deny by default, one council per caller.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['councils', 'members', 'policy_versions', 'suppliers', 'properties', 'searches', 'chain_heads', 'chain_records', 'chain_anchors', 'reminder_log', 'travel_usage'] loop
    execute format('alter table placement.%I enable row level security', t);
    execute format('drop policy if exists own_council on placement.%I', t);
  end loop;
end
$$;

create policy own_council on placement.councils for all to placement_app
  using (id = placement.current_council()) with check (id = placement.current_council());

-- Everyone in the council reads the staff list; only its administrators change it.
drop policy if exists admin_writes on placement.members;
drop policy if exists admin_updates on placement.members;
create policy own_council on placement.members for select to placement_app using (council_id = placement.current_council());
create policy admin_writes on placement.members for insert to placement_app
  with check (council_id = placement.current_council() and placement.member_role() = 'admin');
create policy admin_updates on placement.members for update to placement_app
  using (council_id = placement.current_council() and placement.member_role() = 'admin')
  with check (council_id = placement.current_council() and placement.member_role() = 'admin');

do $$
declare
  t text;
begin
  foreach t in array array['policy_versions', 'suppliers', 'properties', 'searches', 'chain_heads', 'chain_records', 'chain_anchors', 'reminder_log', 'travel_usage'] loop
    execute format(
      'create policy own_council on placement.%I for all to placement_app using (council_id = placement.current_council()) with check (council_id = placement.current_council())',
      t
    );
  end loop;
end
$$;
