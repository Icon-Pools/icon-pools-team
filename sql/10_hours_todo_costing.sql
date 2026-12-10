-- ============================================================================
-- Icon Pools Team app: Needs a look (Hours), one To-do list + morning email,
-- and editable job costing lists.
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run again.
-- Run AFTER 02, 04, 07 and 09.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. NEEDS A LOOK
-- A check-in needs a look when it is still open after 10 hours, under 1 hour,
-- over 10 hours, runs past midnight, overlaps another of the same person's
-- check-ins, or falls on a Saturday or Sunday. Once it is approved, or fixed by
-- the office, it is marked reviewed and never shows again.
-- ---------------------------------------------------------------------------
alter table public.time_entries add column if not exists reviewed_at timestamptz;
alter table public.time_entries add column if not exists reviewed_by uuid references public.employees(id);

-- why a check-in needs a look (empty when it doesn't)
create or replace function public._review_reasons(t public.time_entries)
returns text[] language sql stable security definer
set search_path to 'public', 'extensions' as $$
  select array_remove(array[
    case when t.check_out is null and now() - t.check_in > interval '10 hours' then 'Still checked in over 10 hours' end,
    case when t.check_out is not null and t.check_out - t.check_in < interval '1 hour' then 'Under 1 hour' end,
    case when t.check_out is not null and t.check_out - t.check_in > interval '10 hours' then 'Over 10 hours' end,
    case when t.check_out is not null and (t.check_in at time zone 'America/Chicago')::date
                                      <> (t.check_out at time zone 'America/Chicago')::date then 'Runs past midnight' end,
    -- finished check-ins only: an open one is already flagged once it passes 10 hours
    case when t.check_out is not null and exists (select 1 from public.time_entries o
                       where o.employee_id = t.employee_id and o.id <> t.id and o.voided_at is null and o.check_out is not null
                         and tstzrange(o.check_in, o.check_out) && tstzrange(t.check_in, t.check_out))
         then 'Overlaps another check-in' end,
    case when extract(dow from t.check_in at time zone 'America/Chicago') in (0, 6) then 'Weekend' end
  ], null)
$$;

create or replace function public.review_list(p_token text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_admin(p_token);
  return coalesce((select jsonb_agg(public._time_json(t) || jsonb_build_object('reasons', to_jsonb(r)) order by t.check_in)
    from public.time_entries t, lateral (select public._review_reasons(t) r) x
   where t.voided_at is null and t.reviewed_at is null and cardinality(r) > 0), '[]'::jsonb);
end $$;

create or replace function public.review_count(p_token text)
returns integer language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_admin(p_token);
  return (select count(*) from public.time_entries t
           where t.voided_at is null and t.reviewed_at is null and cardinality(public._review_reasons(t)) > 0);
end $$;

-- "Approve": the entry is fine as it is
create or replace function public.time_review_approve(p_token text, p_id uuid)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  me public.employees := public._require_admin(p_token);
  t  public.time_entries;
begin
  select * into t from public.time_entries where id = p_id for update;
  if not found or t.voided_at is not null then raise exception 'That entry was removed. Refresh and try again.'; end if;
  if t.reviewed_at is null then
    update public.time_entries set reviewed_at = now(), reviewed_by = me.id where id = t.id;
    insert into public.time_entry_log (entry_id, action, by_id, note)
    values (t.id, 'approved', me.id, 'Approved as is: ' || array_to_string(public._review_reasons(t), ', '));
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- a fix or removal by the office also counts as reviewed (the entry drops off the list)
create or replace function public._review_on_change()
returns trigger language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare t public.time_entries;
begin
  select * into t from public.time_entries where id = new.entry_id;
  if t.id is null or t.reviewed_at is not null then return new; end if;
  if new.action in ('fixed', 'voided')
     or (new.by_id is distinct from t.employee_id
         and new.action not in ('approved', 'cost_task', 'check_in', 'check_out', 'check_out_by_hand')) then
    update public.time_entries set reviewed_at = new.at, reviewed_by = new.by_id where id = t.id;
  end if;
  return new;
end $$;
drop trigger if exists review_on_change on public.time_entry_log;
create trigger review_on_change after insert on public.time_entry_log
  for each row execute function public._review_on_change();

-- ---------------------------------------------------------------------------
-- 2. TO-DO LIST + MORNING EMAIL
-- Due dates come from the Production Board's schedule, which runs in the app.
-- When an Owner or Administrator has the board open, the app saves the current
-- to-do list here; the Google Apps Script reads it each morning for the email.
-- ---------------------------------------------------------------------------
create table if not exists public.todo_digest (
  id        int primary key default 1 check (id = 1),
  data      jsonb not null,
  saved_at  timestamptz not null default now(),
  saved_by  uuid references public.employees(id)
);
alter table public.todo_digest enable row level security;
revoke all on public.todo_digest from anon, authenticated;

create or replace function public.todo_digest_save(p_token text, p_items jsonb)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare me public.employees := public._require_admin(p_token);
begin
  if jsonb_typeof(p_items) <> 'array' then raise exception 'Bad data.'; end if;
  insert into public.todo_digest (id, data, saved_at, saved_by) values (1, p_items, now(), me.id)
  on conflict (id) do update set data = excluded.data, saved_at = excluded.saved_at, saved_by = excluded.saved_by;
  return jsonb_build_object('ok', true);
end $$;

-- for the Google Apps Script: uses the same secret word as the note emails
create or replace function public.todo_digest_get(p_secret text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare d public.todo_digest;
begin
  if p_secret is null or p_secret is distinct from (select value from public.app_settings where key = 'note_email_secret')
     or p_secret like 'PASTE_%' then
    raise exception 'Not allowed.';
  end if;
  select * into d from public.todo_digest where id = 1;
  return jsonb_build_object('saved_at', d.saved_at, 'items', coalesce(d.data, '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- 3. JOB COSTING LISTS (Admin tab)
-- The workbook's TASK LIST and job names, editable by Owners and Administrators.
-- Retired items leave the dropdowns but stay on entries that already used them.
-- Each workbook job can be linked to a pool in the app.
-- ---------------------------------------------------------------------------
create table if not exists public.cost_tasks (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  applies_to  text not null default 'Both' check (applies_to in ('Both', 'Poly', 'Gunite')),
  sort        int not null default 0,
  retired     boolean not null default false
);
create table if not exists public.cost_jobs (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  pool_type   text not null default 'Poly' check (pool_type in ('Poly', 'Gunite')),
  app_job_id  text unique,                 -- the linked pool on the Production Board
  sort        int not null default 0,
  retired     boolean not null default false
);
alter table public.cost_tasks enable row level security;
alter table public.cost_jobs  enable row level security;
revoke all on public.cost_tasks, public.cost_jobs from anon, authenticated;

-- starting lists, only when empty: the 52 tasks the app used, and the app's pools
insert into public.cost_tasks (name, applies_to, sort)
select n, a, o from unnest(
 array['Design/Permitting','Layout','Excavation','Pool Kit','Walls','Plumbing','Plumbing Inspection/Pressure Test','Backfill','Safety/Silt Fencing','Bonding','Conduit','Coping','Strip Forms (Coping)','Pool Deck','Strip Forms (Deck)','Concrete Pump','Pump','Filter','Sanitization System','Plumb Equipment Pad','Water Features','Rock/Gravel','Rebar','Lighting','Cover / Auto Cover','Pool Heater','Gas Supply Line','Water Supply','Automation','Electrician','Rental Equipment','Equipment Hauling/Transfer','Hauling','Clean Up','Caulk','Startup Chemicals','Build Gift','Miscellaneous','Collar','Liner Track','Bottom','Liner','WL Tile/Skimmer Throats','Grout','Waterproofing','Plaster Prep','Plaster','Punch List / Warranty','Shop / Lot','Weather / Standby','Service / Repair','Other'],
 array['Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Both','Poly','Poly','Poly','Poly','Gunite','Gunite','Gunite','Gunite','Gunite','Both','Both','Both','Both','Both']
) with ordinality v(n, a, o)
where not exists (select 1 from public.cost_tasks);

insert into public.cost_jobs (name, pool_type, app_job_id, sort)
select distinct on (lower(btrim(d.data->>'name')))
       btrim(d.data->>'name'), case when d.data->>'type' = 'gunite' then 'Gunite' else 'Poly' end,
       substr(d.path, 6), 0
  from public.board_docs d
 where d.path like 'jobs/%' and d.data->>'type' in ('vinyl', 'gunite', 'renovation')
   and coalesce(d.data->>'status', '') <> 'archived' and coalesce(btrim(d.data->>'name'), '') <> ''
   and not exists (select 1 from public.cost_jobs)
 order by lower(btrim(d.data->>'name'));
update public.cost_jobs j set sort = s.n
  from (select id, row_number() over (order by lower(name)) n from public.cost_jobs) s
 where s.id = j.id and j.sort = 0;

create or replace function public.cost_lists(p_token text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_admin(p_token);
  return jsonb_build_object(
    'tasks', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'applies_to', applies_to, 'retired', retired)
                         order by sort, lower(name)) from public.cost_tasks), '[]'::jsonb),
    'jobs',  coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'pool_type', pool_type,
                         'app_job_id', app_job_id, 'retired', retired) order by sort, lower(name)) from public.cost_jobs), '[]'::jsonb),
    'pools', coalesce((select jsonb_agg(jsonb_build_object('id', substr(path, 6), 'name', data->>'name', 'type', data->>'type')
                         order by lower(data->>'name')) from public.board_docs
                        where path like 'jobs/%' and data->>'type' in ('vinyl', 'gunite', 'renovation')
                          and coalesce(data->>'status', '') <> 'archived'), '[]'::jsonb));
end $$;

-- add (p_id null) or change a task; a rename also updates check-ins already given the old name
create or replace function public.cost_task_save(p_token text, p_id uuid, p_name text, p_applies_to text, p_retired boolean)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  v text := btrim(coalesce(p_name, ''));
  old public.cost_tasks;
begin
  perform public._require_admin(p_token);
  if v = '' then raise exception 'Type the task name.'; end if;
  if length(v) > 80 then raise exception 'Keep the name under 80 characters.'; end if;
  if coalesce(p_applies_to, '') not in ('Both', 'Poly', 'Gunite') then raise exception 'Pick Both, Poly or Gunite.'; end if;
  if exists (select 1 from public.cost_tasks where lower(name) = lower(v) and id is distinct from p_id) then
    raise exception 'There is already a task called %.', v;
  end if;
  if p_id is null then
    insert into public.cost_tasks (name, applies_to, sort, retired)
    values (v, p_applies_to, coalesce((select max(sort) from public.cost_tasks), 0) + 1, false);
  else
    select * into old from public.cost_tasks where id = p_id for update;
    if not found then raise exception 'That task was not found.'; end if;
    update public.cost_tasks set name = v, applies_to = p_applies_to, retired = coalesce(p_retired, retired) where id = p_id;
    if old.name <> v then update public.time_entries set cost_task = v where cost_task = old.name; end if;
  end if;
  return public.cost_lists(p_token);
end $$;

-- add (p_id null) or change a workbook job; a pool can be linked to only one job
create or replace function public.cost_job_save(p_token text, p_id uuid, p_name text, p_pool_type text,
                                                p_app_job_id text, p_retired boolean)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  v text := btrim(coalesce(p_name, ''));
  l text := nullif(btrim(coalesce(p_app_job_id, '')), '');
begin
  perform public._require_admin(p_token);
  if v = '' then raise exception 'Type the job name.'; end if;
  if length(v) > 80 then raise exception 'Keep the name under 80 characters.'; end if;
  if coalesce(p_pool_type, '') not in ('Poly', 'Gunite') then raise exception 'Pick Poly or Gunite.'; end if;
  if exists (select 1 from public.cost_jobs where lower(name) = lower(v) and id is distinct from p_id) then
    raise exception 'There is already a job called %.', v;
  end if;
  if l is not null then update public.cost_jobs set app_job_id = null where app_job_id = l and id is distinct from p_id; end if;
  if p_id is null then
    insert into public.cost_jobs (name, pool_type, app_job_id, sort)
    values (v, p_pool_type, l, coalesce((select max(sort) from public.cost_jobs), 0) + 1);
  else
    update public.cost_jobs set name = v, pool_type = p_pool_type, app_job_id = l,
           retired = coalesce(p_retired, retired) where id = p_id;
    if not found then raise exception 'That job was not found.'; end if;
  end if;
  return public.cost_lists(p_token);
end $$;

-- move a task or job up (-1) or down (+1)
create or replace function public.cost_list_move(p_token text, p_kind text, p_id uuid, p_dir int)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_admin(p_token);
  if p_kind = 'task' then
    with o as (select id, row_number() over (order by sort, lower(name)) * 2 n from public.cost_tasks)
    update public.cost_tasks t set sort = o.n + case when t.id = p_id then p_dir * 3 else 0 end from o where o.id = t.id;
    with o as (select id, row_number() over (order by sort, lower(name)) n from public.cost_tasks)
    update public.cost_tasks t set sort = o.n from o where o.id = t.id;
  elsif p_kind = 'job' then
    with o as (select id, row_number() over (order by sort, lower(name)) * 2 n from public.cost_jobs)
    update public.cost_jobs t set sort = o.n + case when t.id = p_id then p_dir * 3 else 0 end from o where o.id = t.id;
    with o as (select id, row_number() over (order by sort, lower(name)) n from public.cost_jobs)
    update public.cost_jobs t set sort = o.n from o where o.id = t.id;
  else raise exception 'Unknown list.';
  end if;
  return public.cost_lists(p_token);
end $$;

revoke execute on function public._review_reasons(public.time_entries), public._review_on_change()
  from public, anon, authenticated;
grant execute on function public.review_list(text), public.review_count(text), public.time_review_approve(text, uuid),
  public.todo_digest_save(text, jsonb), public.todo_digest_get(text),
  public.cost_lists(text), public.cost_task_save(text, uuid, text, text, boolean),
  public.cost_job_save(text, uuid, text, text, text, boolean), public.cost_list_move(text, text, uuid, int)
  to anon, authenticated;

notify pgrst, 'reload schema';
