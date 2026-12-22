-- ============================================================================
-- Icon Pools Team app: duplicate check for receipts
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run again.
-- Run AFTER 11_receipts.sql.
--
-- When the Spencer step approves a receipt whose total and receipt date match
-- another receipt in the app, it goes to "Duplicates" instead of the spreadsheet,
-- so the two photos can be compared: keep both, or delete this one for good.
-- Only receipts in the app are compared (each has its photo); the expense
-- workbook's history is not.
-- ============================================================================

-- add the 'dupe' step
do $$
declare c text;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.receipts'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%stage%'
  loop execute format('alter table public.receipts drop constraint %I', c); end loop;
  alter table public.receipts add constraint receipts_stage_check
    check (stage in ('tonya', 'spencer', 'dupe', 'done'));
end $$;
alter table public.receipts add column if not exists dupe_cleared_by uuid references public.employees(id);
alter table public.receipts add column if not exists dupe_cleared_at timestamptz;

create or replace function public._receipt_total(p_id uuid)
returns numeric language sql stable security definer
set search_path to 'public', 'extensions' as $$
  select coalesce(sum(cost), 0) from public.receipt_lines where receipt_id = p_id
$$;

-- other receipts with the same total and receipt date
create or replace function public._receipt_matches(r public.receipts)
returns setof public.receipts language sql stable security definer
set search_path to 'public', 'extensions' as $$
  select o.* from public.receipts o
   where o.id <> r.id and o.stage in ('done', 'dupe') and o.receipt_date = r.receipt_date
     and public._receipt_total(o.id) = public._receipt_total(r.id)
   order by o.number
$$;

-- the Spencer step's Approve: same checks as before, then the duplicate check
create or replace function public.receipt_approve(p_token text, p_id uuid)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  me public.employees := public._require_admin(p_token);
  r  public.receipts;
  m  int[];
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
  select array_agg(x.number) into m from public._receipt_matches(r) x;
  update public.receipts set approved_by = me.id, approved_at = now(),
         stage = case when m is null then 'done' else 'dupe' end
   where id = r.id;
  return jsonb_build_object('ok', true, 'duplicate', m is not null, 'matches', coalesce(to_jsonb(m), '[]'::jsonb));
end $$;

-- Duplicates: keep both (it moves on to the spreadsheet rows)
create or replace function public.receipt_not_duplicate(p_token text, p_id uuid)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare me public.employees := public._require_admin(p_token);
begin
  update public.receipts set stage = 'done', dupe_cleared_by = me.id, dupe_cleared_at = now()
   where id = p_id and stage = 'dupe';
  if not found then raise exception 'That receipt already moved on. Refresh and try again.'; end if;
  return jsonb_build_object('ok', true);
end $$;

-- Delete for good now works in the Tonya step and in Duplicates
create or replace function public.receipt_delete(p_token text, p_id uuid)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  me public.employees := public._require_admin(p_token);
  v  text;
begin
  delete from public.receipts where id = p_id and stage in ('tonya', 'dupe') returning photo_path into v;
  if v is null then raise exception 'Only receipts in the Tonya step or Duplicates can be deleted.'; end if;
  return jsonb_build_object('ok', true, 'photo_path', v);
end $$;

-- the lists, now with Duplicates (each with the receipts it matches)
create or replace function public.receipt_list(p_token text, p_stage text)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
begin
  perform public._require_admin(p_token);
  return jsonb_build_object(
    'counts', jsonb_build_object(
      'tonya',   (select count(*) from public.receipts where stage = 'tonya'),
      'spencer', (select count(*) from public.receipts where stage = 'spencer'),
      'dupe',    (select count(*) from public.receipts where stage = 'dupe'),
      'export',  (select count(*) from public.receipts where stage = 'done' and exported_at is null)),
    'receipts', coalesce((select jsonb_agg(public._receipt_json(r)
        || case when p_stage = 'dupe' then jsonb_build_object('matches',
             coalesce((select jsonb_agg(public._receipt_json(x)) from public._receipt_matches(r) x), '[]'::jsonb)) else '{}'::jsonb end
        order by r.uploaded_at)
      from public.receipts r
     where case when p_stage = 'export' then r.stage = 'done' and r.exported_at is null else r.stage = p_stage end), '[]'::jsonb));
end $$;

revoke execute on function public._receipt_total(uuid), public._receipt_matches(public.receipts) from public, anon, authenticated;
grant execute on function public.receipt_approve(text, uuid), public.receipt_not_duplicate(text, uuid),
  public.receipt_delete(text, uuid), public.receipt_list(text, text) to anon, authenticated;

notify pgrst, 'reload schema';
