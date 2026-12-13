-- Student photos from a school's ZIP, simplified (client decision, 13 December 2026): photos are NOT matched to students.
-- The school sends up to 500 photos named with 4-5 digit numbers (other names only when the sender chooses to include
-- them); the administrator downloads the batch as a ZIP and deletes it. Student records are never changed by a batch.
--
-- Replaces the matching and review parts of migration 20261024090001:
--   - dropped: gateway_match_student, admin_review_student_photo_batch, admin_remove_student_photo_upload, the batch
--     status (pending / approved / rejected) and the link from a photo to a student;
--   - new: student_photo_uploads.photo_name (the name the photo gets in the administrator's ZIP), a new
--     gateway_submit_student_photo, and admin_delete_student_photo_batch.
-- Storage is unchanged: photos stay in the private student-photos bucket under batches/<batch id>/<random uuid>.<ext>,
-- the gateway stores and deletes them, and the browser still cannot delete any object (D-RET, tests 05 and 09).

drop function public.gateway_match_student(uuid, text);
drop function public.admin_review_student_photo_batch(uuid, text);
drop function public.admin_remove_student_photo_upload(uuid);
drop function public.gateway_submit_student_photo(uuid, uuid, text, text, text, uuid, text, text);

-- ------------------------------------------------------------------ batches: no review state any more
drop index public.student_photo_batches_pending_idx;
alter table public.student_photo_batches
  drop constraint student_photo_batches_review_consistent,
  drop column status,
  drop column reviewed_at,
  drop column reviewed_by;
drop type public.student_photo_batch_status;

-- ------------------------------------------------------------------ photos: a name instead of a student
alter table public.student_photo_uploads
  drop constraint student_photo_uploads_one_per_student,
  drop constraint student_photo_uploads_path_matches,
  add column photo_name text;
drop index public.student_photo_uploads_student_idx;
-- Rows from migration 25 (if any) keep their file name without the extension; a repeated name gets a short suffix.
with named as (
  select u.id,
         coalesce(nullif(btrim(regexp_replace(u.original_name, '\.(jpe?g|png)$', '', 'i')), ''), u.id::text) as stem,
         row_number() over (partition by u.batch_id, lower(coalesce(nullif(btrim(regexp_replace(u.original_name, '\.(jpe?g|png)$', '', 'i')), ''), u.id::text)) order by u.created_at, u.id) as n
    from public.student_photo_uploads u
)
update public.student_photo_uploads u
   set photo_name = left(named.stem, 100) || case when named.n > 1 then '-' || left(u.id::text, 8) else '' end
  from named where named.id = u.id;
alter table public.student_photo_uploads
  drop column student_id,
  drop column applied_at,
  alter column photo_name set not null,
  add constraint student_photo_uploads_photo_name_check check (
    char_length(photo_name) between 1 and 120
    and photo_name = btrim(photo_name)
    and photo_name !~ '[/\\<>:*?"|[:cntrl:]]'
    and photo_name !~ '[\u202A-\u202E\u2066-\u2069]'
    and photo_name not in ('.', '..')
  ),
  -- The naming rule the client asked for: 4-5 digits. Other names are allowed (the sender chose to include them) and
  -- shown as such to the administrator.
  add column numbered boolean generated always as (photo_name ~ '^[0-9]{4,5}$') stored;
-- One photo per name per batch (case ignored, as on Windows): the names stay unique inside the administrator's ZIP.
create unique index student_photo_uploads_batch_name_key on public.student_photo_uploads (batch_id, lower(photo_name));

comment on table public.student_photo_batches is
  'One ZIP of student photos sent by a school. The administrator downloads it as a ZIP and then deletes it.';
comment on table public.student_photo_uploads is
  'A photo in a batch, named by the school (photo_name). Not linked to any student record.';
comment on column public.student_photo_uploads.photo_name is
  'The file name without extension, as in the school''s ZIP; the administrator''s ZIP uses photo_name plus the stored type''s extension.';

-- ------------------------------------------------------------------ registering a stored photo (the gateway)
-- Re-checks everything: the school is active, the contact fields, the name, the path is batches/<batch>/<uuid>.<ext>,
-- and the object exists with a matching type and a size within the bucket limit. The first photo creates the batch;
-- later ones must name the same school. One photo per name per batch: a retry (or the same name twice) answers
-- 'already_in_batch' with the path that is registered, so the gateway can delete its own extra object.
create function public.gateway_submit_student_photo(
  p_batch_id uuid,
  p_school_id uuid,
  p_contact_person text,
  p_contact_details text,
  p_note text,
  p_photo_name text,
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
  v_photo text := btrim(coalesce(p_photo_name, ''));
  v_path text := btrim(coalesce(p_storage_path, ''));
  v_name text := btrim(coalesce(p_original_name, ''));
  v_school uuid;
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
  if not private.is_safe_file_name(v_name) or char_length(v_photo) not between 1 and 120 or v_photo ~ '[/\\<>:*?"|[:cntrl:]]'
     or v_photo ~ '[\u202A-\u202E\u2066-\u2069]' or v_photo in ('.', '..') then
    raise exception 'invalid_input' using errcode = '22023', detail = 'file name';
  end if;
  if v_path !~ ('^batches/' || p_batch_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png)$') then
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
  -- Locked: photos of one batch register one at a time (the count and the name check stay exact).
  select b.school_id into v_school from public.student_photo_batches b where b.id = p_batch_id for update;
  if v_school <> p_school_id then
    raise exception 'invalid_input' using errcode = '22023', detail = 'batch belongs to another school';
  end if;

  select u.storage_path into v_existing from public.student_photo_uploads u where u.batch_id = p_batch_id and lower(u.photo_name) = lower(v_photo);
  if found then
    return query select 'already_in_batch'::text, v_existing;
    return;
  end if;
  if (select count(*) from public.student_photo_uploads u where u.batch_id = p_batch_id) >= 600 then
    raise exception 'invalid_input' using errcode = '22023', detail = 'too many photos in one batch';
  end if;
  insert into public.student_photo_uploads (batch_id, photo_name, storage_path, original_name, mime_type, size_bytes)
  values (p_batch_id, v_photo, v_path, v_name, v_mime, v_size::integer);
  return query select 'submitted'::text, v_path;
end;
$$;
revoke all on function public.gateway_submit_student_photo(uuid, uuid, text, text, text, text, text, text) from public;
grant execute on function public.gateway_submit_student_photo(uuid, uuid, text, text, text, text, text, text) to service_role;

-- ------------------------------------------------------------------ deleting a batch (the administrator, through the gateway)
-- Deletes the batch and its photo records and returns the stored paths, which the gateway then deletes with the service
-- role. Called WITH THE ADMINISTRATOR'S OWN TOKEN (is_admin() is checked here). A path that a student record uses (a
-- batch approved under migration 25) is kept and not returned.
create function public.admin_delete_student_photo_batch(p_batch_id uuid)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_paths text[];
begin
  if not private.is_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  perform 1 from public.student_photo_batches b where b.id = p_batch_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  select coalesce(array_agg(u.storage_path), '{}') into v_paths from public.student_photo_uploads u where u.batch_id = p_batch_id;
  delete from public.student_photo_batches b where b.id = p_batch_id; -- the photo records go with it (on delete cascade)
  return coalesce((
    select array_agg(p) from unnest(v_paths) p
     where not exists (select 1 from public.students s where s.photo_path = p)
  ), '{}');
end;
$$;
revoke all on function public.admin_delete_student_photo_batch(uuid) from public;
grant execute on function public.admin_delete_student_photo_batch(uuid) to authenticated;
