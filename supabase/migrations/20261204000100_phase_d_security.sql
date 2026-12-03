-- Placement Engine, phase D (security): request limits for the API, the daily
-- anchor handed back to the caller (so a copy can leave the database), and
-- reminders held back by an email configuration fault sent once it is fixed.
--
-- Idempotent: safe to run again, and on a database at the phase C state.

-- ---------------------------------------------------------------------------
-- Request limits. One row per council, bucket and time window. A bucket is a
-- SHA-256 of what is counted ("member:<user id>", "address:<IP address>",
-- "heavy:<user id>"), so no address or user id is stored as such. Counted by
-- placement.rate_take() as the caller, under row-level security, in its own
-- small transaction before the request runs (so a refused command still counts).
-- ---------------------------------------------------------------------------
create table if not exists placement.rate_limits (
  council_id uuid not null references placement.councils (id),
  bucket text not null check (bucket ~ '^[0-9a-f]{64}$'),
  window_start timestamptz not null,
  hits integer not null default 0 check (hits >= 0),
  primary key (council_id, bucket, window_start)
);
create index if not exists rate_limits_age on placement.rate_limits (council_id, window_start);

alter table placement.rate_limits enable row level security;
drop policy if exists own_council on placement.rate_limits;
create policy own_council on placement.rate_limits for all to placement_app
  using (council_id = placement.current_council()) with check (council_id = placement.current_council());

revoke all on placement.rate_limits from public;
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on placement.rate_limits from %I', r);
    end if;
  end loop;
end
$$;
grant select, insert, delete on placement.rate_limits to placement_app;
grant update (hits) on placement.rate_limits to placement_app;

-- Count one request against each bucket for the caller's council, in the
-- window that `at` falls in. Returns 0 if every count is within its limit,
-- else the position (1-based) of the first bucket over its limit. Returns 0
-- and counts nothing for a caller who is not an active member with two-step
-- verification (the request is refused anyway, without saying why here).
-- Windows older than an hour are removed as it goes. Caller's rights.
create or replace function placement.rate_take(buckets text[], maxes integer[], window_seconds integer, at timestamptz) returns integer
language plpgsql volatile set search_path = '' as $$
declare
  c uuid := placement.current_council();
  w timestamptz;
  n integer;
  over integer := 0;
begin
  if c is null then
    return 0;
  end if;
  if window_seconds is null or window_seconds < 1 or window_seconds > 3600
     or coalesce(array_length(buckets, 1), 0) <> coalesce(array_length(maxes, 1), 0)
     or coalesce(array_length(buckets, 1), 0) > 10 then
    raise exception 'rate_take: bad arguments' using errcode = '22023';
  end if;
  w := to_timestamp(floor(extract(epoch from at) / window_seconds) * window_seconds);
  for i in 1 .. coalesce(array_length(buckets, 1), 0) loop
    insert into placement.rate_limits as r (council_id, bucket, window_start, hits)
    values (c, encode(sha256(convert_to(buckets[i], 'UTF8')), 'hex'), w, 1)
    on conflict (council_id, bucket, window_start) do update set hits = least(r.hits + 1, 1000000)
    returning r.hits into n;
    if over = 0 and n > maxes[i] then
      over := i;
    end if;
  end loop;
  delete from placement.rate_limits where council_id = c and window_start < w - interval '1 hour';
  return over;
end
$$;
revoke all on function placement.rate_take(text[], integer[], integer, timestamptz) from public;
grant execute on function placement.rate_take(text[], integer[], integer, timestamptz) to placement_app;

-- ---------------------------------------------------------------------------
-- The daily anchor, handed back. anchor_now() does what anchor_heads() does
-- and returns each copy (council, record number, hash, time, and the address
-- the council asked its copy to go to), so the scheduled job can send it
-- outside the database. Hashes only: nothing about any household.
-- ---------------------------------------------------------------------------
alter table placement.councils add column if not exists anchor_email text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'councils_anchor_email') then
    alter table placement.councils add constraint councils_anchor_email
      check (anchor_email is null or (length(anchor_email) between 3 and 320 and anchor_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$')) not valid;
  end if;
end
$$;

create or replace function placement.anchor_now()
returns table (council_id uuid, council_name text, seq integer, row_hash text, anchored_at timestamptz, anchor_email text)
language sql volatile security definer set search_path = '' as $$
  with copied as (
    insert into placement.chain_anchors (council_id, seq, row_hash)
    select h.council_id, h.seq, h.row_hash from placement.chain_heads h
    returning chain_anchors.council_id, chain_anchors.seq, chain_anchors.row_hash, chain_anchors.anchored_at
  )
  select a.council_id, k.name, a.seq, a.row_hash, a.anchored_at, k.anchor_email
  from copied a join placement.councils k on k.id = a.council_id
  order by k.name, a.council_id
$$;
revoke all on function placement.anchor_now() from public;
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all functions in schema placement from %I', r);
    end if;
  end loop;
end
$$;
grant execute on function placement.anchor_now() to placement_anchor;

-- ---------------------------------------------------------------------------
-- Reminders and email configuration faults. A wrong key or a sending address
-- the email service will not send from is the service's set-up, not the
-- reminder: those failures are retried on every run while the reminder is
-- still due (not only five times), so reminders go out once the set-up is
-- fixed. Everything else is as in phase C.
-- ---------------------------------------------------------------------------
create or replace function placement.claim_reminder(c uuid, t text, r uuid, s text, email_on boolean) returns bigint
language sql volatile set search_path = '' as $$
  insert into placement.reminder_log as l (council_id, task_id, recipient, step, outcome, attempts, claimed_at)
  values (c, t, r, s, 'pending', 1, now())
  on conflict (council_id, task_id, recipient, step) do update
    set outcome = 'pending', attempts = least(l.attempts + 1, 100), claimed_at = now(), detail = null
    where (l.outcome = 'failed' and l.attempts < 5)
       or (l.outcome = 'failed' and l.detail in ('rejected_key', 'sender_refused') and email_on)
       or (l.outcome = 'not_sent' and l.detail = 'not_configured' and email_on)
       or (l.outcome = 'pending' and l.claimed_at < now() - interval '15 minutes')
  returning l.id
$$;
revoke all on function placement.claim_reminder(uuid, text, uuid, text, boolean) from public;
grant execute on function placement.claim_reminder(uuid, text, uuid, text, boolean) to placement_app;
