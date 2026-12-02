-- ============================================================================
-- Icon Pools Team app: "Import to job costing" (Owners only)
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run again.
-- Run AFTER 02_construction.sql and 04_work_done.sql.
--
-- * Saves the job costing task an Owner picks for each check-in, so a week can
--   be finished later and nothing has to be picked twice.
-- * Marks a week "imported" once its rows are pasted into the ENTRY LOG of the
--   Hours Tracking and Job Costing workbook, so it isn't pasted twice.
-- * Every task pick is recorded in the check-in's history.
-- ============================================================================

alter table public.time_entries add column if not exists cost_task text;

create table if not exists public.costing_weeks (
  week_start   date primary key,          -- the Monday
  imported_at  timestamptz,
  imported_by  uuid references public.employees(id)
);
alter table public.costing_weeks enable row level security;
revoke all on public.costing_weeks from anon, authenticated;

create or replace function public._require_owner(p_token text)
returns public.employees language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare e public.employees := public._require_employee(p_token);
begin
  if not ('Owner' = any(e.roles)) then raise exception 'Only Owners can do that.'; end if;
  return e;
end $$;

-- one week of check-ins, one line each, with the task picked so far
create or replace function public.cost_week(p_token text, p_from timestamptz, p_to timestamptz, p_week date)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare w public.costing_weeks;
begin
  perform public._require_owner(p_token);
  select * into w from public.costing_weeks where week_start = p_week;
  return jsonb_build_object(
    'imported_at', w.imported_at,
    'imported_by', (select name from public.employees where id = w.imported_by),
    'entries', coalesce((select jsonb_agg(jsonb_build_object(
        'id', t.id, 'employee', (select name from public.employees where id = t.employee_id),
        'job_id', t.job_id, 'job', coalesce(public._job_name(t.job_id), t.job_name),
        'job_type', (select data->>'type' from public.board_docs where path = 'jobs/' || t.job_id),
        'check_in', t.check_in, 'check_out', t.check_out, 'work', t.work_done,
        'task', t.cost_task) order by t.check_in)
      from public.time_entries t
     where t.voided_at is null and t.check_in >= p_from and t.check_in < p_to), '[]'::jsonb));
end $$;

create or replace function public.cost_set(p_token text, p_id uuid, p_task text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  me public.employees := public._require_owner(p_token);
  t  public.time_entries;
  v  text := nullif(btrim(coalesce(p_task, '')), '');
begin
  if v is not null and length(v) > 80 then raise exception 'That task name is too long.'; end if;
  select * into t from public.time_entries where id = p_id for update;
  if not found or t.voided_at is not null then raise exception 'That check-in was removed. Refresh and try again.'; end if;
  if t.cost_task is not distinct from v then return jsonb_build_object('ok', true); end if;
  update public.time_entries set cost_task = v where id = t.id;
  insert into public.time_entry_log (entry_id, action, by_id, note)
  values (t.id, 'cost_task', me.id, coalesce('Job costing task: ' || v, 'Job costing task cleared'));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.cost_mark(p_token text, p_week date, p_imported boolean)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare me public.employees := public._require_owner(p_token);
begin
  insert into public.costing_weeks (week_start, imported_at, imported_by)
  values (p_week, case when p_imported then now() end, case when p_imported then me.id end)
  on conflict (week_start) do update set imported_at = excluded.imported_at, imported_by = excluded.imported_by;
  return jsonb_build_object('ok', true);
end $$;

grant execute on function public.cost_week(text, timestamptz, timestamptz, date),
  public.cost_set(text, uuid, text), public.cost_mark(text, date, boolean) to anon, authenticated;

notify pgrst, 'reload schema';
