-- RPC hardening (migration 20261018090001, F-22). Concurrency itself cannot be exercised here (the emulator has one
-- connection); these tests check the behaviour that the locking change must preserve and the lock modes declared.
begin;
select plan(16);

insert into auth.users (id, email) values ('a0000000-0000-0000-0000-000000000001', 'admin@example.invalid');
select private.provision_administrator('a0000000-0000-0000-0000-000000000001');
insert into public.schools (id, name, slug, code, contact_person, phone, is_active) values
  ('d0000000-0000-4000-8000-0000000000e1', 'Hardening School', 'hardening-school', 'HRD-001', 'Test Person', '9000000001', true);

-- ------------------------------------------------------------------ 1. oversized anonymous input
set local role anon;
select set_config('request.jwt.claims', '', true);
select is((select count(*)::int from public.track_order(repeat('J', 100000), repeat('A', 100000))), 0, 'track_order: a 100 000-character input returns nothing (and does not fail)');
select is((select count(*)::int from public.track_order('JOB-2026-0001', repeat('A', 65))), 0, 'track_order: an over-long code returns nothing');
select is((select status from public.resolve_school(repeat('x', 5000))), 'not_found', 'resolve_school: an oversized slug is simply not found');
select is((select status from public.resolve_school('hardening-school')), 'active', 'resolve_school: a normal slug still resolves');
set local role service_role; -- the duplicate pre-check is gateway-only since migration 20261022090001
select is(public.school_image_already_present('d0000000-0000-4000-8000-0000000000e1', repeat('a', 10000)), false, 'school_image_already_present: oversized input is false');

-- ------------------------------------------------------------------ 2/3. images: lock modes and set-primary decisions
reset role;
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('submit_school_image', 'admin_register_school_image', 'admin_set_primary_school_image')
              and p.prosrc ~* 'from public\.schools s where [^;]* for update;'), 0,
  'no image function takes a full FOR UPDATE lock on the school row any more');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('submit_school_image', 'admin_register_school_image', 'admin_set_primary_school_image')
              and p.prosrc ~* 'for no key update'), 3, '...they lock it FOR NO KEY UPDATE (still serialising each other per school)');

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role service_role; -- the gateway stores the validated uploads
insert into storage.objects (bucket_id, name, metadata) values
  ('school-images', 'schools/d0000000-0000-4000-8000-0000000000e1/e1111111-1111-4111-8111-111111111111.jpg', '{"size": 100, "mimetype": "image/jpeg"}'),
  ('school-images', 'schools/d0000000-0000-4000-8000-0000000000e1/e2222222-2222-4222-8222-222222222222.jpg', '{"size": 100, "mimetype": "image/jpeg"}');
set local role authenticated;
create temp table imgs on commit drop as
  select image_id, is_primary from public.admin_register_school_image('d0000000-0000-4000-8000-0000000000e1', 'schools/d0000000-0000-4000-8000-0000000000e1/e1111111-1111-4111-8111-111111111111.jpg', 'a.jpg', repeat('1', 64))
  union all
  select image_id, is_primary from public.admin_register_school_image('d0000000-0000-4000-8000-0000000000e1', 'schools/d0000000-0000-4000-8000-0000000000e1/e2222222-2222-4222-8222-222222222222.jpg', 'b.jpg', repeat('2', 64));
select is((select count(*)::int from imgs where is_primary), 1, 'registration still makes exactly the first image primary');
select lives_ok($$select * from public.admin_set_primary_school_image((select image_id from imgs where not is_primary))$$, 'an approved image can be made primary');
select is((select count(*)::int from public.school_images where school_id = 'd0000000-0000-4000-8000-0000000000e1' and is_primary), 1, 'still exactly one primary image');
select throws_ok($$select * from public.admin_set_primary_school_image((select image_id from imgs where not is_primary))$$, 'P0001', 'no_change', 'setting the current primary again is no_change');
select lives_ok($$select * from public.admin_review_school_image((select image_id from imgs where is_primary), 'rejected')$$, 'the old primary (no longer primary) can be rejected');
select throws_ok($$select * from public.admin_set_primary_school_image((select image_id from imgs where is_primary))$$, 'P0001', 'not_approved',
  'a rejected image cannot become primary: a clean error read under the lock, not a raw constraint failure');
select throws_ok($$select * from public.admin_set_primary_school_image('99999999-9999-4999-8999-999999999999')$$, 'P0002', 'not_found', 'an unknown image is not_found');

-- ------------------------------------------------------------------ 5. order dates
select throws_ok($$select * from public.admin_create_order('d0000000-0000-4000-8000-0000000000e1', null, 'Student ID Card', 10, date '2026-10-20', date '2026-10-01', null)$$,
  '23514', null, 'a new order cannot be expected before its order date');
select lives_ok($$select * from public.admin_create_order('d0000000-0000-4000-8000-0000000000e1', null, 'Student ID Card', 10, date '2026-10-01', date '2026-10-01', null)$$,
  'same-day delivery is still allowed');

select * from finish();
rollback;
