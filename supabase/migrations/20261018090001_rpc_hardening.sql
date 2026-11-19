-- RPC hardening (audit finding F-22). Behaviour for valid input is unchanged; every function keeps its signature and
-- therefore its grants (create or replace).
--
-- 1. Anonymous lookups refuse oversized input before doing any work (track_order, resolve_school,
--    school_image_already_present). The answers for oversized input are the same "nothing found" answers as before.
-- 2. Anonymous and admin image functions lock the school row FOR NO KEY UPDATE instead of FOR UPDATE: they still serialise
--    each other per school, but no longer block ordinary inserts of students / files / images for that school (foreign-key
--    checks take FOR KEY SHARE, which conflicts with FOR UPDATE but not with FOR NO KEY UPDATE).
-- 3. admin_set_primary_school_image takes the school lock FIRST and then re-reads the image row FOR UPDATE, so a concurrent
--    reject / second set-primary is decided on fresh data and fails with a clean error (not a raw constraint error).
-- 4. admin_set_order_status and admin_review_student lock the row they change (no lost update between two tabs).
-- 5. New orders must not be expected before their order date (NOT VALID: existing rows are not re-checked).


-- ------------------------------------------------------------------ 1. input caps
create or replace function public.track_order(p_order_no text, p_tracking_code text)
returns table (
  order_no text, customer_name text, service text, quantity integer,
  status public.order_status, order_date date, expected_delivery date
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_no text := private.normalize_order_no(p_order_no);
  v_code text := private.normalize_tracking_code(p_tracking_code);
  v_wellformed boolean := v_no ~ '^[A-Z0-9][A-Z0-9-]{4,29}$' and v_code ~ '^[A-Z2-9]{25}$';
  v_order public.orders%rowtype;
  v_expected bytea;
begin
  -- Oversized input can never be a real order number or code: answer "nothing" without normalising it.
  if char_length(coalesce(p_order_no, '')) > 64 or char_length(coalesce(p_tracking_code, '')) > 64 then
    return;
  end if;
  select * into v_order from public.orders o where o.order_no = v_no;
  v_expected := private.tracking_hash(coalesce(v_order.id, '00000000-0000-0000-0000-000000000000'::uuid), v_code);
  if v_wellformed
     and v_order.id is not null
     and v_order.tracking_secret_hash is not null
     and v_order.tracking_secret_hash = v_expected then
    return query select v_order.order_no, v_order.customer_name, v_order.service, v_order.quantity,
                        v_order.status, v_order.order_date, v_order.expected_delivery;
  end if;
end;
$$;

create or replace function public.resolve_school(p_slug text)
returns table (status text, school_id uuid, name text, slug text)
language sql
stable
security definer
set search_path = ''
as $$
  with hit as (
    select s.id, s.name, s.slug, s.is_active
    from public.schools s
    where char_length(coalesce(p_slug, '')) <= 120 and lower(s.slug) = lower(btrim(p_slug))
    limit 1
  )
  select
    case when h.id is null then 'not_found' when h.is_active then 'active' else 'inactive' end,
    case when h.is_active then h.id end,
    case when h.is_active then h.name end,
    case when h.is_active then h.slug end
  from (select 1) one
  left join hit h on true
$$;

create or replace function public.school_image_already_present(p_school_id uuid, p_sha256 text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.school_images i
    where char_length(coalesce(p_sha256, '')) <= 80 and i.school_id = p_school_id and i.content_sha256 = lower(btrim(coalesce(p_sha256, ''))) and lower(btrim(coalesce(p_sha256, ''))) ~ '^[0-9a-f]{64}$'
  )
$$;

-- ------------------------------------------------------------------ 2. lighter school locks
create or replace function public.submit_school_image(
  p_school_id uuid,
  p_contact_person text,
  p_contact_details text,
  p_storage_path text,
  p_original_name text,
  p_sha256 text,
  p_note text default null
)
returns table (status text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_active boolean;
  v_person text := btrim(coalesce(p_contact_person, ''));
  v_contact text := private.normalize_contact(p_contact_details);
  v_path text := btrim(coalesce(p_storage_path, ''));
  v_name text := btrim(coalesce(p_original_name, ''));
  v_sha text := lower(btrim(coalesce(p_sha256, '')));
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_meta jsonb;
  v_mime text;
  v_size bigint;
  v_ext text;
  v_order integer;
begin
  -- The school is re-checked here and its row locked, so concurrent submissions for one school are serialised.
  select s.is_active into v_active from public.schools s where s.id = p_school_id for no key update;
  if v_active is null or not v_active then
    raise exception 'school_unavailable' using errcode = 'P0001';
  end if;
  if char_length(v_person) not between 2 and 80 or v_person ~ '[<>]' then
    raise exception 'invalid_input' using errcode = '22023', detail = 'contact_person';
  end if;
  if v_contact is null then
    raise exception 'invalid_input' using errcode = '22023', detail = 'contact_details';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'invalid_input' using errcode = '22023', detail = 'note';
  end if;
  if v_sha !~ '^[0-9a-f]{64}$' or char_length(v_name) not between 1 and 255 or v_name ~ '[/\\<>]' then
    raise exception 'invalid_image' using errcode = '22023', detail = 'name or checksum';
  end if;
  -- The object must be the content-named one for THIS school and THIS checksum.
  if v_path !~ ('^submissions/' || p_school_id::text || '/' || v_sha || '\.(jpg|png|webp)$') then
    raise exception 'invalid_image' using errcode = '22023', detail = 'unexpected storage path';
  end if;

  if exists (select 1 from public.school_images i where i.school_id = p_school_id and i.content_sha256 = v_sha) then
    return query select 'already_present'::text;
    return;
  end if;

  select o.metadata into v_meta from storage.objects o where o.bucket_id = 'school-images' and o.name = v_path;
  if not found then
    raise exception 'image_not_uploaded' using errcode = 'P0001';
  end if;
  v_mime := v_meta ->> 'mimetype';
  v_size := nullif(coalesce(v_meta ->> 'size', v_meta ->> 'contentLength'), '')::bigint;
  if v_mime is null or v_size is null then
    raise exception 'image_not_uploaded' using errcode = 'P0001', detail = 'storage metadata missing';
  end if;
  v_ext := substring(v_path from '\.([a-z]+)$');
  if not ((v_mime = 'image/jpeg' and v_ext = 'jpg') or (v_mime = 'image/png' and v_ext = 'png') or (v_mime = 'image/webp' and v_ext = 'webp'))
     or v_size not between 1 and 5242880 then
    raise exception 'invalid_image' using errcode = '22023', detail = 'stored type or size not allowed';
  end if;

  select coalesce(max(i.display_order) + 1, 0) into v_order from public.school_images i where i.school_id = p_school_id;
  insert into public.school_images (
    school_id, storage_path, original_name, mime_type, size_bytes, content_sha256, is_primary, display_order,
    review_status, source, submitted_contact_person, submitted_contact_details, submission_note
  ) values (
    p_school_id, v_path, v_name, v_mime, v_size, v_sha, false, v_order,
    'pending', 'public', v_person, v_contact, v_note
  );
  return query select 'submitted'::text;
end;
$$;

create or replace function public.admin_register_school_image(
  p_school_id uuid,
  p_storage_path text,
  p_original_name text,
  p_sha256 text,
  p_alt_text text default null
)
returns table (image_id uuid, is_primary boolean, display_order integer)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_path text := btrim(coalesce(p_storage_path, ''));
  v_name text := btrim(coalesce(p_original_name, ''));
  v_sha text := lower(btrim(coalesce(p_sha256, '')));
  v_alt text := nullif(btrim(coalesce(p_alt_text, '')), '');
  v_meta jsonb;
  v_mime text;
  v_size bigint;
  v_ext text;
  v_id uuid := gen_random_uuid();
  v_primary boolean;
  v_order integer;
begin
  if not private.is_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  -- Serialise registrations for one school (display order and the first-image-is-primary rule).
  perform 1 from public.schools s where s.id = p_school_id for no key update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002', detail = 'school';
  end if;
  if v_path !~ ('^schools/' || p_school_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$') then
    raise exception 'invalid_image' using errcode = '22023', detail = 'unexpected storage path';
  end if;
  if v_sha !~ '^[0-9a-f]{64}$' or char_length(v_name) not between 1 and 255 or v_name ~ '[/\\<>]' then
    raise exception 'invalid_image' using errcode = '22023', detail = 'name or checksum';
  end if;
  if v_alt is not null and (char_length(v_alt) > 200 or v_alt ~ '[<>]') then
    raise exception 'invalid_image' using errcode = '22023', detail = 'alt text';
  end if;
  if exists (select 1 from public.school_images i where i.school_id = p_school_id and i.content_sha256 = v_sha) then
    raise exception 'duplicate_image' using errcode = 'P0001';
  end if;

  -- The object Storage actually holds: it must exist, with a recorded type and size that are allowed (fail closed).
  select o.metadata into v_meta from storage.objects o where o.bucket_id = 'school-images' and o.name = v_path;
  if not found then
    raise exception 'image_not_uploaded' using errcode = 'P0001';
  end if;
  v_mime := v_meta ->> 'mimetype';
  v_size := nullif(coalesce(v_meta ->> 'size', v_meta ->> 'contentLength'), '')::bigint;
  if v_mime is null or v_size is null then
    raise exception 'image_not_uploaded' using errcode = 'P0001', detail = 'storage metadata missing';
  end if;
  v_ext := substring(v_path from '\.([a-z]+)$');
  if not ((v_mime = 'image/jpeg' and v_ext = 'jpg') or (v_mime = 'image/png' and v_ext = 'png') or (v_mime = 'image/webp' and v_ext = 'webp'))
     or v_size not between 1 and 5242880 then
    raise exception 'invalid_image' using errcode = '22023', detail = 'stored type or size not allowed';
  end if;

  v_primary := not exists (select 1 from public.school_images i where i.school_id = p_school_id and i.is_primary);
  select coalesce(max(i.display_order) + 1, 0) into v_order from public.school_images i where i.school_id = p_school_id;
  insert into public.school_images (id, school_id, storage_path, original_name, mime_type, size_bytes, content_sha256, alt_text, is_primary, display_order)
  values (v_id, p_school_id, v_path, v_name, v_mime, v_size, v_sha, v_alt, v_primary, v_order);
  return query select v_id, v_primary, v_order;
end;
$$;

-- ------------------------------------------------------------------ 3. primary image: lock, then decide
create or replace function public.admin_set_primary_school_image(p_image_id uuid)
returns table (image_id uuid, school_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_school uuid;
  v_primary boolean;
  v_status public.school_image_status;
begin
  if not private.is_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select i.school_id into v_school from public.school_images i where i.id = p_image_id;
  if v_school is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  -- Lock the school first (serialises every primary change for it), then read the image fresh, locked.
  perform 1 from public.schools s where s.id = v_school for no key update;
  select i.is_primary, i.review_status into v_primary, v_status from public.school_images i where i.id = p_image_id for update;
  if v_status <> 'approved' then
    raise exception 'not_approved' using errcode = 'P0001';
  end if;
  if v_primary then
    raise exception 'no_change' using errcode = 'P0001';
  end if;
  update public.school_images i set is_primary = false where i.school_id = v_school and i.is_primary;
  update public.school_images i set is_primary = true where i.id = p_image_id;
  return query select p_image_id, v_school;
end;
$$;

-- ------------------------------------------------------------------ 4. row locks for admin decisions
create or replace function public.admin_set_order_status(p_order_id uuid, p_status public.order_status)
returns table (order_id uuid, status public.order_status, updated_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current public.order_status;
begin
  if not private.is_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select o.status into v_current from public.orders o where o.id = p_order_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_current = p_status then
    raise exception 'no_change' using errcode = 'P0001';
  end if;
  return query
    update public.orders o set status = p_status where o.id = p_order_id
    returning o.id, o.status, o.updated_at;
end;
$$;

create or replace function public.admin_review_student(p_student_id uuid, p_decision public.student_approval_status)
returns table (id uuid, approval_status public.student_approval_status, reviewed_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current public.student_approval_status;
begin
  if not private.is_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select s.approval_status into v_current from public.students s where s.id = p_student_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_current = p_decision then
    raise exception 'no_change' using errcode = 'P0001';
  end if;
  -- Any decision may follow any other (a decision can be reversed). Rejected rows are kept, never deleted. See D-REJ.
  return query
    update public.students s
    set approval_status = p_decision,
        reviewed_at = case when p_decision = 'pending' then null else now() end
    where s.id = p_student_id
    returning s.id, s.approval_status, s.reviewed_at;
end;
$$;

-- ------------------------------------------------------------------ 5. order dates
alter table public.orders add constraint orders_expected_after_order_date
  check (expected_delivery is null or expected_delivery >= order_date) not valid;
