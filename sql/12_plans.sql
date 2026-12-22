-- ============================================================================
-- Icon Pools Team app: plans for each pool
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run again.
-- Run AFTER 11_receipts.sql, and update the receipt-photo server function with the
-- new version of supabase/receipt-photo.ts (it now also handles plan pages).
--
-- Owners and Administrators upload plan pages (phone photos, or PDFs that the app
-- turns into one shrunk image per page). Construction Crew, Office Staff, Owners and
-- Administrators can view them, pool by pool.
-- ============================================================================

insert into storage.buckets (id, name, public)
values ('plans', 'plans', false)
on conflict (id) do nothing;

create table if not exists public.job_plans (
  id           uuid primary key default gen_random_uuid(),
  job_id       text not null,                 -- the pool on the Production Board
  photo_path   text not null unique,
  title        text,
  sort         int not null default 0,
  source_name  text,                          -- the PDF or photo it came from, e.g. "Updike plans.pdf (page 2 of 5)"
  uploaded_by  uuid not null references public.employees(id),
  uploaded_at  timestamptz not null default now()
);
create index if not exists job_plans_job on public.job_plans(job_id, sort);
alter table public.job_plans enable row level security;
revoke all on public.job_plans from anon, authenticated;

create or replace function public._require_plan_viewer(p_token text)
returns public.employees language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare e public.employees := public._require_employee(p_token);
begin
  if not (e.roles && array['Owner','Administrator','Construction Crew','Office Staff']::text[]) then
    raise exception 'Plans are for the construction crew, Office Staff, Owners and Administrators.';
  end if;
  return e;
end $$;

-- pools to pick from, with how many plan pages each has
create or replace function public.plan_pools(p_token text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_plan_viewer(p_token);
  return coalesce((select jsonb_agg(jsonb_build_object('id', substr(d.path, 6), 'name', d.data->>'name', 'type', d.data->>'type',
           'pages', (select count(*) from public.job_plans p where p.job_id = substr(d.path, 6)))
           order by lower(d.data->>'name'))
    from public.board_docs d
   where d.path like 'jobs/%' and d.data->>'type' in ('vinyl', 'gunite', 'renovation')
     and coalesce(d.data->>'status', '') <> 'archived' and coalesce(btrim(d.data->>'name'), '') <> ''), '[]'::jsonb);
end $$;

create or replace function public.plan_list(p_token text, p_job_id text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_plan_viewer(p_token);
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'photo_path', p.photo_path, 'title', p.title,
           'source_name', p.source_name, 'uploaded_by', (select name from public.employees where id = p.uploaded_by),
           'uploaded_at', p.uploaded_at) order by p.sort, p.uploaded_at)
    from public.job_plans p where p.job_id = p_job_id), '[]'::jsonb);
end $$;

-- called by the server function once the page image is stored
create or replace function public.plan_create(p_token text, p_job_id text, p_path text, p_title text, p_source_name text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare me public.employees := public._require_admin(p_token);
begin
  if coalesce(p_path, '') !~ '^[0-9a-f-]{36}\.jpg$' then raise exception 'Bad photo.'; end if;
  if public._job_name(p_job_id) is null then raise exception 'That pool is not on the schedule any more.'; end if;
  insert into public.job_plans (job_id, photo_path, title, sort, source_name, uploaded_by)
  values (p_job_id, p_path, nullif(left(btrim(coalesce(p_title, '')), 100), ''),
          coalesce((select max(sort) from public.job_plans where job_id = p_job_id), 0) + 1,
          nullif(left(btrim(coalesce(p_source_name, '')), 200), ''), me.id);
  return jsonb_build_object('ok', true);
end $$;

-- remove a page for good; returns the image's path so the server function deletes the file too
create or replace function public.plan_delete(p_token text, p_id uuid)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  me public.employees := public._require_admin(p_token);
  v  text;
begin
  delete from public.job_plans where id = p_id returning photo_path into v;
  if v is null then raise exception 'That page was already removed.'; end if;
  return jsonb_build_object('ok', true, 'photo_path', v);
end $$;

create or replace function public.plan_title(p_token text, p_id uuid, p_title text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_admin(p_token);
  update public.job_plans set title = nullif(left(btrim(coalesce(p_title, '')), 100), '') where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

-- move a page earlier (-1) or later (+1) within its pool
create or replace function public.plan_move(p_token text, p_id uuid, p_dir int)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare j text;
begin
  perform public._require_admin(p_token);
  select job_id into j from public.job_plans where id = p_id;
  if j is null then raise exception 'That page was removed.'; end if;
  with o as (select id, row_number() over (order by sort, uploaded_at) * 2 n from public.job_plans where job_id = j)
  update public.job_plans t set sort = o.n + case when t.id = p_id then p_dir * 3 else 0 end from o where o.id = t.id;
  with o as (select id, row_number() over (order by sort, uploaded_at) n from public.job_plans where job_id = j)
  update public.job_plans t set sort = o.n from o where o.id = t.id;
  return jsonb_build_object('ok', true);
end $$;

-- for the server function: may this person view plan pages?
create or replace function public.plan_can_view(p_token text)
returns boolean language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_plan_viewer(p_token);
  return true;
end $$;

revoke execute on function public._require_plan_viewer(text) from public, anon, authenticated;
grant execute on function public.plan_pools(text), public.plan_list(text, text),
  public.plan_create(text, text, text, text, text), public.plan_delete(text, uuid),
  public.plan_title(text, uuid, text), public.plan_move(text, uuid, int), public.plan_can_view(text)
  to anon, authenticated;

notify pgrst, 'reload schema';
