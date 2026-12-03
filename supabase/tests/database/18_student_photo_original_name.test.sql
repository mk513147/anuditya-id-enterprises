-- Original file names of student photos (migration 20261023090001): recorded by the gateway only, validated, write-once,
-- readable by the administrator only, never touching the storage key; older records keep NULL.
begin;
select plan(17);

insert into public.schools (id, name, slug, code, contact_person, phone, is_active) values
  ('d0000000-0000-0000-0000-0000000000f1', 'Name School', 'name-school', 'NAM-001', 'Test Person', '9000000001', true);

set local role service_role; -- the gateway
select set_config('request.jwt.claims', '', true);
insert into storage.objects (bucket_id, name, metadata) values
  ('student-photos', 'submissions/f1111111-1111-4111-8111-111111111111.jpg', '{"size": 1000, "mimetype": "image/jpeg"}'),
  ('student-photos', 'submissions/f2222222-2222-4222-8222-222222222222.png', '{"size": 1000, "mimetype": "image/png"}'),
  ('student-photos', 'submissions/f3333333-3333-4333-8333-333333333333.jpg', '{"size": 1000, "mimetype": "image/jpeg"}');
select * from public.submit_student('d0000000-0000-0000-0000-0000000000f1', 'Mohit Kumar', 'F', 'M', date '2012-01-01', 'Class 6', 'A', '1', 'N-1',
  '1 Sample Road, Demo Town', '9000000011', null, null, null, null, null, 'submissions/f1111111-1111-4111-8111-111111111111.jpg');
select * from public.submit_student('d0000000-0000-0000-0000-0000000000f1', 'Priya Singh', 'F', 'M', date '2012-01-01', 'Class 6', 'A', '2', 'N-2',
  '1 Sample Road, Demo Town', '9000000012', null, null, null, null, null, 'submissions/f2222222-2222-4222-8222-222222222222.png');
select * from public.submit_student('d0000000-0000-0000-0000-0000000000f1', 'Old Record', 'F', 'M', date '2012-01-01', 'Class 6', 'A', '3', 'N-3',
  '1 Sample Road, Demo Town', '9000000013', null, null, null, null, null, 'submissions/f3333333-3333-4333-8333-333333333333.jpg');

-- ------------------------------------------------------------------ recording (the gateway)
select is(public.gateway_record_student_photo_name('submissions/f1111111-1111-4111-8111-111111111111.jpg', 'Mohit Kumar.jpg'), true,
  'the gateway records the original name for the student whose photo it stored');
select is(public.gateway_record_student_photo_name('submissions/f2222222-2222-4222-8222-222222222222.png', 'प्रिया सिंह.PNG'), true,
  'Unicode, spaces and the extension''s case are accepted');
select is(public.gateway_record_student_photo_name('submissions/f1111111-1111-4111-8111-111111111111.jpg', 'Someone Else.jpg'), false,
  'write-once: a recorded name is never replaced (a retry or a second call changes nothing)');
select is(public.gateway_record_student_photo_name('submissions/f9999999-9999-4999-8999-999999999999.jpg', 'x.jpg'), false,
  'no student with that photo: nothing is recorded');
select throws_ok($$select public.gateway_record_student_photo_name('submissions/f3333333-3333-4333-8333-333333333333.jpg', '../../etc/passwd')$$,
  '22023', 'invalid_input', 'a name with a folder part is refused (it can never act as a path)');
select throws_ok($$select public.gateway_record_student_photo_name('submissions/f3333333-3333-4333-8333-333333333333.jpg', '<script>.jpg')$$,
  '22023', 'invalid_input', 'angle brackets are refused');
select throws_ok($$select public.gateway_record_student_photo_name('submissions/f3333333-3333-4333-8333-333333333333.jpg', '')$$,
  '22023', 'invalid_input', 'an empty name is refused');
select throws_ok($$select public.gateway_record_student_photo_name('school-images/x.jpg', 'x.jpg')$$,
  '22023', 'invalid_input', 'only a student photo path is accepted');
reset role;

-- ------------------------------------------------------------------ stored values
select is((select photo_original_name from public.students where admission_no = 'N-1'), 'Mohit Kumar.jpg', 'the name is stored exactly (spaces, case)');
select is((select photo_original_name from public.students where admission_no = 'N-2'), 'प्रिया सिंह.PNG', 'Unicode and the extension''s case are stored exactly');
select is((select photo_path from public.students where admission_no = 'N-1'), 'submissions/f1111111-1111-4111-8111-111111111111.jpg', 'the storage key is unchanged (the name is metadata only)');
select is((select photo_original_name from public.students where admission_no = 'N-3'), null::text, 'a record without a recorded name keeps NULL (shown as "Filename unavailable")');
select throws_ok($$update public.students set photo_original_name = 'a/b.jpg' where admission_no = 'N-3'$$, '23514', null,
  'the column itself refuses unsafe names, whoever writes');
update public.students set approval_status = 'approved', reviewed_at = now() where admission_no = 'N-1';
update public.students set approval_status = 'rejected', reviewed_at = now() where admission_no = 'N-2';
select is((select string_agg(photo_original_name, ' | ' order by admission_no) from public.students where admission_no in ('N-1', 'N-2')),
  'Mohit Kumar.jpg | प्रिया सिंह.PNG', 'each name stays with its own student after approval or rejection');

-- ------------------------------------------------------------------ who may see or set it
set local role anon;
select throws_ok($$select public.gateway_record_student_photo_name('submissions/f3333333-3333-4333-8333-333333333333.jpg', 'x.jpg')$$, '42501', null,
  'anon cannot record a name');
select throws_ok($$select photo_original_name from public.students$$, '42501', null, 'anon cannot read student records, so not the name either');
reset role;
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$select public.gateway_record_student_photo_name('submissions/f3333333-3333-4333-8333-333333333333.jpg', 'x.jpg')$$, '42501', null,
  'a signed-in non-administrator cannot record a name');
reset role;

select * from finish();
rollback;
