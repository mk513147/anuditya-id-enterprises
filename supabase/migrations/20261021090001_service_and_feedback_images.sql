-- Uploaded images for services (administrator) and feedback (public, reviewed), in addition to image links.
--
-- * One image per service and per feedback, as before: services keep image_url; feedback gains an optional image_url.
--   An uploaded image is stored privately in the new bucket `content-images` with its metadata (original file name,
--   type, size, upload time) on the record itself. Old link-only and image-less records are untouched.
-- * A separate bucket, because `school-images` counts every object without a school_images row as an orphan, and because
--   these objects have their own (narrower) public-read rule.
-- * Object names never carry the original file name:  services/<service id>/<random uuid>.<ext>
--                                                       feedback/<submission request id>/<random uuid>.<ext>
-- * Who can do what (Storage policies, least privilege):
--     administrator: upload service images, read every object, delete objects that no record references;
--     anyone:        upload a feedback image (insert only: no read, list, overwrite or delete);
--     anyone:        read an object ONLY while it is the image of an ENABLED service or of APPROVED feedback.
--   Pending / rejected feedback images and images of disabled services stay private (the rule is checked on every read).
-- * Images are attached through functions that re-check the caller, the path, the stored object's type and size, and
--   that no other record uses it. No client can set an approval status or choose another record's object.

-- ------------------------------------------------------------------ 1. bucket
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('content-images', 'content-images', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ------------------------------------------------------------------ 2. image metadata on the records
-- A safe original file name: 1-255 characters, no path separators, no < >, no control or bidirectional-override characters.
-- (Used by the functions below; the table constraints repeat the rule inline, because a CHECK runs with the privileges of
-- whoever writes the row, and client roles have no access to the private schema.)
create function private.is_safe_file_name(p text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p is not null and char_length(p) between 1 and 255
     and p !~ '[/\\<>[:cntrl:]]' and p !~ '[\u202A-\u202E\u2066-\u2069]' and p not in ('.', '..')
$$;
revoke all on function private.is_safe_file_name(text) from public;

alter table public.services
  add column image_path text,
  add column image_original_name text,
  add column image_mime_type text,
  add column image_size_bytes integer,
  add column image_uploaded_at timestamptz,
  add constraint services_image_complete check (
    (image_path is null and image_original_name is null and image_mime_type is null and image_size_bytes is null and image_uploaded_at is null)
    or (image_path is not null and image_original_name is not null and image_mime_type is not null and image_size_bytes is not null and image_uploaded_at is not null)),
  add constraint services_image_path_check check (image_path is null or image_path ~ (
    '^services/' || id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$')),
  add constraint services_image_name_check check (image_original_name is null or (
      char_length(image_original_name) between 1 and 255 and image_original_name !~ '[/\\<>[:cntrl:]]'
      and image_original_name !~ '[\u202A-\u202E\u2066-\u2069]' and image_original_name not in ('.', '..'))),
  add constraint services_image_type_check check (image_mime_type is null or image_mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  add constraint services_image_size_check check (image_size_bytes is null or image_size_bytes between 1 and 5242880);
create unique index services_image_path_key on public.services (image_path) where image_path is not null;

alter table public.feedback
  add column image_url text check (image_url is null or (char_length(image_url) <= 500 and image_url ~* '^https://[^[:space:]]+$')),
  add column image_path text,
  add column image_original_name text,
  add column image_mime_type text,
  add column image_size_bytes integer,
  add column image_uploaded_at timestamptz,
  add constraint feedback_image_complete check (
    (image_path is null and image_original_name is null and image_mime_type is null and image_size_bytes is null and image_uploaded_at is null)
    or (image_path is not null and image_original_name is not null and image_mime_type is not null and image_size_bytes is not null and image_uploaded_at is not null)),
  add constraint feedback_one_image check (image_url is null or image_path is null),
  add constraint feedback_image_path_check check (image_path is null or (request_id is not null and image_path ~ (
    '^feedback/' || request_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'))),
  add constraint feedback_image_name_check check (image_original_name is null or (
      char_length(image_original_name) between 1 and 255 and image_original_name !~ '[/\\<>[:cntrl:]]'
      and image_original_name !~ '[\u202A-\u202E\u2066-\u2069]' and image_original_name not in ('.', '..'))),
  add constraint feedback_image_type_check check (image_mime_type is null or image_mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  add constraint feedback_image_size_check check (image_size_bytes is null or image_size_bytes between 1 and 5242880);
create unique index feedback_image_path_key on public.feedback (image_path) where image_path is not null;
-- Existing column grants are unchanged: no client may write these columns directly (only through the functions below).

-- ------------------------------------------------------------------ 3. who may read an object
-- True only while the object is the image of an enabled service or of approved feedback. Used by the public read policy;
-- answers nothing else (no record ids, no status).
create function private.content_image_is_public(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.services s where s.image_path = p_name and s.enabled)
      or exists (select 1 from public.feedback f where f.image_path = p_name and f.status = 'approved')
$$;
revoke all on function private.content_image_is_public(text) from public;
grant execute on function private.content_image_is_public(text) to anon, authenticated;

create function private.content_image_is_referenced(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.services s where s.image_path = p_name)
      or exists (select 1 from public.feedback f where f.image_path = p_name)
$$;
revoke all on function private.content_image_is_referenced(text) from public;
grant execute on function private.content_image_is_referenced(text) to authenticated;

-- ------------------------------------------------------------------ 4. storage policies (content-images only)
create policy "administrator can upload service images" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'content-images'
    and private.is_admin()
    and name ~ '^services/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
  );

create policy "public can attach a feedback image" on storage.objects
  for insert to anon, authenticated
  with check (
    bucket_id = 'content-images'
    and name ~ '^feedback/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
  );

create policy "administrator can read content images" on storage.objects
  for select to authenticated
  using (bucket_id = 'content-images' and private.is_admin());

create policy "public can read published content images" on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'content-images' and private.content_image_is_public(name));

create policy "administrator can remove unreferenced content images" on storage.objects
  for delete to authenticated
  using (bucket_id = 'content-images' and private.is_admin() and not private.content_image_is_referenced(name));

-- ------------------------------------------------------------------ 5. administrator: set / clear a service's uploaded image
-- Checks the administrator, the path (inside this service's folder), the stored object (type matching the extension,
-- size within the limit) and that no other record uses it. Setting an uploaded image replaces the image link (one image
-- per service). Returns the previous uploaded object, which the caller may then remove (the delete policy only allows it
-- once no record references it).
create function public.admin_set_service_image(p_service_id uuid, p_storage_path text, p_original_name text)
returns table (previous_path text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_path text := btrim(coalesce(p_storage_path, ''));
  v_name text := btrim(coalesce(p_original_name, ''));
  v_previous text;
  v_meta jsonb;
  v_ext text;
  v_mime text;
  v_size bigint;
  v_expected text;
begin
  if not private.is_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select s.image_path into v_previous from public.services s where s.id = p_service_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_path !~ ('^services/' || p_service_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$') then
    raise exception 'invalid_image' using errcode = '22023', detail = 'unexpected storage path';
  end if;
  if not private.is_safe_file_name(v_name) then
    raise exception 'invalid_input' using errcode = '22023', detail = 'original_name';
  end if;
  if v_path = v_previous then
    raise exception 'no_change' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.feedback f where f.image_path = v_path) or exists (select 1 from public.services s where s.image_path = v_path) then
    raise exception 'invalid_image' using errcode = '22023', detail = 'object already used';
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
  update public.services s
     set image_path = v_path, image_original_name = v_name, image_mime_type = v_mime, image_size_bytes = v_size::integer,
         image_uploaded_at = now(), image_url = null
   where s.id = p_service_id;
  return query select v_previous;
end;
$$;
revoke all on function public.admin_set_service_image(uuid, text, text) from public;
grant execute on function public.admin_set_service_image(uuid, text, text) to authenticated;

create function public.admin_clear_service_image(p_service_id uuid)
returns table (previous_path text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_previous text;
begin
  if not private.is_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select s.image_path into v_previous from public.services s where s.id = p_service_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_previous is null then
    raise exception 'no_change' using errcode = 'P0001';
  end if;
  update public.services s
     set image_path = null, image_original_name = null, image_mime_type = null, image_size_bytes = null, image_uploaded_at = null
   where s.id = p_service_id;
  return query select v_previous;
end;
$$;
revoke all on function public.admin_clear_service_image(uuid) from public;
grant execute on function public.admin_clear_service_image(uuid) to authenticated;

-- ------------------------------------------------------------------ 6. public feedback with an optional image
-- Same behaviour as before (always pending; a repeat of the same request id returns the original row), plus at most one
-- image: an https link, or an object uploaded under feedback/<request id>/. The uploaded object must exist, have an
-- allowed type matching its extension and size, and be unused.
drop function public.submit_feedback(text, text, integer, text, uuid);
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

-- ------------------------------------------------------------------ 7. public lists: the image of public records only
-- The return type changes, so the functions are re-created (same parameters, same grants). The object key is returned
-- only for enabled services / approved feedback; the browser turns it into a short-lived signed link, which the read
-- policy above allows only while the record stays public.
drop function public.list_enabled_services();
create function public.list_enabled_services()
returns table (
  id uuid, slug text, title text, tagline text, category public.service_category,
  description text, image_url text, icon text, display_order integer, image_path text
)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id, s.slug, s.title, s.tagline, s.category, s.description, s.image_url, s.icon, s.display_order, s.image_path
  from public.services s
  where s.enabled
  order by s.display_order, s.title
$$;
revoke all on function public.list_enabled_services() from public;
grant execute on function public.list_enabled_services() to anon, authenticated;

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

-- ------------------------------------------------------------------ 8. orphan counts include the new bucket
-- Same output as migration 20261020090001 plus storage.byBucket['content-images']: objects older than an hour that no
-- service or feedback references (e.g. a visitor closed the page after uploading). Counting only; nothing is deleted.
create or replace function public.admin_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  if not private.is_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'schools', (select jsonb_build_object('total', count(*), 'active', count(*) filter (where s.is_active)) from public.schools s),
    'students', (select jsonb_build_object(
        'total', count(*),
        'notArchived', count(*) filter (where st.archived_at is null),
        'archived', count(*) filter (where st.archived_at is not null),
        'pending', count(*) filter (where st.approval_status = 'pending' and st.archived_at is null),
        'approved', count(*) filter (where st.approval_status = 'approved' and st.archived_at is null),
        'rejected', count(*) filter (where st.approval_status = 'rejected' and st.archived_at is null)
      ) from public.students st),
    'studentSections', (select coalesce(jsonb_agg(distinct upper(st.section) order by upper(st.section)), '[]'::jsonb) from public.students st),
    'orders', jsonb_build_object(
      'total', (select count(*) from public.orders),
      'byStatus', (select jsonb_object_agg(e.status::text, (select count(*) from public.orders o where o.status = e.status))
                   from unnest(enum_range(null::public.order_status)) as e(status))
    ),
    'files', (select jsonb_build_object(
        'total', count(*),
        'totalBytes', coalesce(sum(f.size_bytes), 0),
        'stored', count(*) filter (where f.storage_state = 'stored'),
        'byType', jsonb_build_object('xlsx', count(*) filter (where f.file_type = 'xlsx'), 'xls', count(*) filter (where f.file_type = 'xls'), 'csv', count(*) filter (where f.file_type = 'csv')),
        'pendingReview', count(*) filter (where f.review_status = 'pending'),
        'byReview', jsonb_build_object(
          'pending', count(*) filter (where f.review_status = 'pending'),
          'approved', count(*) filter (where f.review_status = 'approved'),
          'rejected', count(*) filter (where f.review_status = 'rejected'),
          'corrections_required', count(*) filter (where f.review_status = 'corrections_required'))
      ) from public.uploaded_files f),
    'storage', (select jsonb_build_object(
        'unregisteredUploads', c.photos + c.files + c.images + c.content,
        'byBucket', jsonb_build_object('student-photos', c.photos, 'school-uploads', c.files, 'school-images', c.images, 'content-images', c.content)
      ) from (
        select
          count(*) filter (where o.bucket_id = 'student-photos' and o.name like 'submissions/%'
            and not exists (select 1 from public.students st where st.photo_path = o.name)) as photos,
          count(*) filter (where o.bucket_id = 'school-uploads' and o.name like 'incoming/%'
            and not exists (select 1 from public.uploaded_files f where f.storage_bucket = o.bucket_id and f.storage_path = o.name)) as files,
          count(*) filter (where o.bucket_id = 'school-images'
            and not exists (select 1 from public.school_images i where i.storage_path = o.name)) as images,
          count(*) filter (where o.bucket_id = 'content-images'
            and not exists (select 1 from public.services sv where sv.image_path = o.name)
            and not exists (select 1 from public.feedback fb where fb.image_path = o.name)) as content
        from storage.objects o
        where o.created_at < now() - interval '1 hour' and o.bucket_id in ('student-photos', 'school-uploads', 'school-images', 'content-images')
      ) c),
    'services', (select jsonb_build_object(
        'total', count(*), 'enabled', count(*) filter (where sv.enabled), 'disabled', count(*) filter (where not sv.enabled),
        'byCategory', jsonb_build_object(
          'id-cards', count(*) filter (where sv.category = 'id-cards'),
          'school-materials', count(*) filter (where sv.category = 'school-materials'),
          'design-printing', count(*) filter (where sv.category = 'design-printing'))
      ) from public.services sv),
    'advertisements', (select jsonb_build_object(
        'total', count(*),
        'live', count(*) filter (where a.active and a.is_published and (a.starts_at is null or a.starts_at <= now()) and (a.ends_at is null or a.ends_at >= now())),
        'scheduled', count(*) filter (where a.active and a.is_published and a.starts_at > now()),
        'ended', count(*) filter (where a.active and a.is_published and (a.starts_at is null or a.starts_at <= now()) and a.ends_at < now()),
        'hidden', count(*) filter (where not a.active or not a.is_published),
        'drafts', count(*) filter (where not a.is_published),
        'disabled', count(*) filter (where not a.active)
      ) from public.advertisements a),
    'feedback', (select jsonb_build_object(
        'total', count(*), 'pending', count(*) filter (where fb.status = 'pending'),
        'approved', count(*) filter (where fb.status = 'approved'), 'rejected', count(*) filter (where fb.status = 'rejected')
      ) from public.feedback fb),
    'recentSchools', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) from (
        select s.id, s.name, s.code, s.is_active, s.created_at,
               (select count(*) from public.students st where st.school_id = s.id and st.archived_at is null) as student_count
        from public.schools s order by s.created_at desc limit 4
      ) x)
  ) into v;
  return v;
end;
$$;
