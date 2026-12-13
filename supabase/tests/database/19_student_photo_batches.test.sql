-- Student photos from a school's ZIP (migration 20261024090001): matched by admission number within the school, stored
-- in a pending batch by the gateway only, applied to the students only when the administrator approves the batch.
begin;
select plan(29);

insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'admin@example.invalid'),
  ('b0000000-0000-0000-0000-000000000002', 'stranger@example.invalid');
select private.provision_administrator('a0000000-0000-0000-0000-000000000001');
insert into public.schools (id, name, slug, code, contact_person, phone, is_active) values
  ('d0000000-0000-4000-8000-0000000000a1', 'Photo School', 'photo-school', 'PHO-001', 'Test Person', '9000000001', true),
  ('d0000000-0000-4000-8000-0000000000a2', 'Other School', 'other-school-2', 'OTH-009', 'Test Person', '9000000002', true);

set local role service_role;
select set_config('request.jwt.claims', '', true);
insert into storage.objects (bucket_id, name, metadata) values
  ('student-photos', 'submissions/a1111111-1111-4111-8111-111111111111.jpg', '{"size": 1000, "mimetype": "image/jpeg"}'),
  ('student-photos', 'submissions/a2222222-2222-4222-8222-222222222222.jpg', '{"size": 1000, "mimetype": "image/jpeg"}'),
  ('student-photos', 'submissions/a3333333-3333-4333-8333-333333333333.jpg', '{"size": 1000, "mimetype": "image/jpeg"}'),
  ('student-photos', 'submissions/a4444444-4444-4444-8444-444444444444.jpg', '{"size": 1000, "mimetype": "image/jpeg"}'),
  ('student-photos', 'submissions/a5555555-5555-4555-8555-555555555555.jpg', '{"size": 1000, "mimetype": "image/jpeg"}');
select * from public.submit_student('d0000000-0000-4000-8000-0000000000a1', 'Asha Verma', 'F', 'M', date '2012-01-01', 'Class 6', 'A', '1', 'ADM/101',
  '1 Sample Road, Demo Town', '9000000011', null, null, null, null, null, 'submissions/a1111111-1111-4111-8111-111111111111.jpg');
select * from public.submit_student('d0000000-0000-4000-8000-0000000000a1', 'Ravi Das', 'F', 'M', date '2012-01-01', 'Class 6', 'A', '2', 'ADM-102',
  '1 Sample Road, Demo Town', '9000000012', null, null, null, null, null, 'submissions/a2222222-2222-4222-8222-222222222222.jpg');
-- The same admission number twice in one school (a resubmitted form): ambiguous.
select * from public.submit_student('d0000000-0000-4000-8000-0000000000a1', 'Twin One', 'F', 'M', date '2012-01-01', 'Class 6', 'A', '3', 'DUP-1',
  '1 Sample Road, Demo Town', '9000000013', null, null, null, null, null, 'submissions/a3333333-3333-4333-8333-333333333333.jpg');
select * from public.submit_student('d0000000-0000-4000-8000-0000000000a1', 'Twin Two', 'F', 'M', date '2012-01-01', 'Class 6', 'A', '4', 'DUP-1',
  '1 Sample Road, Demo Town', '9000000014', null, null, null, null, null, 'submissions/a4444444-4444-4444-8444-444444444444.jpg');
-- Another school's student with the same number as ADM-102.
select * from public.submit_student('d0000000-0000-4000-8000-0000000000a2', 'Elsewhere', 'F', 'M', date '2012-01-01', 'Class 6', 'A', '1', 'ADM-102',
  '1 Sample Road, Demo Town', '9000000015', null, null, null, null, null, 'submissions/a5555555-5555-4555-8555-555555555555.jpg');
reset role;

create temp table ids as select admission_no, school_id, id from public.students;
grant select on ids to service_role, authenticated;

-- ------------------------------------------------------------------ matching
set local role service_role;
select is((select status from public.gateway_match_student('d0000000-0000-4000-8000-0000000000a1', 'adm/101')), 'matched', 'case is ignored');
select is((select student_id from public.gateway_match_student('d0000000-0000-4000-8000-0000000000a1', ' ADM-102 ')),
  (select id from ids where admission_no = 'ADM-102' and school_id = 'd0000000-0000-4000-8000-0000000000a1'), 'the student of THIS school, never another school''s');
select is((select status from public.gateway_match_student('d0000000-0000-4000-8000-0000000000a1', 'DUP-1')), 'ambiguous', 'two records with one number: ambiguous, nothing attached');
select is((select status from public.gateway_match_student('d0000000-0000-4000-8000-0000000000a1', 'NOPE-1')), 'not_matched', 'unknown number: not matched');
select throws_ok($$select * from public.gateway_match_student('d0000000-0000-4000-8000-0000000000a1', 'bad name!')$$, '22023', 'invalid_input', 'only valid admission numbers');
reset role;
update public.students set approval_status = 'rejected', reviewed_at = now() where admission_no = 'DUP-1' and name = 'Twin Two';
set local role service_role;
select is((select status from public.gateway_match_student('d0000000-0000-4000-8000-0000000000a1', 'DUP-1')), 'matched', 'a rejected record does not count');

-- ------------------------------------------------------------------ registering (the gateway)
insert into storage.objects (bucket_id, name, metadata)
select 'student-photos', 'batches/e0000000-0000-4000-8000-000000000001/' || id || '.jpg', '{"size": 2000, "mimetype": "image/jpeg"}'
  from ids where school_id = 'd0000000-0000-4000-8000-0000000000a1' and admission_no in ('ADM/101', 'ADM-102');
select is((select status from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  (select id from ids where admission_no = 'ADM/101'), 'batches/e0000000-0000-4000-8000-000000000001/' || (select id from ids where admission_no = 'ADM/101') || '.jpg', 'ADM_101.jpg')),
  'submitted', 'the first photo creates the batch');
select is((select status from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  (select id from ids where admission_no = 'ADM/101'), 'batches/e0000000-0000-4000-8000-000000000001/' || (select id from ids where admission_no = 'ADM/101') || '.jpg', 'ADM_101.jpg')),
  'already_in_batch', 'a retry registers nothing new');
select is((select status from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  (select id from ids where admission_no = 'ADM-102' and school_id = 'd0000000-0000-4000-8000-0000000000a1'),
  'batches/e0000000-0000-4000-8000-000000000001/' || (select id from ids where admission_no = 'ADM-102' and school_id = 'd0000000-0000-4000-8000-0000000000a1') || '.jpg', 'ADM-102.jpg')),
  'submitted', 'a second student joins the same batch');
select throws_ok(format($$select * from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  %L, 'batches/e0000000-0000-4000-8000-000000000001/' || %L || '.jpg', 'x.jpg')$$,
  (select id from ids where school_id = 'd0000000-0000-4000-8000-0000000000a2'), (select id from ids where school_id = 'd0000000-0000-4000-8000-0000000000a2')),
  '22023', 'invalid_input', 'a student of another school is refused');
select throws_ok(format($$select * from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  %L, 'submissions/a1111111-1111-4111-8111-111111111111.jpg', 'x.jpg')$$, (select id from ids where admission_no = 'ADM/101')),
  '22023', 'invalid_image', 'only the batch path for that student is accepted');
select throws_ok(format($$select * from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000009', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  %L, 'batches/e0000000-0000-4000-8000-000000000009/' || %L || '.jpg', 'x.jpg')$$, (select id from ids where admission_no = 'ADM/101'), (select id from ids where admission_no = 'ADM/101')),
  'P0001', 'image_not_uploaded', 'the object must exist');
select throws_ok(format($$select * from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a2', 'Mrs Rao', '9999999999', null,
  %L, 'batches/e0000000-0000-4000-8000-000000000001/' || %L || '.jpg', 'x.jpg')$$,
  (select id from ids where school_id = 'd0000000-0000-4000-8000-0000000000a2'), (select id from ids where school_id = 'd0000000-0000-4000-8000-0000000000a2')),
  'P0001', 'image_not_uploaded', 'another school cannot add to this batch (its object does not exist either)');
reset role;
select is((select photo_path from public.students where admission_no = 'ADM/101'), 'submissions/a1111111-1111-4111-8111-111111111111.jpg', 'pending: the student''s photo is unchanged');
select is((select count(*)::integer from public.student_photo_uploads), 2, 'two photos in the batch');

-- ------------------------------------------------------------------ who may do what
set local role anon;
select throws_ok($$select * from public.gateway_match_student('d0000000-0000-4000-8000-0000000000a1', 'ADM-102')$$, '42501', null, 'anon cannot probe admission numbers');
select throws_ok($$select * from public.student_photo_batches$$, '42501', null, 'anon cannot read batches');
select throws_ok($$select * from public.admin_review_student_photo_batch('e0000000-0000-4000-8000-000000000001', 'approved')$$, '42501', null, 'anon cannot review');
reset role;
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::integer from public.student_photo_uploads), 0, 'a signed-in non-administrator sees no batch photos');
select throws_ok($$select * from public.admin_review_student_photo_batch('e0000000-0000-4000-8000-000000000001', 'approved')$$, '42501', 'not_authorized', 'a non-administrator cannot review');
select throws_ok($$select * from public.gateway_submit_student_photo(null, null, null, null, null, null, null, null)$$, '42501', null, 'only the gateway registers photos');
reset role;

-- ------------------------------------------------------------------ the administrator
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::integer from public.student_photo_uploads), 2, 'the administrator sees the batch photos');
select is((select admin_remove_student_photo_upload((select id from public.student_photo_uploads where original_name = 'ADM-102.jpg')) like 'batches/%'), true,
  'a single photo can be removed from a pending batch (its path is returned for deletion)');
select is((select applied from public.admin_review_student_photo_batch('e0000000-0000-4000-8000-000000000001', 'approved')), 1, 'approving applies the remaining photo');
select throws_ok($$select * from public.admin_review_student_photo_batch('e0000000-0000-4000-8000-000000000001', 'rejected')$$, 'P0001', 'no_change', 'a reviewed batch cannot be reviewed again');
reset role;
select ok((select photo_path from public.students where admission_no = 'ADM/101') like 'batches/e0000000-0000-4000-8000-000000000001/%.jpg', 'the student now has the school''s photo');
select is((select photo_original_name from public.students where admission_no = 'ADM/101'), 'ADM_101.jpg', 'with the file name from the ZIP');
select is((select photo_path from public.students where admission_no = 'ADM-102' and school_id = 'd0000000-0000-4000-8000-0000000000a1'),
  'submissions/a2222222-2222-4222-8222-222222222222.jpg', 'the removed photo was not applied');
set local role service_role;
select throws_ok(format($$select * from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  %L, 'batches/e0000000-0000-4000-8000-000000000001/' || %L || '.jpg', 'ADM-102.jpg')$$,
  (select id from ids where admission_no = 'ADM-102' and school_id = 'd0000000-0000-4000-8000-0000000000a1'), (select id from ids where admission_no = 'ADM-102' and school_id = 'd0000000-0000-4000-8000-0000000000a1')),
  'P0001', 'batch_closed', 'a reviewed batch accepts no more photos');
reset role;

select * from finish();
rollback;
