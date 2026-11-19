-- Retrying a public submission must not create a second record (audit finding F-24).
--
-- A visitor whose request timed out cannot know whether it was stored. Retrying used to create a duplicate pending record
-- (feedback, school file) or fail confusingly. Each submission now carries an identifier the browser generated at random:
--   * student: the random photo object path (the form always uploads a photo; the browser reuses the same path on retry);
--   * school file: the random storage path (already reused by the browser on retry);
--   * feedback: a new optional p_request_id (uuid), stored in a unique column.
-- A repeat of the SAME request returns the ORIGINAL result. A different submission that presents an identifier already
-- used is refused exactly as before (a photo or file can never back two records). Only the original submitter knows these
-- random identifiers, and a replay returns only what that submitter was already shown.
--
-- Signatures and grants of submit_student and submit_school_file are unchanged (create or replace). submit_feedback gains an
-- optional trailing parameter, so it is dropped and re-created with the same grants; existing callers keep working.

-- ------------------------------------------------------------------ student
create or replace function public.submit_student(
  p_school_id uuid,
  p_name text,
  p_father_name text,
  p_mother_name text,
  p_dob date,
  p_class_name text,
  p_section text,
  p_roll_no text,
  p_admission_no text,
  p_address text,
  p_mobile text,
  p_blood_group text default null,
  p_house_name text default null,
  p_house_colour text default null,
  p_bus_route text default null,
  p_bus_stoppage text default null,
  p_photo_path text default null
)
returns table (reference_no text, submitted_at timestamptz, school_name text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_school_name text;
  v_active boolean;
  v_photo text := nullif(btrim(p_photo_path), '');
  v_meta jsonb;
  v_ref text;
  v_at timestamptz;
begin
  -- A repeat of a request that was already stored: same photo object AND the same school, student name and admission
  -- number. Answered before the school check, so a retry still gets its original answer after a later deactivation.
  if v_photo is not null then
    select st.reference_no, st.submitted_at, s.name into v_ref, v_at, v_school_name
      from public.students st join public.schools s on s.id = st.school_id
     where st.photo_path = v_photo and st.school_id = p_school_id
       and st.name = btrim(p_name) and st.admission_no = btrim(p_admission_no);
    if found then
      return query select v_ref, v_at, v_school_name;
      return;
    end if;
  end if;

  select s.name, s.is_active into v_school_name, v_active from public.schools s where s.id = p_school_id;
  if v_school_name is null or not v_active then
    raise exception 'school_unavailable' using errcode = 'P0001';
  end if;

  if v_photo is not null then
    if v_photo !~ '^submissions/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png)$' then
      raise exception 'invalid_photo' using errcode = '22023', detail = 'unexpected photo path';
    end if;
    select o.metadata into v_meta from storage.objects o where o.bucket_id = 'student-photos' and o.name = v_photo;
    if not found then
      raise exception 'photo_not_uploaded' using errcode = 'P0001';
    end if;
    -- Fail closed when Storage has not recorded the type and size. Note: Storage records the uploader's declared
    -- Content-Type; only the size is measured by the server (see docs/audit, finding F-05).
    if v_meta is null or v_meta ->> 'mimetype' is null or coalesce(v_meta ->> 'size', v_meta ->> 'contentLength') is null then
      raise exception 'photo_not_uploaded' using errcode = 'P0001', detail = 'storage metadata missing';
    end if;
    if v_meta ->> 'mimetype' not in ('image/jpeg', 'image/png')
       or coalesce(v_meta ->> 'size', v_meta ->> 'contentLength')::bigint not between 1 and 2097152 then
      raise exception 'invalid_photo' using errcode = '22023', detail = 'photo type or size not allowed';
    end if;
    if exists (select 1 from public.students st where st.photo_path = v_photo) then
      raise exception 'invalid_photo' using errcode = '22023', detail = 'photo already used';
    end if;
  end if;

  begin
    insert into public.students (
      school_id, name, father_name, mother_name, dob, class_name, section, roll_no, admission_no, address, mobile,
      blood_group, house_name, house_colour, bus_route, bus_stoppage, photo_path, approval_status, reviewed_at
    ) values (
      p_school_id, btrim(p_name), btrim(p_father_name), btrim(p_mother_name), p_dob, btrim(p_class_name), upper(btrim(p_section)),
      btrim(p_roll_no), btrim(p_admission_no), btrim(p_address), btrim(p_mobile),
      nullif(btrim(p_blood_group), ''), nullif(btrim(p_house_name), ''), nullif(btrim(p_house_colour), ''),
      nullif(btrim(p_bus_route), ''), nullif(btrim(p_bus_stoppage), ''), v_photo,
      'pending', null
    )
    returning students.reference_no, students.submitted_at into v_ref, v_at;
  exception when unique_violation then
    -- Two copies of the same request arrived together: the other one won. Answer with its record, or refuse.
    if v_photo is not null then
      select st.reference_no, st.submitted_at into v_ref, v_at from public.students st
       where st.photo_path = v_photo and st.school_id = p_school_id
         and st.name = btrim(p_name) and st.admission_no = btrim(p_admission_no);
      if found then
        return query select v_ref, v_at, v_school_name;
        return;
      end if;
      raise exception 'invalid_photo' using errcode = '22023', detail = 'photo already used';
    end if;
    raise;
  end;

  return query select v_ref, v_at, v_school_name;
end;
$$;

-- ------------------------------------------------------------------ school data file
create or replace function public.submit_school_file(
  p_school_id uuid,
  p_contact_person text,
  p_contact_details text,
  p_category public.file_category,
  p_description text,
  p_storage_path text,
  p_original_name text,
  p_instructions text default null
)
returns table (reference_no text, original_name text, file_type public.file_type, size_bytes bigint, uploaded_at timestamptz, school_name text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_school text;
  v_active boolean;
  v_person text := btrim(coalesce(p_contact_person, ''));
  v_contact text := private.normalize_contact(p_contact_details);
  v_description text := btrim(coalesce(p_description, ''));
  v_instructions text := nullif(btrim(coalesce(p_instructions, '')), '');
  v_path text := btrim(coalesce(p_storage_path, ''));
  v_name text := btrim(coalesce(p_original_name, ''));
  v_meta jsonb;
  v_ext text;
  v_size bigint;
begin
  -- A repeat of a request that was already stored (same object, school, contact, category and file name): its original answer.
  return query
    select f.reference_no, f.original_name, f.file_type, f.size_bytes, f.uploaded_at, s.name
      from public.uploaded_files f join public.schools s on s.id = f.school_id
     where f.storage_bucket = 'school-uploads' and f.storage_path = v_path and f.school_id = p_school_id
       and f.contact_person = v_person and f.contact_details is not distinct from v_contact
       and f.category = p_category and f.original_name = v_name;
  if found then
    return;
  end if;

  select s.name, s.is_active into v_school, v_active from public.schools s where s.id = p_school_id;
  if v_school is null or not v_active then
    raise exception 'school_unavailable' using errcode = 'P0001';
  end if;

  if char_length(v_person) not between 2 and 80 or v_person ~ '[<>]' then
    raise exception 'invalid_input' using errcode = '22023', detail = 'contact_person';
  end if;
  if v_contact is null then
    raise exception 'invalid_input' using errcode = '22023', detail = 'contact_details';
  end if;
  if p_category is null then
    raise exception 'invalid_input' using errcode = '22023', detail = 'category';
  end if;
  if char_length(v_description) not between 20 and 1000 then
    raise exception 'invalid_input' using errcode = '22023', detail = 'description';
  end if;
  if v_instructions is not null and char_length(v_instructions) > 1000 then
    raise exception 'invalid_input' using errcode = '22023', detail = 'instructions';
  end if;

  if v_path !~ '^incoming/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(xlsx|xls|csv)$' then
    raise exception 'invalid_file' using errcode = '22023', detail = 'unexpected storage path';
  end if;
  v_ext := substring(v_path from '\.([a-z]+)$');
  if lower(v_name) !~ ('\.' || v_ext || '$') then
    raise exception 'invalid_file' using errcode = '22023', detail = 'file name and stored type differ';
  end if;
  select o.metadata into v_meta from storage.objects o where o.bucket_id = 'school-uploads' and o.name = v_path;
  if not found then
    raise exception 'file_not_uploaded' using errcode = 'P0001';
  end if;
  v_size := nullif(coalesce(v_meta ->> 'size', v_meta ->> 'contentLength'), '')::bigint;
  if v_size is null or v_meta ->> 'mimetype' is null then
    raise exception 'file_not_uploaded' using errcode = 'P0001', detail = 'storage metadata missing';
  end if;
  if v_meta ->> 'mimetype' not in (
       'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel', 'text/csv', 'application/csv'
     ) then
    raise exception 'invalid_file' using errcode = '22023', detail = 'stored type not allowed';
  end if;

  -- The unique index still refuses a DIFFERENT submission that presents an object already used (23505), as before.
  -- A concurrent copy of the SAME request that lost the race gets the winner's answer instead.
  begin
    return query
      insert into public.uploaded_files as f (
        original_name, file_type, size_bytes, storage_bucket, storage_path, storage_state, school_id,
        contact_person, contact_details, category, description, instructions, review_status
      ) values (
        v_name, v_ext::public.file_type, v_size, 'school-uploads', v_path, 'stored', p_school_id,
        v_person, v_contact, p_category, v_description, v_instructions, 'pending'
      )
      returning f.reference_no, f.original_name, f.file_type, f.size_bytes, f.uploaded_at, v_school;
  exception when unique_violation then
    return query
      select f.reference_no, f.original_name, f.file_type, f.size_bytes, f.uploaded_at, s.name
        from public.uploaded_files f join public.schools s on s.id = f.school_id
       where f.storage_bucket = 'school-uploads' and f.storage_path = v_path and f.school_id = p_school_id
         and f.contact_person = v_person and f.contact_details is not distinct from v_contact
         and f.category = p_category and f.original_name = v_name;
    if not found then
      raise;
    end if;
  end;
end;
$$;

-- ------------------------------------------------------------------ feedback
alter table public.feedback add column request_id uuid;
create unique index feedback_request_id_key on public.feedback (request_id) where request_id is not null;
comment on column public.feedback.request_id is 'Random id generated by the browser per submission attempt; a retry with the same id returns the original row (F-24).';

drop function public.submit_feedback(text, text, integer, text);
create function public.submit_feedback(p_name text, p_organization text, p_rating integer, p_message text, p_request_id uuid default null)
returns table (id uuid, status public.feedback_status)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if p_request_id is not null then
    -- Only the status is returned for a repeat (never the stored text), exactly what the original call returned.
    return query select f.id, f.status from public.feedback f where f.request_id = p_request_id;
    if found then
      return;
    end if;
  end if;
  if p_rating is null or p_rating not between 1 and 5 then
    raise exception 'invalid_input' using errcode = '22023', detail = 'rating must be 1 to 5';
  end if;
  begin
    return query
      insert into public.feedback as f (name, organization, rating, message, status, request_id)
      values (btrim(p_name), nullif(btrim(p_organization), ''), p_rating::smallint, btrim(p_message), 'pending', p_request_id)
      returning f.id, f.status;
  exception when unique_violation then
    return query select f.id, f.status from public.feedback f where f.request_id = p_request_id;
    if not found then
      raise;
    end if;
  end;
end;
$$;
revoke all on function public.submit_feedback(text, text, integer, text, uuid) from public;
grant execute on function public.submit_feedback(text, text, integer, text, uuid) to anon, authenticated;
