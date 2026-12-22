-- ============================================================================
-- Icon Pools Team app: Owners can delete receipts in the Spencer step and the Archive
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run again.
-- Run AFTER 13_receipt_duplicates.sql.
--
-- Delete for good:
--   Tonya step and Duplicates  - Owners and Administrators (as before)
--   Spencer step and Archive   - Owners only
-- The receipt-photo server function also removes the photo.
-- ============================================================================
create or replace function public.receipt_delete(p_token text, p_id uuid)
returns jsonb language plpgsql security definer
set search_path to 'public', 'extensions' as $$
declare
  me public.employees := public._require_admin(p_token);
  r  public.receipts;
begin
  select * into r from public.receipts where id = p_id for update;
  if not found then raise exception 'That receipt was already deleted.'; end if;
  if r.stage in ('spencer', 'done') and not ('Owner' = any(me.roles)) then
    raise exception 'Only Owners can delete receipts in the Spencer step or the Archive.';
  end if;
  delete from public.receipts where id = r.id;
  return jsonb_build_object('ok', true, 'photo_path', r.photo_path);
end $$;

grant execute on function public.receipt_delete(text, uuid) to anon, authenticated;
notify pgrst, 'reload schema';
