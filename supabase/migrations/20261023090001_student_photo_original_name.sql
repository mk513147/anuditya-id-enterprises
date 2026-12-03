-- The original file name of a student's photo, as the uploader chose it (e.g. "Mohit Kumar.jpg"), for the administrator.
--
-- Until now the photo was stored under a random name only (submissions/<uuid>.<ext>) and its original name was dropped
-- in the browser. The Storage key does not change: the name is metadata, kept on the student record, readable only by
-- the administrator (students has no public read access). It is never used as a path.
--
-- Additive and backward compatible: existing records keep NULL ("Filename unavailable" in the admin panel); submit_student
-- is unchanged; the submission gateway records the name right after a successful submission through the function below,
-- which only the gateway (service_role) may call. If this migration is not applied yet, the gateway simply cannot record
-- the name and the submission still succeeds.

alter table public.students
  add column photo_original_name text;

-- Same rule as the other stored original names (migration 20261021090001), written inline because a CHECK constraint runs
-- with the writer's privileges: 1–255 characters, no folder separators, angle brackets, control or direction-override
-- characters, not "." or "..".
alter table public.students
  add constraint students_photo_original_name_check check (
    photo_original_name is null or (
      char_length(photo_original_name) between 1 and 255
      and photo_original_name !~ '[/\\<>[:cntrl:]]'
      and photo_original_name !~ '[\u202A-\u202E\u2066-\u2069]'
      and photo_original_name not in ('.', '..')
    )
  );

comment on column public.students.photo_original_name is
  'The photo''s file name as uploaded (administrator only). Display metadata: never a storage path, never proof of the file type.';

-- Records the original name for the student whose photo object is p_photo_path. Only the gateway calls it, right after
-- submit_student succeeded for that object. Write-once: a name already recorded is never replaced (a retry of the same
-- submission is harmless). Returns true when a name was recorded.
create function public.gateway_record_student_photo_name(p_photo_path text, p_original_name text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(coalesce(p_original_name, ''));
begin
  if p_photo_path is null or p_photo_path !~ '^submissions/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png)$' then
    raise exception 'invalid_input' using errcode = '22023', detail = 'photo path';
  end if;
  if not private.is_safe_file_name(v_name) then
    raise exception 'invalid_input' using errcode = '22023', detail = 'file name';
  end if;
  update public.students s
     set photo_original_name = v_name
   where s.photo_path = p_photo_path
     and s.photo_original_name is null;
  return found;
end;
$$;
revoke all on function public.gateway_record_student_photo_name(text, text) from public;
grant execute on function public.gateway_record_student_photo_name(text, text) to service_role;
