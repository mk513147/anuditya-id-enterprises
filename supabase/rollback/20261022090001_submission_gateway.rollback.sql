-- ROLLBACK for migration 20261022090001_submission_gateway.sql — NOT a migration (it lives outside supabase/migrations
-- on purpose, so `supabase db push` never runs it). Generated from the original definitions in migrations 13, 15, 16
-- and 22, copied verbatim.
--
-- Use only if migration 23 has been applied and the release must be reverted to the frontend that uploads directly
-- (the committed frontend before the submission gateway). Rehearse it on STAGING first. It restores:
--   * anon / authenticated EXECUTE on submit_student, submit_school_file, submit_school_image, school_image_already_present
--   * submit_feedback with its 8-argument signature (p_image_url) and list_approved_feedback returning image_url
--   * the six Storage INSERT policies migration 23 dropped
-- It deliberately KEEPS private.rate_limit_counters and public.gateway_rate_limit_hit (service-role only, harmless) so
-- nothing is deleted. Feedback written through the gateway keeps image_url NULL; no row is changed.
--
-- After running it on a hosted project, the migration history still lists 20261022090001 as applied; record the revert
-- with `supabase migration repair --status reverted 20261022090001` (a hosted write: a separately approved step).
-- Verified locally: supabase/verification/emulator/release-compatibility.mjs (with --rollback) finds no database-level
-- problem for the committed frontend after this script.

begin;

-- ------------------------------------------------------------------ 1. direct public submissions again
grant execute on function public.submit_student(uuid, text, text, text, date, text, text, text, text, text, text, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.submit_school_file(uuid, text, text, public.file_category, text, text, text, text) to anon, authenticated;
grant execute on function public.submit_school_image(uuid, text, text, text, text, text, text) to anon, authenticated;
grant execute on function public.school_image_already_present(uuid, text) to anon, authenticated;

-- ------------------------------------------------------------------ 2. submit_feedback with p_image_url (migration 22 definition)
drop function public.submit_feedback(text, text, integer, text, uuid, text, text);
create function public.submit_feedback(
  p_name text,
  p_organization text,
  p_rating integer,
  p_message text,
  p_request_id uuid default null,
  p_image_url text default null,
  p_image_path text default null,
  p_image_name text default null
)
returns table (id uuid, status public.feedback_status)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_url text := nullif(btrim(coalesce(p_image_url, '')), '');
  v_path text := nullif(btrim(coalesce(p_image_path, '')), '');
  v_name text := btrim(coalesce(p_image_name, ''));
  v_meta jsonb;
  v_ext text;
  v_mime text;
  v_size bigint;
  v_expected text;
begin
  if p_request_id is not null then
    -- Only the status is returned for a repeat (never the stored text or image), exactly what the original call returned.
    return query select f.id, f.status from public.feedback f where f.request_id = p_request_id;
    if found then
      return;
    end if;
  end if;
  if p_rating is null or p_rating not between 1 and 5 then
    raise exception 'invalid_input' using errcode = '22023', detail = 'rating must be 1 to 5';
  end if;
  if v_url is not null and v_path is not null then
    raise exception 'invalid_input' using errcode = '22023', detail = 'one image only';
  end if;
  if v_url is not null and (char_length(v_url) > 500 or v_url !~* '^https://[^[:space:]]+$') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'image_url';
  end if;
  if v_path is not null then
    if p_request_id is null or v_path !~ ('^feedback/' || p_request_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$') then
      raise exception 'invalid_image' using errcode = '22023', detail = 'unexpected storage path';
    end if;
    if not private.is_safe_file_name(v_name) then
      raise exception 'invalid_input' using errcode = '22023', detail = 'image_name';
    end if;
    select o.metadata into v_meta from storage.objects o where o.bucket_id = 'content-images' and o.name = v_path;
    if not found or v_meta is null then
      raise exception 'image_not_uploaded' using errcode = 'P0001';
    end if;
    v_ext := substring(v_path from '\.([a-z]+)$');
    v_mime := v_meta ->> 'mimetype';
    v_size := nullif(coalesce(v_meta ->> 'size', v_meta ->> 'contentLength'), '')::bigint;
    if v_size is null or v_mime is null then
      raise exception 'image_not_uploaded' using errcode = 'P0001', detail = 'storage metadata missing';
    end if;
    -- (The expected type is set first: a CASE inside an IF condition would end the condition at its first THEN.)
    v_expected := case v_ext when 'jpg' then 'image/jpeg' when 'png' then 'image/png' else 'image/webp' end;
    if v_mime <> v_expected or v_size not between 1 and 5242880 then
      raise exception 'invalid_image' using errcode = '22023', detail = 'stored type or size not allowed';
    end if;
    if exists (select 1 from public.services s where s.image_path = v_path) then
      raise exception 'invalid_image' using errcode = '22023', detail = 'object already used';
    end if;
  end if;
  begin
    return query
      insert into public.feedback as f (name, organization, rating, message, status, request_id, image_url,
                                        image_path, image_original_name, image_mime_type, image_size_bytes, image_uploaded_at)
      values (btrim(p_name), nullif(btrim(p_organization), ''), p_rating::smallint, btrim(p_message), 'pending', p_request_id, v_url,
              v_path, case when v_path is not null then v_name end, case when v_path is not null then v_mime end,
              case when v_path is not null then v_size::integer end, case when v_path is not null then now() end)
      returning f.id, f.status;
  exception when unique_violation then
    return query select f.id, f.status from public.feedback f where f.request_id = p_request_id;
    if not found then
      raise;
    end if;
  end;
end;
$$;
revoke all on function public.submit_feedback(text, text, integer, text, uuid, text, text, text) from public;
grant execute on function public.submit_feedback(text, text, integer, text, uuid, text, text, text) to anon, authenticated;

-- ------------------------------------------------------------------ 3. list_approved_feedback with image_url (migration 22 definition)
drop function public.list_approved_feedback(integer);
create function public.list_approved_feedback(p_limit integer default 100)
returns table (id uuid, name text, organization text, rating smallint, message text, created_at timestamptz, image_url text, image_path text)
language sql
stable
security definer
set search_path = ''
as $$
  select f.id, f.name, f.organization, f.rating, f.message, f.created_at, f.image_url, f.image_path
  from public.feedback f
  where f.status = 'approved'
  order by f.created_at desc, f.id
  limit greatest(1, least(coalesce(p_limit, 100), 100))
$$;
revoke all on function public.list_approved_feedback(integer) from public;
grant execute on function public.list_approved_feedback(integer) to anon, authenticated;

-- ------------------------------------------------------------------ 4. the Storage INSERT policies dropped by migration 23
create policy "public can upload a submission photo" on storage.objects
  for insert to anon, authenticated
  with check (
    bucket_id = 'student-photos'
    and name ~ '^submissions/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png)$'
  );

create policy "public can upload a spreadsheet" on storage.objects
  for insert to anon, authenticated
  with check (
    bucket_id = 'school-uploads'
    and name ~ '^incoming/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(xlsx|xls|csv)$'
  );

create policy "public can submit a school image" on storage.objects
  for insert to anon, authenticated
  with check (
    bucket_id = 'school-images'
    and name ~ '^submissions/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{64}\.(jpg|png|webp)$'
  );

create policy "public can attach a feedback image" on storage.objects
  for insert to anon, authenticated
  with check (
    bucket_id = 'content-images'
    and name ~ '^feedback/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
  );

create policy "administrator can upload school images" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'school-images'
    and private.is_admin()
    and name ~ '^schools/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
  );

create policy "administrator can upload service images" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'content-images'
    and private.is_admin()
    and name ~ '^services/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
  );

commit;
