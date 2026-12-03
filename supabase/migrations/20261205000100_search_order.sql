-- Placement Engine, response sizes: an insertion order for searches, so the
-- browser can ask for "the searches after the last one I hold" instead of
-- being sent every recent search on every refresh.
--
-- `ord` is a per-council counter (1, 2, 3, ...), set by the insert trigger
-- below from the council's own rows, never by the caller. Searches are only
-- inserted under the council lock (the search command is a write route), so
-- the order of `ord` is the order the searches were committed in; the unique
-- index is a second barrier. Per council, not a global sequence: a global
-- number handed to the browser would tell one council how many searches the
-- others ran.
--
-- Idempotent: safe to run again, and on a database at the phase D state.
-- No new table; `searches` keeps its row-level security and grants.

alter table placement.searches add column if not exists ord bigint;

-- Rows from before this migration: numbered per council in the order they were made.
update placement.searches s
   set ord = n.o
  from (
    select council_id, id,
           coalesce((select max(x.ord) from placement.searches x where x.council_id = y.council_id), 0)
             + row_number() over (partition by council_id order by created_at, id) as o
      from placement.searches y
     where ord is null
  ) n
 where s.council_id = n.council_id and s.id = n.id and s.ord is null;

alter table placement.searches alter column ord set not null;
create unique index if not exists searches_ord on placement.searches (council_id, ord);

-- Set on every insert from the council's own rows (as the caller, under row-level security), whatever the insert said.
create or replace function placement.search_ord() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.ord := coalesce((select max(s.ord) from placement.searches s where s.council_id = new.council_id), 0) + 1;
  return new;
end
$$;
revoke all on function placement.search_ord() from public;
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on function placement.search_ord() from %I', r);
    end if;
  end loop;
end
$$;

drop trigger if exists searches_ord on placement.searches;
create trigger searches_ord before insert on placement.searches for each row execute function placement.search_ord();
