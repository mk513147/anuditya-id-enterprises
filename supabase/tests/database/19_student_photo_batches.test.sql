-- Student photos from a school's ZIP (migrations 20261024090001 and 20261025090001): NOT matched to students. Stored in a
-- batch by the gateway only, named by the school (unique per batch), downloaded and then deleted by the administrator.
begin;
select plan(24);

insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'admin@example.invalid'),
  ('b0000000-0000-0000-0000-000000000002', 'stranger@example.invalid');
select private.provision_administrator('a0000000-0000-0000-0000-000000000001');
insert into public.schools (id, name, slug, code, contact_person, phone, is_active) values
  ('d0000000-0000-4000-8000-0000000000a1', 'Photo School', 'photo-school', 'PHO-001', 'Test Person', '9000000001', true),
  ('d0000000-0000-4000-8000-0000000000a2', 'Other School', 'other-school-2', 'OTH-009', 'Test Person', '9000000002', true),
  ('d0000000-0000-4000-8000-0000000000a3', 'Closed School', 'closed-school', 'CLO-001', 'Test Person', '9000000003', false);

set local role service_role;
select set_config('request.jwt.claims', '', true);
insert into storage.objects (bucket_id, name, metadata) values
  ('student-photos', 'batches/e0000000-0000-4000-8000-000000000001/f1111111-1111-4111-8111-111111111111.jpg', '{"size": 2000, "mimetype": "image/jpeg"}'),
  ('student-photos', 'batches/e0000000-0000-4000-8000-000000000001/f2222222-2222-4222-8222-222222222222.png', '{"size": 3000, "mimetype": "image/png"}'),
  ('student-photos', 'batches/e0000000-0000-4000-8000-000000000001/f3333333-3333-4333-8333-333333333333.jpg', '{"size": 2000, "mimetype": "image/jpeg"}'),
  ('student-photos', 'batches/e0000000-0000-4000-8000-000000000001/f4444444-4444-4444-8444-444444444444.jpg', '{"size": 9000000, "mimetype": "image/jpeg"}'),
  ('student-photos', 'batches/e0000000-0000-4000-8000-000000000001/f5555555-5555-4555-8555-555555555555.jpg', '{"size": 2000, "mimetype": "image/png"}');

-- ------------------------------------------------------------------ registering (the gateway)
select is((select status from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  '0412', 'batches/e0000000-0000-4000-8000-000000000001/f1111111-1111-4111-8111-111111111111.jpg', '0412.jpg')),
  'submitted', 'the first photo creates the batch');
select is((select registered_path from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  '0412', 'batches/e0000000-0000-4000-8000-000000000001/f3333333-3333-4333-8333-333333333333.jpg', '0412.jpg')),
  'batches/e0000000-0000-4000-8000-000000000001/f1111111-1111-4111-8111-111111111111.jpg', 'a retry answers with the registered path (the gateway deletes its extra copy)');
select is((select status from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  'Wall (9)', 'batches/e0000000-0000-4000-8000-000000000001/f2222222-2222-4222-8222-222222222222.png', 'Wall (9).png')),
  'submitted', 'another name (the sender chose to include it) joins the same batch');
select is((select status from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  'WALL (9)', 'batches/e0000000-0000-4000-8000-000000000001/f3333333-3333-4333-8333-333333333333.jpg', 'WALL (9).jpg')),
  'already_in_batch', 'names are unique per batch, case ignored');
select throws_ok($$select * from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  'x', 'submissions/a1111111-1111-4111-8111-111111111111.jpg', 'x.jpg')$$, '22023', 'invalid_image', 'only a path inside this batch''s folder');
select throws_ok($$select * from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  '../1234', 'batches/e0000000-0000-4000-8000-000000000001/f3333333-3333-4333-8333-333333333333.jpg', '1234.jpg')$$, '22023', 'invalid_input', 'a name with a folder part is refused');
select throws_ok($$select * from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  '7777', 'batches/e0000000-0000-4000-8000-000000000001/f9999999-9999-4999-8999-999999999999.jpg', '7777.jpg')$$, 'P0001', 'image_not_uploaded', 'the object must exist');
select throws_ok($$select * from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  '7777', 'batches/e0000000-0000-4000-8000-000000000001/f4444444-4444-4444-8444-444444444444.jpg', '7777.jpg')$$, '22023', 'invalid_image', 'an object over 2 MB is refused');
select throws_ok($$select * from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a1', 'Mrs Rao', '9999999999', null,
  '7777', 'batches/e0000000-0000-4000-8000-000000000001/f5555555-5555-4555-8555-555555555555.jpg', '7777.jpg')$$, '22023', 'invalid_image', 'the stored type must match the extension');
select throws_ok($$select * from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-0000000000a2', 'Mrs Rao', '9999999999', null,
  '7777', 'batches/e0000000-0000-4000-8000-000000000001/f3333333-3333-4333-8333-333333333333.jpg', '7777.jpg')$$, '22023', 'invalid_input', 'another school cannot add to this batch');
select throws_ok($$select * from public.gateway_submit_student_photo('e0000000-0000-4000-8000-000000000002', 'd0000000-0000-4000-8000-0000000000a3', 'Mrs Rao', '9999999999', null,
  '7777', 'batches/e0000000-0000-4000-8000-000000000002/f3333333-3333-4333-8333-333333333333.jpg', '7777.jpg')$$, 'P0001', 'school_unavailable', 'an inactive school is refused');
reset role;
select is((select count(*)::integer from public.student_photo_uploads), 2, 'two photos in the batch');
select is((select array_agg(numbered order by photo_name) from public.student_photo_uploads), array[true, false], '4-5 digit names are marked as numbered, others are not');
select is((select count(*)::integer from information_schema.columns where table_schema = 'public' and table_name = 'student_photo_uploads' and column_name = 'student_id'), 0,
  'photos are not linked to students any more');

-- ------------------------------------------------------------------ who may do what
set local role anon;
select throws_ok($$select * from public.student_photo_batches$$, '42501', null, 'anon cannot read batches');
select throws_ok($$select public.admin_delete_student_photo_batch('e0000000-0000-4000-8000-000000000001')$$, '42501', null, 'anon cannot delete a batch');
reset role;
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::integer from public.student_photo_uploads), 0, 'a signed-in non-administrator sees no batch photos');
select throws_ok($$select public.admin_delete_student_photo_batch('e0000000-0000-4000-8000-000000000001')$$, '42501', 'not_authorized', 'a non-administrator cannot delete a batch');
select throws_ok($$select * from public.gateway_submit_student_photo(null, null, null, null, null, null, null, null)$$, '42501', null, 'only the gateway registers photos');
reset role;

-- ------------------------------------------------------------------ the administrator
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::integer from public.student_photo_uploads), 2, 'the administrator sees the batch photos');
select is((select cardinality(public.admin_delete_student_photo_batch('e0000000-0000-4000-8000-000000000001'))), 2, 'deleting a batch returns its two paths (the gateway deletes them)');
select is((select count(*)::integer from public.student_photo_batches), 0, 'the batch is gone');
select is((select count(*)::integer from public.student_photo_uploads), 0, 'and its photo records with it');
select throws_ok($$select public.admin_delete_student_photo_batch('e0000000-0000-4000-8000-000000000001')$$, 'P0002', 'not_found', 'a deleted batch cannot be deleted twice');
reset role;

select * from finish();
rollback;
