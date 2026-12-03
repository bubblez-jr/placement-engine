-- Placement Engine, phase C.1: email reminders.
--
-- reminder_log (created empty in phase B) becomes the log of every reminder:
-- one row per council, task, recipient and level, claimed before it is sent so
-- that no reminder is ever sent twice, even by two runs at once.
--
-- The scheduled job runs as placement_reminder, which has no table privileges
-- at all: only these security-definer functions. The after-commit path of a
-- command runs as the caller (placement_app, row-level security).
--
-- Idempotent: safe to run again, and on a database at the phase B state (the
-- checks are NOT VALID, so a row written before them never stops the migration;
-- nothing wrote to the table in phase B).

alter table placement.reminder_log add column if not exists attempts integer not null default 0;
alter table placement.reminder_log add column if not exists detail text;
alter table placement.reminder_log add column if not exists claimed_at timestamptz;
alter table placement.reminder_log add column if not exists sent_at timestamptz;
alter table placement.reminder_log add column if not exists provider_id text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'reminder_log_outcome') then
    alter table placement.reminder_log add constraint reminder_log_outcome check (outcome in ('pending', 'sent', 'failed', 'not_sent')) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reminder_log_step') then
    alter table placement.reminder_log add constraint reminder_log_step check (step in ('due_soon', 'overdue', 'escalated')) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reminder_log_sizes') then
    alter table placement.reminder_log add constraint reminder_log_sizes
      check (length(task_id) <= 300 and coalesce(length(detail), 0) <= 100 and coalesce(length(provider_id), 0) <= 100 and attempts between 0 and 100) not valid;
  end if;
end
$$;
create unique index if not exists reminder_log_once on placement.reminder_log (council_id, task_id, recipient, step);
create index if not exists reminder_log_recipient on placement.reminder_log (council_id, recipient, at desc);

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'placement_reminder') then
    create role placement_reminder nologin noinherit;
  end if;
end
$$;
grant placement_reminder to placement_api;
grant usage on schema placement to placement_reminder;

-- Claim one reminder: a new row, or one that may be tried again (failed, under
-- five attempts; not sent because email was off, now that it is on; claimed
-- over 15 minutes ago and never recorded). Returns the row id, or nothing if
-- someone else holds it or it was already sent. Runs with the caller's rights.
create or replace function placement.claim_reminder(c uuid, t text, r uuid, s text, email_on boolean) returns bigint
language sql volatile set search_path = '' as $$
  insert into placement.reminder_log as l (council_id, task_id, recipient, step, outcome, attempts, claimed_at)
  values (c, t, r, s, 'pending', 1, now())
  on conflict (council_id, task_id, recipient, step) do update
    set outcome = 'pending', attempts = l.attempts + 1, claimed_at = now(), detail = null
    where (l.outcome = 'failed' and l.attempts < 5)
       or (l.outcome = 'not_sent' and l.detail = 'not_configured' and email_on)
       or (l.outcome = 'pending' and l.claimed_at < now() - interval '15 minutes')
  returning l.id
$$;

-- Record what happened to a claimed reminder. Only a pending row changes.
create or replace function placement.record_reminder(c uuid, i bigint, o text, d text, p text) returns void
language sql volatile set search_path = '' as $$
  update placement.reminder_log
     set outcome = o, detail = d, provider_id = p, sent_at = case when o = 'sent' then now() else sent_at end
   where council_id = c and id = i and outcome = 'pending' and o in ('sent', 'failed', 'not_sent')
$$;

-- The scheduled job's four functions (owner's rights, for placement_reminder only).
create or replace function placement.reminder_councils() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select id from placement.councils order by id
$$;

-- What the job needs to work out one council's tasks and who to email: the
-- council's name, policy versions, inventory and chain, and its active
-- members' names, roles and email addresses. Nothing else.
create or replace function placement.reminder_council(c uuid) returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'id', k.id,
    'name', k.name,
    'synthetic', k.synthetic,
    'activePolicyVersion', k.active_policy_version,
    'propertiesVersion', k.properties_version,
    'createdAt', k.created_at,
    'rulesets', coalesce((select json_agg(v.body order by v.ord) from placement.policy_versions v where v.council_id = k.id), '[]'::json),
    'properties', coalesce((select json_agg(p.body::text order by p.id) from placement.properties p where p.council_id = k.id), '[]'::json),
    'chain', coalesce((select json_agg(json_build_object('seq', r.seq, 'prevHash', r.prev_hash, 'rowHash', r.row_hash, 'payload', r.payload) order by r.seq)
                       from placement.chain_records r where r.council_id = k.id), '[]'::json),
    'members', coalesce((select json_agg(json_build_object('userId', m.user_id, 'name', m.name, 'role', m.role, 'team', m.team, 'email', m.email) order by m.name, m.user_id)
                         from placement.members m where m.council_id = k.id and m.active), '[]'::json)
  )
  from placement.councils k where k.id = c
$$;

-- Claim for the job: only for an active member of that council.
create or replace function placement.job_claim_reminder(c uuid, t text, r uuid, s text, email_on boolean) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not exists (select 1 from placement.members m where m.user_id = r and m.council_id = c and m.active) then
    return null;
  end if;
  return placement.claim_reminder(c, t, r, s, email_on);
end
$$;

create or replace function placement.job_record_reminder(c uuid, i bigint, o text, d text, p text) returns void
language sql volatile security definer set search_path = '' as $$
  select placement.record_reminder(c, i, o, d, p)
$$;

revoke all on function placement.claim_reminder(uuid, text, uuid, text, boolean) from public;
revoke all on function placement.record_reminder(uuid, bigint, text, text, text) from public;
revoke all on function placement.reminder_councils() from public;
revoke all on function placement.reminder_council(uuid) from public;
revoke all on function placement.job_claim_reminder(uuid, text, uuid, text, boolean) from public;
revoke all on function placement.job_record_reminder(uuid, bigint, text, text, text) from public;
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

-- The caller's path: claim and record its own council's reminders, under row-level security.
grant execute on function placement.claim_reminder(uuid, text, uuid, text, boolean) to placement_app;
grant execute on function placement.record_reminder(uuid, bigint, text, text, text) to placement_app;
grant insert (council_id, task_id, recipient, step, outcome, attempts, claimed_at) on placement.reminder_log to placement_app;
grant update (outcome, attempts, claimed_at, detail, sent_at, provider_id) on placement.reminder_log to placement_app;

-- The job: these four, nothing else.
grant execute on function placement.reminder_councils() to placement_reminder;
grant execute on function placement.reminder_council(uuid) to placement_reminder;
grant execute on function placement.job_claim_reminder(uuid, text, uuid, text, boolean) to placement_reminder;
grant execute on function placement.job_record_reminder(uuid, bigint, text, text, text) to placement_reminder;
