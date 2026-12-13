-- Student photos from a school's ZIP (client decision, December 2026: up to 500 photos per ZIP, each named with the
-- student's admission number, each at most 3 MB before compression).
--
-- The school's browser reads the ZIP, takes the admission number from each file name, compresses the photo and sends it
-- to the submission gateway one by one. The gateway matches the photo to a student OF THAT SCHOOL (gateway_match_student),
-- validates and stores it under batches/<batch id>/<student id>.<jpg|png> in the private student-photos bucket, and
-- registers it here (gateway_submit_student_photo). Nothing on the student record changes yet.
--
-- The uploader is not signed in, so the photos wait as one PENDING batch per ZIP. The administrator reviews the batch
-- (new photo next to the current one), may remove single photos, and approves it (each student's photo is replaced) or
-- rejects it (nothing changes; the batch's photos are removed). This is the same "review before use" rule as school
-- images and school data files.
--
-- Additive: no existing table, function or policy changes, and no storage policy is added (the browser still cannot
-- delete any object). The orphan-count in admin_summary only looks at submissions/,
-- so pending batch photos are never reported as abandoned uploads.

create type public.student_photo_batch_status as enum ('pending', 'approved', 'rejected');

create table public.student_photo_batches (
  -- Chosen by the uploader's browser (one per ZIP), so every photo of the ZIP, and every retry, joins the same batch.
  id uuid primary key,
  school_id uuid not null references public.schools (id) on delete restrict,
  contact_person text not null check (char_length(contact_person) between 2 and 80 and contact_person !~ '[<>]'),
  contact_details text not null check (char_length(contact_details) between 3 and 254),
  note text check (note is null or char_length(note) between 1 and 500),
  status public.student_photo_batch_status not null default 'pending',
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles (id) on delete set null,
  constraint student_photo_batches_review_consistent check ((status = 'pending') = (reviewed_at is null))
);
create index student_photo_batches_school_idx on public.student_photo_batches (school_id, created_at desc);
create index student_photo_batches_pending_idx on public.student_photo_batches (created_at) where status = 'pending';

create table public.student_photo_uploads (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.student_photo_batches (id) on delete cascade,
  student_id uuid not null references public.students (id) on delete cascade,
  storage_path text not null unique
    check (storage_path ~ '^batches/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png)$'),
  -- The file name as it was in the ZIP (display only). Same rule as students.photo_original_name, written inline.
  original_name text not null check (
    char_length(original_name) between 1 and 255
    and original_name !~ '[/\\<>[:cntrl:]]'
    and original_name !~ '[‪-‮⁦-⁩]'
    and original_name not in ('.', '..')
  ),
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png')),
  size_bytes integer not null check (size_bytes between 1 and 2097152),
  created_at timestamptz not null default now(),
  applied_at timestamptz,
  constraint student_photo_uploads_one_per_student unique (batch_id, student_id),
  constraint student_photo_uploads_path_matches check (storage_path like 'batches/' || batch_id::text || '/' || student_id::text || '.%')
);
create index student_photo_uploads_student_idx on public.student_photo_uploads (student_id);

alter table public.student_photo_batches enable row level security;
alter table public.student_photo_uploads enable row level security;
revoke all on table public.student_photo_batches, public.student_photo_uploads from anon, authenticated;
grant select on public.student_photo_batches, public.student_photo_uploads to authenticated;
create policy student_photo_batches_admin_select on public.student_photo_batches for select to authenticated using (private.is_admin());
create policy student_photo_uploads_admin_select on public.student_photo_uploads for select to authenticated using (private.is_admin());

comment on table public.student_photo_batches is
  'One ZIP of student photos sent by a school (pending until the administrator approves or rejects it).';
comment on table public.student_photo_uploads is
  'A photo in a batch, already matched to a student of the batch''s school. Applied to the student when the batch is approved.';

-- ------------------------------------------------------------------ 1. matching (the gateway)
-- The student of this school with this admission number: the same rule as the admission-number clash check
-- (migration 20261011150004): case and surrounding spaces ignored, archived and rejected records do not count.
-- 'ambiguous' when two such records exist (for example a parent submitted the form twice): the school is asked to
-- contact us instead of the photo being attached to the wrong record.
create function public.gateway_match_student(p_school_id uuid, p_admission_no text)
returns table (status text, student_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_no text := lower(btrim(coalesce(p_admission_no, '')));
  v_ids uuid[];
begin
  if v_no !~ '^[a-z0-9/-]{1,20}$' then
    raise exception 'invalid_input' using errcode = '22023', detail = 'admission number';
  end if;
  select array_agg(s.id) into v_ids
    from public.students s
   where s.school_id = p_school_id
     and lower(btrim(s.admission_no)) = v_no
     and s.archived_at is null
     and s.approval_status <> 'rejected';
  if v_ids is null then
    return query select 'not_matched'::text, null::uuid;
  elsif cardinality(v_ids) > 1 then
    return query select 'ambiguous'::text, null::uuid;
  else
    return query select 'matched'::text, v_ids[1];
  end if;
end;
$$;
revoke all on function public.gateway_match_student(uuid, text) from public;
grant execute on function public.gateway_match_student(uuid, text) to service_role;

-- ------------------------------------------------------------------ 2. registering a stored photo (the gateway)
-- Re-checks everything: the school is active, the contact fields, the student belongs to the school, the path is exactly
-- batches/<batch>/<student>.<ext>, and the object exists with a matching type and a size within the bucket limit.
-- The first photo creates the batch; later ones must name the same school and the batch must still be pending.
-- One photo per student per batch: a retry answers 'already_in_batch' with the path that is registered.
create function public.gateway_submit_student_photo(
  p_batch_id uuid,
  p_school_id uuid,
  p_contact_person text,
  p_contact_details text,
  p_note text,
  p_student_id uuid,
  p_storage_path text,
  p_original_name text
)
returns table (status text, registered_path text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_active boolean;
  v_person text := btrim(coalesce(p_contact_person, ''));
  v_contact text := private.normalize_contact(p_contact_details);
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_path text := btrim(coalesce(p_storage_path, ''));
  v_name text := btrim(coalesce(p_original_name, ''));
  v_batch public.student_photo_batches%rowtype;
  v_meta jsonb;
  v_mime text;
  v_size bigint;
  v_ext text;
  v_existing text;
begin
  select s.is_active into v_active from public.schools s where s.id = p_school_id;
  if v_active is null or not v_active then
    raise exception 'school_unavailable' using errcode = 'P0001';
  end if;
  if p_batch_id is null or char_length(v_person) not between 2 and 80 or v_person ~ '[<>]' or v_contact is null
     or (v_note is not null and char_length(v_note) > 500) then
    raise exception 'invalid_input' using errcode = '22023', detail = 'batch details';
  end if;
  if not private.is_safe_file_name(v_name) then
    raise exception 'invalid_input' using errcode = '22023', detail = 'file name';
  end if;
  if not exists (select 1 from public.students s where s.id = p_student_id and s.school_id = p_school_id and s.archived_at is null) then
    raise exception 'invalid_input' using errcode = '22023', detail = 'student';
  end if;
  if v_path !~ ('^batches/' || p_batch_id::text || '/' || p_student_id::text || '\.(jpg|png)$') then
    raise exception 'invalid_image' using errcode = '22023', detail = 'unexpected storage path';
  end if;

  select o.metadata into v_meta from storage.objects o where o.bucket_id = 'student-photos' and o.name = v_path;
  if not found then
    raise exception 'image_not_uploaded' using errcode = 'P0001';
  end if;
  v_mime := v_meta ->> 'mimetype';
  v_size := nullif(coalesce(v_meta ->> 'size', v_meta ->> 'contentLength'), '')::bigint;
  v_ext := substring(v_path from '\.([a-z]+)$');
  if v_mime is null or v_size is null
     or not ((v_mime = 'image/jpeg' and v_ext = 'jpg') or (v_mime = 'image/png' and v_ext = 'png'))
     or v_size not between 1 and 2097152 then
    raise exception 'invalid_image' using errcode = '22023', detail = 'stored type or size not allowed';
  end if;

  insert into public.student_photo_batches (id, school_id, contact_person, contact_details, note)
  values (p_batch_id, p_school_id, v_person, v_contact, v_note)
  on conflict (id) do nothing;
  -- Locked: photos of one batch register one at a time, and a review cannot start halfway through a registration.
  select * into v_batch from public.student_photo_batches b where b.id = p_batch_id for update;
  if v_batch.school_id <> p_school_id then
    raise exception 'invalid_input' using errcode = '22023', detail = 'batch belongs to another school';
  end if;
  if v_batch.status <> 'pending' then
    raise exception 'batch_closed' using errcode = 'P0001';
  end if;
  if (select count(*) from public.student_photo_uploads u where u.batch_id = p_batch_id) >= 600 then
    raise exception 'invalid_input' using errcode = '22023', detail = 'too many photos in one batch';
  end if;

  select u.storage_path into v_existing from public.student_photo_uploads u where u.batch_id = p_batch_id and u.student_id = p_student_id;
  if found then
    return query select 'already_in_batch'::text, v_existing;
    return;
  end if;
  insert into public.student_photo_uploads (batch_id, student_id, storage_path, original_name, mime_type, size_bytes)
  values (p_batch_id, p_student_id, v_path, v_name, v_mime, v_size::integer);
  return query select 'submitted'::text, v_path;
end;
$$;
revoke all on function public.gateway_submit_student_photo(uuid, uuid, text, text, text, uuid, text, text) from public;
grant execute on function public.gateway_submit_student_photo(uuid, uuid, text, text, text, uuid, text, text) to service_role;

-- ------------------------------------------------------------------ 3. the administrator's review
-- 'approved': every photo of the batch becomes its student's photo (archived students are skipped); the replaced photos
-- are returned for removal. 'rejected': the batch's photos are unregistered and returned for removal; students are
-- unchanged. Called by the submission gateway WITH THE ADMINISTRATOR'S OWN TOKEN (is_admin() is checked here); the
-- gateway then deletes the returned objects with the service role. The browser still cannot delete any object
-- (retention decision D-RET, tests 05 and 09): no storage policy is added.
create function public.admin_review_student_photo_batch(p_batch_id uuid, p_decision text)
returns table (applied integer, skipped integer, removable_paths text[])
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_status public.student_photo_batch_status;
  v_applied integer := 0;
  v_skipped integer := 0;
  v_paths text[] := '{}';
  r record;
begin
  if not private.is_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if p_decision not in ('approved', 'rejected') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  select b.status into v_status from public.student_photo_batches b where b.id = p_batch_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_status <> 'pending' then
    raise exception 'no_change' using errcode = 'P0001';
  end if;

  if p_decision = 'approved' then
    for r in
      select u.id, u.storage_path, u.original_name, s.id as student_id, s.photo_path as previous, s.archived_at
        from public.student_photo_uploads u join public.students s on s.id = u.student_id
       where u.batch_id = p_batch_id
       order by u.created_at
       for update of s
    loop
      if r.archived_at is not null then
        v_skipped := v_skipped + 1;
        continue;
      end if;
      update public.students s set photo_path = r.storage_path, photo_original_name = r.original_name where s.id = r.student_id;
      update public.student_photo_uploads u set applied_at = now() where u.id = r.id;
      v_applied := v_applied + 1;
      if r.previous is not null and r.previous <> r.storage_path then
        v_paths := v_paths || r.previous;
      end if;
    end loop;
  else
    select coalesce(array_agg(u.storage_path), '{}') into v_paths from public.student_photo_uploads u where u.batch_id = p_batch_id;
    delete from public.student_photo_uploads u where u.batch_id = p_batch_id;
  end if;

  update public.student_photo_batches b
     set status = p_decision::public.student_photo_batch_status, reviewed_at = now(), reviewed_by = auth.uid()
   where b.id = p_batch_id;
  -- Only paths nothing references any more (a previous photo might also be another student's, in theory).
  return query select v_applied, v_skipped, coalesce((
    select array_agg(p) from unnest(v_paths) p
     where not exists (select 1 from public.students s where s.photo_path = p)
       and not exists (select 1 from public.student_photo_uploads u where u.storage_path = p)
  ), '{}');
end;
$$;
revoke all on function public.admin_review_student_photo_batch(uuid, text) from public;
grant execute on function public.admin_review_student_photo_batch(uuid, text) to authenticated;

-- Removes one photo from a PENDING batch (for example a wrong picture); returns its path, which the gateway deletes.
create function public.admin_remove_student_photo_upload(p_upload_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_path text;
  v_status public.student_photo_batch_status;
begin
  if not private.is_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select u.storage_path, b.status into v_path, v_status
    from public.student_photo_uploads u join public.student_photo_batches b on b.id = u.batch_id
   where u.id = p_upload_id
     for update of b;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_status <> 'pending' then
    raise exception 'invalid_status' using errcode = 'P0001';
  end if;
  delete from public.student_photo_uploads u where u.id = p_upload_id;
  return v_path;
end;
$$;
revoke all on function public.admin_remove_student_photo_upload(uuid) from public;
grant execute on function public.admin_remove_student_photo_upload(uuid) to authenticated;
