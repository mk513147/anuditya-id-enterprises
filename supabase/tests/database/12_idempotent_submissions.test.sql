-- A retried public submission returns its original result instead of creating a duplicate (migration 20261017090001, F-24).
begin;
select plan(17);

insert into public.schools (id, name, slug, code, contact_person, phone, is_active) values
  ('d0000000-0000-0000-0000-0000000000c1', 'Retry School', 'retry-school', 'RTY-001', 'Test Person', '9000000001', true);

set local role service_role; -- the gateway (migration 20261022090001)
select set_config('request.jwt.claims', '', true);
insert into storage.objects (bucket_id, name, metadata) values
  ('student-photos', 'submissions/c1111111-1111-4111-8111-111111111111.jpg', '{"size": 1000, "mimetype": "image/jpeg"}'),
  ('school-uploads', 'incoming/c2222222-2222-4222-8222-222222222222.csv', '{"size": 300, "mimetype": "text/csv"}');

-- ------------------------------------------------------------------ student
create temp table first_ref on commit drop as
  select reference_no from public.submit_student('d0000000-0000-0000-0000-0000000000c1', 'Retry Student', 'F Name', 'M Name', date '2012-01-01', 'Class 6', 'A', '1', 'ADM-R1',
    '1 Sample Road, Demo Town', '9000000011', null, null, null, null, null, 'submissions/c1111111-1111-4111-8111-111111111111.jpg');
select is((select reference_no from public.submit_student('d0000000-0000-0000-0000-0000000000c1', ' Retry Student ', 'F Name', 'M Name', date '2012-01-01', 'Class 6', 'A', '1', 'ADM-R1',
    '1 Sample Road, Demo Town', '9000000011', null, null, null, null, null, 'submissions/c1111111-1111-4111-8111-111111111111.jpg')),
  (select reference_no from first_ref), 'retrying the same student submission returns the original reference number');
select throws_ok($$select * from public.submit_student('d0000000-0000-0000-0000-0000000000c1', 'Someone Else', 'F Name', 'M Name', date '2012-01-01', 'Class 6', 'A', '2', 'ADM-R2',
    '1 Sample Road, Demo Town', '9000000012', null, null, null, null, null, 'submissions/c1111111-1111-4111-8111-111111111111.jpg')$$,
  '22023', 'invalid_photo', 'a DIFFERENT student presenting the same photo is still refused');
select lives_ok($$select * from public.submit_student('d0000000-0000-0000-0000-0000000000c1', 'Retry Student', 'F Name', 'M Name', date '2012-01-01', 'Class 6', 'A', '1', 'ADM-R1',
    '1 Sample Road, Demo Town', '9000000011')$$, 'without a photo there is no retry key: a new record, as before (the public form always sends a photo)');
reset role;
select is((select count(*)::int from public.students where school_id = 'd0000000-0000-0000-0000-0000000000c1' and photo_path is not null), 1, 'exactly one student record exists for the retried submission');
update public.schools set is_active = false where id = 'd0000000-0000-0000-0000-0000000000c1';
set local role service_role; -- the gateway (migration 20261022090001)
select is((select reference_no from public.submit_student('d0000000-0000-0000-0000-0000000000c1', 'Retry Student', 'F Name', 'M Name', date '2012-01-01', 'Class 6', 'A', '1', 'ADM-R1',
    '1 Sample Road, Demo Town', '9000000011', null, null, null, null, null, 'submissions/c1111111-1111-4111-8111-111111111111.jpg')),
  (select reference_no from first_ref), 'a retry still gets its original answer after the school was deactivated');
select throws_ok($$select * from public.submit_student('d0000000-0000-0000-0000-0000000000c1', 'New Student', 'F Name', 'M Name', date '2012-01-01', 'Class 6', 'A', '3', 'ADM-R3',
    '1 Sample Road, Demo Town', '9000000013')$$, 'P0001', 'school_unavailable', '...while a new submission to the closed school is refused');
reset role;
update public.schools set is_active = true where id = 'd0000000-0000-0000-0000-0000000000c1';
set local role service_role; -- the gateway (migration 20261022090001)

-- ------------------------------------------------------------------ school file
create temp table first_file on commit drop as
  select reference_no from public.submit_school_file('d0000000-0000-0000-0000-0000000000c1', 'Asha Teacher', '+91 98765 43210', 'student_data',
    'A description that is long enough to pass.', 'incoming/c2222222-2222-4222-8222-222222222222.csv', 'list.csv');
select is((select reference_no from public.submit_school_file('d0000000-0000-0000-0000-0000000000c1', 'Asha Teacher', '9876543210', 'student_data',
    'A description that is long enough to pass.', 'incoming/c2222222-2222-4222-8222-222222222222.csv', 'list.csv')),
  (select reference_no from first_file), 'retrying the same file submission returns the original reference (contact compared normalised)');
select throws_ok($$select * from public.submit_school_file('d0000000-0000-0000-0000-0000000000c1', 'Other Person', '9876543210', 'student_data',
    'A description that is long enough to pass.', 'incoming/c2222222-2222-4222-8222-222222222222.csv', 'list.csv')$$,
  '23505', null, 'a DIFFERENT submission presenting the same object is still refused');
reset role;
select is((select count(*)::int from public.uploaded_files where storage_path = 'incoming/c2222222-2222-4222-8222-222222222222.csv'), 1, 'exactly one file record exists');
set local role service_role; -- the gateway (migration 20261022090001)

-- ------------------------------------------------------------------ feedback
create temp table fb on commit drop as
  select id from public.submit_feedback('Asha', null, 5, 'Very good work, thank you.', 'c3333333-3333-4333-8333-333333333333');
select is((select id from public.submit_feedback('Asha', null, 5, 'Very good work, thank you.', 'c3333333-3333-4333-8333-333333333333')),
  (select id from fb), 'retrying feedback with the same request id returns the original row');
select is((select status::text from public.submit_feedback('Changed', null, 1, 'A different message entirely.', 'c3333333-3333-4333-8333-333333333333')),
  'pending', 'a repeat returns only the status, never the stored text');
select isnt((select id from public.submit_feedback('Asha', null, 5, 'Very good work, thank you.', 'c4444444-4444-4444-8444-444444444444')),
  (select id from fb), 'a new request id is a new submission');
select lives_ok($$select * from public.submit_feedback('Asha', null, 5, 'No request id at all.')$$, 'the old four-argument call still works');
select lives_ok($$select * from public.submit_feedback('Asha', null, 5, 'No request id at all.')$$, '...and, without an id, each call is a new submission (as before)');
set local role anon;
select throws_ok($$select request_id from public.feedback$$, '42501', null, 'anon cannot read feedback or its request ids');
reset role;
select is((select count(*)::int from public.feedback where message in ('Very good work, thank you.', 'A different message entirely.', 'No request id at all.')), 4,
  'two retried + one new + two id-less submissions = four rows');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'submit_feedback'), 1,
  'submit_feedback has exactly one signature (no ambiguous overload)');

select * from finish();
rollback;
