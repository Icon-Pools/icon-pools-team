-- ============================================================================
-- Icon Pools Team app: crew task checklists for each pool
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run again.
-- Run AFTER 02_construction.sql.
--
-- * Step checks: the crew checks off a schedule step when it is completely done.
--   A check does NOT change the schedule by itself: the office sees it on the
--   Production Board and "Approve and save" moves the dates.
-- * Extra tasks: small to-dos anyone in Construction adds to a pool.
-- * Everything records who did it and when; removed tasks are kept, not erased.
-- ============================================================================

create table if not exists public.step_checks (
  job_id  text not null,
  task    text not null,
  done    boolean not null,
  by_id   uuid references public.employees(id),
  at      timestamptz not null default clock_timestamp(),
  primary key (job_id, task)
);
create table if not exists public.step_check_log (
  id      bigint generated always as identity primary key,
  job_id  text not null,
  task    text not null,
  done    boolean not null,
  by_id   uuid references public.employees(id),
  at      timestamptz not null default clock_timestamp()
);
create index if not exists step_check_log_job on public.step_check_log(job_id, at);

create table if not exists public.job_tasks (
  id          uuid primary key default gen_random_uuid(),
  job_id      text not null,
  title       text not null,
  created_by  uuid not null references public.employees(id),
  created_at  timestamptz not null default now(),
  done_at     timestamptz,
  done_by     uuid references public.employees(id),
  removed_at  timestamptz,
  removed_by  uuid references public.employees(id)
);
create index if not exists job_tasks_job on public.job_tasks(job_id, created_at);
create table if not exists public.job_task_log (
  id       bigint generated always as identity primary key,
  task_id  uuid not null references public.job_tasks(id),
  action   text not null,                 -- added, checked, unchecked, removed
  by_id    uuid references public.employees(id),
  at       timestamptz not null default now(),
  title    text
);

alter table public.step_checks    enable row level security;
alter table public.step_check_log enable row level security;
alter table public.job_tasks      enable row level security;
alter table public.job_task_log   enable row level security;
revoke all on public.step_checks, public.step_check_log, public.job_tasks, public.job_task_log
  from anon, authenticated;

-- the board notices crew checks the same way it notices saved schedule changes
create or replace function public._board_version()
returns text language sql stable security definer
set search_path to 'public', 'extensions' as $$
  select coalesce(max(updated_at)::text, '') || ':' || count(*)::text
         || ':' || coalesce((select max(at)::text from public.step_checks), '')
    from public.board_docs
$$;

create or replace function public._emp_name(p_id uuid)
returns text language sql stable security definer
set search_path to 'public', 'extensions' as $$
  select name from public.employees where id = p_id
$$;

-- one pool's checklist: step checks and extra tasks
create or replace function public.tasks_get(p_token text, p_job_id text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_employee(p_token);
  return jsonb_build_object(
    'checks', coalesce((select jsonb_agg(jsonb_build_object('task', c.task, 'done', c.done,
                 'by', public._emp_name(c.by_id), 'at', c.at))
               from public.step_checks c where c.job_id = p_job_id), '[]'::jsonb),
    'extras', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title,
                 'added_by', public._emp_name(t.created_by), 'added_at', t.created_at,
                 'done_at', t.done_at, 'done_by', public._emp_name(t.done_by)) order by t.created_at)
               from public.job_tasks t where t.job_id = p_job_id and t.removed_at is null), '[]'::jsonb));
end $$;

-- every pool's step checks (the office board folds them into the schedule for approval)
create or replace function public.tasks_all_checks(p_token text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_employee(p_token);
  return coalesce((select jsonb_agg(jsonb_build_object('job_id', c.job_id, 'task', c.task, 'done', c.done,
            'by', public._emp_name(c.by_id), 'at', c.at)) from public.step_checks c), '[]'::jsonb);
end $$;

create or replace function public.step_check(p_token text, p_job_id text, p_task text, p_done boolean)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare me public.employees := public._require_crew(p_token);
begin
  if public._job_name(p_job_id) is null then raise exception 'That pool is not on the schedule any more.'; end if;
  if btrim(coalesce(p_task, '')) = '' then raise exception 'Pick a step.'; end if;
  insert into public.step_checks (job_id, task, done, by_id, at)
  values (p_job_id, p_task, p_done, me.id, clock_timestamp())
  on conflict (job_id, task) do update set done = excluded.done, by_id = excluded.by_id, at = excluded.at;
  insert into public.step_check_log (job_id, task, done, by_id) values (p_job_id, p_task, p_done, me.id);
  return public.tasks_get(p_token, p_job_id);
end $$;

create or replace function public.extra_add(p_token text, p_job_id text, p_title text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  me public.employees := public._require_crew(p_token);
  v  text := btrim(coalesce(p_title, ''));
  t  public.job_tasks;
begin
  if v = '' then raise exception 'Type the task first.'; end if;
  if length(v) > 200 then raise exception 'Keep a task under 200 characters.'; end if;
  if public._job_name(p_job_id) is null then raise exception 'That pool is not on the schedule any more.'; end if;
  insert into public.job_tasks (job_id, title, created_by) values (p_job_id, v, me.id) returning * into t;
  insert into public.job_task_log (task_id, action, by_id, title) values (t.id, 'added', me.id, v);
  return public.tasks_get(p_token, p_job_id);
end $$;

create or replace function public.extra_set(p_token text, p_id uuid, p_done boolean)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  me public.employees := public._require_crew(p_token);
  t  public.job_tasks;
begin
  select * into t from public.job_tasks where id = p_id and removed_at is null for update;
  if not found then raise exception 'That task was removed. Refresh and try again.'; end if;
  update public.job_tasks set done_at = case when p_done then now() end, done_by = case when p_done then me.id end
   where id = t.id;
  insert into public.job_task_log (task_id, action, by_id, title)
  values (t.id, case when p_done then 'checked' else 'unchecked' end, me.id, t.title);
  return public.tasks_get(p_token, t.job_id);
end $$;

create or replace function public.extra_remove(p_token text, p_id uuid)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  me public.employees := public._require_crew(p_token);
  t  public.job_tasks;
begin
  select * into t from public.job_tasks where id = p_id and removed_at is null for update;
  if not found then raise exception 'That task was already removed.'; end if;
  update public.job_tasks set removed_at = now(), removed_by = me.id where id = t.id;
  insert into public.job_task_log (task_id, action, by_id, title) values (t.id, 'removed', me.id, t.title);
  return public.tasks_get(p_token, t.job_id);
end $$;

-- who did what on a pool's checklist, newest first
create or replace function public.tasks_history(p_token text, p_job_id text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_crew(p_token);
  return coalesce((select jsonb_agg(x order by x->>'at' desc) from (
      select jsonb_build_object('what', l.task, 'action', case when l.done then 'checked' else 'unchecked' end,
               'by', public._emp_name(l.by_id), 'at', l.at) x
        from public.step_check_log l where l.job_id = p_job_id
      union all
      select jsonb_build_object('what', l.title, 'action', l.action, 'extra', true,
               'by', public._emp_name(l.by_id), 'at', l.at)
        from public.job_task_log l join public.job_tasks t on t.id = l.task_id where t.job_id = p_job_id
    ) s limit 300), '[]'::jsonb);
end $$;

revoke execute on function public._emp_name(uuid) from public, anon, authenticated;
grant execute on function public.tasks_get(text, text), public.tasks_all_checks(text),
  public.step_check(text, text, text, boolean), public.extra_add(text, text, text),
  public.extra_set(text, uuid, boolean), public.extra_remove(text, uuid),
  public.tasks_history(text, text) to anon, authenticated;

notify pgrst, 'reload schema';
