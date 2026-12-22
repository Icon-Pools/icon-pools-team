-- ============================================================================
-- Icon Pools Team app: receipts
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run again.
-- Run AFTER 10_hours_todo_costing.sql. Also add the receipt-photo server function
-- (supabase/receipt-photo.ts); photos go through it, into private storage.
--
-- Flow: crew, Office Staff, Owners or Admins upload a photo (+ optional note)
--   -> "Tonya" step: Delete (gone for good) or Approve
--   -> "Spencer" step: report month, date and one or more lines
--      (item, cost, expense category, job, job costing category, Materials/Sub Labor)
--   -> done: rows for the EXPENSE LOG of the expense workbook, and the archive.
-- Backdated receipts can be bulk uploaded by Owners/Admins straight to the Spencer step.
-- ============================================================================

-- ---------- private photo storage ----------
insert into storage.buckets (id, name, public)
values ('receipts', 'receipts', false)
on conflict (id) do nothing;

-- ---------- the owner's expense categories (editable in Admin > Lists) ----------
create table if not exists public.expense_categories (
  id       uuid primary key default gen_random_uuid(),
  name     text not null unique,
  sort     int not null default 0,
  retired  boolean not null default false
);
alter table public.expense_categories enable row level security;
revoke all on public.expense_categories from anon, authenticated;
insert into public.expense_categories (name, sort)
select n, o from unnest(array['Other','Supply House','Summit','Concrete','Equipment Purchased','Tools Purchased',
  'Equipment and Tool Repair','Rock','Electrical','Spider Ties','Fuel','Spencer-Marketing']) with ordinality v(n, o)
where not exists (select 1 from public.expense_categories);

-- ---------- receipts ----------
create sequence if not exists public.receipt_number_seq start 1;
create table if not exists public.receipts (
  id            uuid primary key default gen_random_uuid(),
  number        int not null default nextval('public.receipt_number_seq') unique,   -- R-0001 in the app
  photo_path    text not null,
  note          text,
  bulk          boolean not null default false,
  stage         text not null default 'tonya' check (stage in ('tonya', 'spencer', 'done')),
  uploaded_by   uuid not null references public.employees(id),
  uploaded_at   timestamptz not null default now(),
  checked_by    uuid references public.employees(id),     -- the Tonya step
  checked_at    timestamptz,
  report_month  date,                                     -- the first of the month it goes on the monthly report
  receipt_date  date,
  approved_by   uuid references public.employees(id),     -- the Spencer step
  approved_at   timestamptz,
  exported_at   timestamptz,                              -- pasted into the expense workbook
  exported_by   uuid references public.employees(id)
);
create index if not exists receipts_stage on public.receipts(stage, uploaded_at);
create index if not exists receipts_date on public.receipts(receipt_date);

create table if not exists public.receipt_lines (
  id               uuid primary key default gen_random_uuid(),
  receipt_id       uuid not null references public.receipts(id) on delete cascade,
  sort             int not null default 0,
  item             text,
  cost             numeric(12,2),
  expense_category text,
  job              text,          -- workbook job name; blank = no job
  job_category     text,          -- job costing category
  cost_type        text check (cost_type is null or cost_type in ('Materials', 'Sub Labor'))
);
create index if not exists receipt_lines_receipt on public.receipt_lines(receipt_id, sort);
create index if not exists receipt_lines_job on public.receipt_lines(job);

alter table public.receipts      enable row level security;
alter table public.receipt_lines enable row level security;
revoke all on public.receipts, public.receipt_lines from anon, authenticated;

create or replace function public._require_receipt_uploader(p_token text)
returns public.employees language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare e public.employees := public._require_employee(p_token);
begin
  if not (e.roles && array['Owner','Administrator','Construction Crew','Office Staff']::text[]) then
    raise exception 'Receipts are for the construction crew, Office Staff, Owners and Administrators.';
  end if;
  return e;
end $$;

create or replace function public._receipt_json(r public.receipts)
returns jsonb language sql stable security definer
set search_path to 'public', 'extensions' as $$
  select jsonb_build_object(
    'id', r.id, 'number', r.number, 'photo_path', r.photo_path, 'note', r.note, 'bulk', r.bulk, 'stage', r.stage,
    'uploaded_by', (select name from public.employees where id = r.uploaded_by), 'uploaded_at', r.uploaded_at,
    'checked_by', (select name from public.employees where id = r.checked_by), 'checked_at', r.checked_at,
    'report_month', r.report_month, 'receipt_date', r.receipt_date,
    'approved_by', (select name from public.employees where id = r.approved_by), 'approved_at', r.approved_at,
    'exported_at', r.exported_at, 'exported_by', (select name from public.employees where id = r.exported_by),
    'total', (select coalesce(sum(cost), 0) from public.receipt_lines where receipt_id = r.id),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('item', l.item, 'cost', l.cost, 'expense_category', l.expense_category,
               'job', l.job, 'job_category', l.job_category, 'cost_type', l.cost_type) order by l.sort)
             from public.receipt_lines l where l.receipt_id = r.id), '[]'::jsonb))
$$;

-- called by the receipt-photo server function once the photo is stored
create or replace function public.receipt_create(p_token text, p_path text, p_note text, p_bulk boolean default false)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  me public.employees := public._require_receipt_uploader(p_token);
  r  public.receipts;
begin
  if coalesce(p_path, '') !~ '^[0-9a-f-]{36}\.jpg$' then raise exception 'Bad photo.'; end if;
  if coalesce(p_bulk, false) and not (me.roles && array['Owner','Administrator']::text[]) then
    raise exception 'Only Owners and Administrators can bulk upload.';
  end if;
  insert into public.receipts (photo_path, note, bulk, stage, uploaded_by)
  values (p_path, nullif(left(btrim(coalesce(p_note, '')), 1000), ''), coalesce(p_bulk, false),
          case when coalesce(p_bulk, false) then 'spencer' else 'tonya' end, me.id)
  returning * into r;
  return jsonb_build_object('ok', true, 'number', r.number);
end $$;

-- the crew's own recent uploads (so they can see they went through)
create or replace function public.receipt_mine(p_token text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare me public.employees := public._require_receipt_uploader(p_token);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('number', number, 'note', note, 'uploaded_at', uploaded_at,
           'stage', stage) order by uploaded_at desc)
         from (select * from public.receipts where uploaded_by = me.id order by uploaded_at desc limit 20) x), '[]'::jsonb);
end $$;

-- Admin > Receipts: one step's list ('tonya', 'spencer'), or 'export' (done, not yet pasted)
create or replace function public.receipt_list(p_token text, p_stage text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_admin(p_token);
  return jsonb_build_object(
    'counts', jsonb_build_object(
      'tonya',   (select count(*) from public.receipts where stage = 'tonya'),
      'spencer', (select count(*) from public.receipts where stage = 'spencer'),
      'export',  (select count(*) from public.receipts where stage = 'done' and exported_at is null)),
    'receipts', coalesce((select jsonb_agg(public._receipt_json(r) order by r.uploaded_at)
      from public.receipts r
     where case when p_stage = 'export' then r.stage = 'done' and r.exported_at is null else r.stage = p_stage end), '[]'::jsonb));
end $$;

-- the Tonya step: looks readable, send it on
create or replace function public.receipt_check(p_token text, p_id uuid)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare me public.employees := public._require_admin(p_token);
begin
  update public.receipts set stage = 'spencer', checked_by = me.id, checked_at = now()
   where id = p_id and stage = 'tonya';
  if not found then raise exception 'That receipt already moved on. Refresh and try again.'; end if;
  return jsonb_build_object('ok', true);
end $$;

-- the Tonya step: delete for good. Returns the photo's path so the server function removes the file too.
create or replace function public.receipt_delete(p_token text, p_id uuid)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  me public.employees := public._require_admin(p_token);
  v  text;
begin
  delete from public.receipts where id = p_id and stage = 'tonya' returning photo_path into v;
  if v is null then raise exception 'Only receipts waiting in the Tonya step can be deleted.'; end if;
  return jsonb_build_object('ok', true, 'photo_path', v);
end $$;

-- the Spencer step: save what's filled in so far (can be partial)
create or replace function public.receipt_save(p_token text, p_id uuid, p_report_month date, p_receipt_date date, p_lines jsonb)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  me public.employees := public._require_admin(p_token);
  r  public.receipts;
  l  jsonb;
  i  int := 0;
begin
  select * into r from public.receipts where id = p_id for update;
  if not found or r.stage <> 'spencer' then raise exception 'That receipt is not in the Spencer step. Refresh and try again.'; end if;
  if jsonb_typeof(coalesce(p_lines, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) > 50 then
    raise exception 'Bad lines.';
  end if;
  update public.receipts set report_month = date_trunc('month', p_report_month)::date, receipt_date = p_receipt_date
   where id = r.id;
  delete from public.receipt_lines where receipt_id = r.id;
  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    i := i + 1;
    insert into public.receipt_lines (receipt_id, sort, item, cost, expense_category, job, job_category, cost_type)
    values (r.id, i, nullif(left(btrim(coalesce(l->>'item', '')), 200), ''),
            case when coalesce(l->>'cost', '') ~ '^-?[0-9]+(\.[0-9]+)?$' then round((l->>'cost')::numeric, 2) end,
            nullif(btrim(coalesce(l->>'expense_category', '')), ''), nullif(btrim(coalesce(l->>'job', '')), ''),
            nullif(btrim(coalesce(l->>'job_category', '')), ''),
            case when l->>'cost_type' in ('Materials', 'Sub Labor') then l->>'cost_type' end);
  end loop;
  return public._receipt_json((select x from public.receipts x where x.id = r.id));
end $$;

-- the Spencer step: everything is filled in, send it to the spreadsheet rows and the archive
create or replace function public.receipt_approve(p_token text, p_id uuid)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  me public.employees := public._require_admin(p_token);
  r  public.receipts;
begin
  select * into r from public.receipts where id = p_id for update;
  if not found or r.stage <> 'spencer' then raise exception 'That receipt is not in the Spencer step. Refresh and try again.'; end if;
  if r.report_month is null or r.receipt_date is null then raise exception 'Fill in the report month and the date.'; end if;
  if not exists (select 1 from public.receipt_lines where receipt_id = r.id) then raise exception 'Add at least one line.'; end if;
  if exists (select 1 from public.receipt_lines where receipt_id = r.id
              and (item is null or cost is null or expense_category is null)) then
    raise exception 'Every line needs an item, a cost and an expense category.';
  end if;
  if exists (select 1 from public.receipt_lines where receipt_id = r.id and job is not null
              and (job_category is null or cost_type is null)) then
    raise exception 'Lines with a job need a job costing category and Materials or Sub Labor.';
  end if;
  update public.receipts set stage = 'done', approved_by = me.id, approved_at = now() where id = r.id;
  return jsonb_build_object('ok', true);
end $$;

-- the spreadsheet step: rows were pasted into the expense workbook (or undo)
create or replace function public.receipt_mark_exported(p_token text, p_ids uuid[], p_exported boolean)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare me public.employees := public._require_admin(p_token);
begin
  update public.receipts
     set exported_at = case when p_exported then now() end, exported_by = case when p_exported then me.id end
   where id = any(p_ids) and stage = 'done';
  return jsonb_build_object('ok', true);
end $$;

-- the archive: finished receipts, by job (any line) and receipt date range
create or replace function public.receipt_archive(p_token text, p_job text, p_from date, p_to date)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_admin(p_token);
  return coalesce((select jsonb_agg(public._receipt_json(r) order by r.receipt_date desc, r.number desc)
    from (select * from public.receipts r
           where r.stage = 'done'
             and (p_from is null or r.receipt_date >= p_from)
             and (p_to is null or r.receipt_date <= p_to)
             and (nullif(p_job, '') is null
                  or (p_job = '(No job)' and exists (select 1 from public.receipt_lines l where l.receipt_id = r.id and l.job is null))
                  or exists (select 1 from public.receipt_lines l where l.receipt_id = r.id and l.job = p_job))
           order by r.receipt_date desc, r.number desc limit 300) r), '[]'::jsonb);
end $$;

-- lists the Spencer step needs: expense categories, workbook jobs, job costing categories
create or replace function public.receipt_lists(p_token text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_admin(p_token);
  return jsonb_build_object(
    'expense_categories', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'retired', retired) order by sort, lower(name))
                                     from public.expense_categories), '[]'::jsonb),
    'jobs', coalesce((select jsonb_agg(name order by sort, lower(name)) from public.cost_jobs where not retired), '[]'::jsonb),
    'job_categories', coalesce((select jsonb_agg(name order by sort, lower(name)) from public.cost_tasks where not retired), '[]'::jsonb));
end $$;

-- Admin > Lists: add (p_id null), rename or retire an expense category; reorder with p_dir
create or replace function public.expense_category_save(p_token text, p_id uuid, p_name text, p_retired boolean)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  v text := btrim(coalesce(p_name, ''));
  old public.expense_categories;
begin
  perform public._require_admin(p_token);
  if v = '' then raise exception 'Type the category name.'; end if;
  if length(v) > 60 then raise exception 'Keep the name under 60 characters.'; end if;
  if exists (select 1 from public.expense_categories where lower(name) = lower(v) and id is distinct from p_id) then
    raise exception 'There is already a category called %.', v;
  end if;
  if p_id is null then
    insert into public.expense_categories (name, sort) values (v, coalesce((select max(sort) from public.expense_categories), 0) + 1);
  else
    select * into old from public.expense_categories where id = p_id for update;
    if not found then raise exception 'That category was not found.'; end if;
    update public.expense_categories set name = v, retired = coalesce(p_retired, retired) where id = p_id;
    if old.name <> v then update public.receipt_lines set expense_category = v where expense_category = old.name; end if;
  end if;
  return public.receipt_lists(p_token);
end $$;

create or replace function public.expense_category_move(p_token text, p_id uuid, p_dir int)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_admin(p_token);
  with o as (select id, row_number() over (order by sort, lower(name)) * 2 n from public.expense_categories)
  update public.expense_categories t set sort = o.n + case when t.id = p_id then p_dir * 3 else 0 end from o where o.id = t.id;
  with o as (select id, row_number() over (order by sort, lower(name)) n from public.expense_categories)
  update public.expense_categories t set sort = o.n from o where o.id = t.id;
  return public.receipt_lists(p_token);
end $$;

-- for the server function: may this person see receipt photos?
create or replace function public.receipt_can_view(p_token text)
returns boolean language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_admin(p_token);
  return true;
end $$;

revoke execute on function public._require_receipt_uploader(text), public._receipt_json(public.receipts)
  from public, anon, authenticated;
grant execute on function public.receipt_create(text, text, text, boolean), public.receipt_mine(text),
  public.receipt_list(text, text), public.receipt_check(text, uuid), public.receipt_delete(text, uuid),
  public.receipt_save(text, uuid, date, date, jsonb), public.receipt_approve(text, uuid),
  public.receipt_mark_exported(text, uuid[], boolean), public.receipt_archive(text, text, date, date),
  public.receipt_lists(text), public.expense_category_save(text, uuid, text, boolean),
  public.expense_category_move(text, uuid, int), public.receipt_can_view(text)
  to anon, authenticated;

notify pgrst, 'reload schema';
