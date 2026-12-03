-- Orphaned uploads are counted in all three private buckets (migration 20261020090001, F-08). Counting only.
begin;
select plan(8);

insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'admin@example.invalid'),
  ('b0000000-0000-0000-0000-000000000002', 'stranger@example.invalid');
select private.provision_administrator('a0000000-0000-0000-0000-000000000001');
insert into public.schools (id, name, slug, code, contact_person, phone, is_active) values
  ('d0000000-0000-4000-8000-0000000000b1', 'Orphan School', 'orphan-school', 'ORP-001', 'Test Person', '9000000001', true);

-- A registered school image (referenced), and objects nobody references: old ones count, a fresh one does not.
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role service_role; -- the gateway stores the validated upload (migration 20261022090001)
insert into storage.objects (bucket_id, name, metadata) values
  ('school-images', 'schools/d0000000-0000-4000-8000-0000000000b1/b1111111-1111-4111-8111-111111111111.jpg', '{"size": 100, "mimetype": "image/jpeg"}');
set local role authenticated;
select * from public.admin_register_school_image('d0000000-0000-4000-8000-0000000000b1',
  'schools/d0000000-0000-4000-8000-0000000000b1/b1111111-1111-4111-8111-111111111111.jpg', 'gate.jpg', repeat('b', 64));
reset role;
update storage.objects set created_at = now() - interval '3 hours';
insert into storage.objects (bucket_id, name, metadata, created_at) values
  ('school-images', 'submissions/d0000000-0000-4000-8000-0000000000b1/' || repeat('c', 64) || '.jpg', '{"size": 10, "mimetype": "image/jpeg"}', now() - interval '2 hours'),
  ('school-images', 'schools/d0000000-0000-4000-8000-0000000000b1/b2222222-2222-4222-8222-222222222222.png', '{"size": 10, "mimetype": "image/png"}', now() - interval '2 hours'),
  ('school-images', 'submissions/d0000000-0000-4000-8000-0000000000b1/' || repeat('d', 64) || '.jpg', '{"size": 10, "mimetype": "image/jpeg"}', now()),
  ('student-photos', 'submissions/b3333333-3333-4333-8333-333333333333.jpg', '{"size": 10, "mimetype": "image/jpeg"}', now() - interval '2 hours'),
  ('school-uploads', 'incoming/b4444444-4444-4444-8444-444444444444.csv', '{"size": 10, "mimetype": "text/csv"}', now() - interval '2 hours');

set local role authenticated;
select is((public.admin_summary() -> 'storage' -> 'byBucket' ->> 'school-images')::int, 2,
  'school-images: two old unreferenced objects count (public and administrator folders); the registered one and the fresh one do not');
select is((public.admin_summary() -> 'storage' -> 'byBucket' ->> 'student-photos')::int, 1, 'student-photos are still counted');
select is((public.admin_summary() -> 'storage' -> 'byBucket' ->> 'school-uploads')::int, 1, 'spreadsheets are still counted');
select is((public.admin_summary() -> 'storage' ->> 'unregisteredUploads')::int, 4, 'the total is the sum of the three buckets');
select is((public.admin_summary()::text ~ '(submissions/|schools/|incoming/)'), false, 'the summary contains counts only, never storage paths');
reset role;
select is((select count(*)::int from storage.objects), 6, 'counting deleted nothing');

select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$select public.admin_summary()$$, '42501', 'not_authorized', 'a signed-in non-administrator cannot read the counts');
reset role;
set local role anon;
select throws_ok($$select public.admin_summary()$$, '42501', null, 'anon cannot call admin_summary');

select * from finish();
rollback;
