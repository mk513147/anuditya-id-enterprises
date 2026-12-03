-- Uploaded images for services and feedback (migration 20261021090001), as changed by the submission gateway
-- (migration 20261022090001): private bucket, uploads only through the gateway (service_role) after server-side
-- validation, administrator-only service images, feedback photos that stay private until approved, metadata, retries,
-- no visitor image links, and records that only have an old link or no image at all.
begin;
select plan(56);

insert into auth.users (id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'admin@example.invalid'),
  ('b0000000-0000-0000-0000-000000000002', 'stranger@example.invalid');
select private.provision_administrator('a0000000-0000-0000-0000-000000000001');
insert into public.services (id, slug, title, tagline, category, description, image_url, icon, enabled, display_order) values
  ('5e000000-0000-4000-8000-000000000001', 'svc-upload', 'Upload Service', 'Tag', 'id-cards', 'A service that gets an uploaded image.', 'https://example.invalid/old.jpg', 'id-card', true, 1),
  ('5e000000-0000-4000-8000-000000000002', 'svc-hidden', 'Hidden Service', 'Tag', 'id-cards', 'A disabled service with an uploaded image.', null, 'id-card', false, 2),
  ('5e000000-0000-4000-8000-000000000003', 'svc-link', 'Link Only Service', 'Tag', 'id-cards', 'An old service that only has an image link.', 'https://example.invalid/link.jpg', 'id-card', true, 3);
-- A feedback row from before migration 20261022090001 that carries a visitor image link (kept, never shown publicly).
insert into public.feedback (name, rating, message, status, image_url) values ('Legacy Link', 5, 'An old entry with an image link.', 'approved', 'https://example.invalid/legacy.jpg');

-- ------------------------------------------------------------------ bucket
select is((select public from storage.buckets where id = 'content-images'), false, 'the content-images bucket is private');
select is((select file_size_limit from storage.buckets where id = 'content-images'), 5242880::bigint, '5 MB per image');
select is((select allowed_mime_types from storage.buckets where id = 'content-images'), array['image/jpeg', 'image/png', 'image/webp'], 'JPEG, PNG and WebP only');

-- ------------------------------------------------------------------ anonymous storage access: none at all
set local role anon;
select set_config('request.jwt.claims', '', true);
select throws_ok($$insert into storage.objects (bucket_id, name, metadata) values ('content-images', 'services/5e000000-0000-4000-8000-000000000001/11111111-1111-4111-8111-111111111111.jpg', '{"size": 10, "mimetype": "image/jpeg"}')$$,
  '42501', null, 'anon cannot upload into a service folder');
select throws_ok($$insert into storage.objects (bucket_id, name, metadata) values ('content-images', 'feedback/f1111111-1111-4111-8111-111111111111/f1111111-1111-4111-8111-111111111111.jpg', '{"size": 2000, "mimetype": "image/jpeg"}')$$,
  '42501', null, 'anon cannot upload a feedback photo directly (only the gateway stores validated photos)');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('content-images', 'feedback/../services/x.jpg')$$, '42501', null, 'a traversal path is refused');
select throws_ok($$select * from public.submit_feedback('Direct', null, 5, 'Calling the function directly.')$$, '42501', null, 'anon cannot call submit_feedback directly');

-- The gateway stores the validated (re-encoded) photos; object names are chosen by the gateway.
set local role service_role;
insert into storage.objects (bucket_id, name, metadata) values
  ('content-images', 'feedback/f1111111-1111-4111-8111-111111111111/f1111111-1111-4111-8111-111111111111.jpg', '{"size": 2000, "mimetype": "image/jpeg"}'),
  ('content-images', 'feedback/f2222222-2222-4222-8222-222222222222/f2222222-2222-4222-8222-222222222222.png', '{"size": 2000, "mimetype": "image/png"}'),
  ('content-images', 'feedback/f3333333-3333-4333-8333-333333333333/f3333333-3333-4333-8333-333333333333.webp', '{"size": 2000, "mimetype": "image/webp"}'),
  ('content-images', 'feedback/f4444444-4444-4444-8444-444444444444/f4444444-4444-4444-8444-444444444444.jpg', '{"size": 2000, "mimetype": "image/png"}');
set local role anon;
select is((select count(*)::int from storage.objects where bucket_id = 'content-images'), 0, 'anon cannot read or list feedback photos that are not approved');
with d as (delete from storage.objects where bucket_id = 'content-images' returning 1) select is((select count(*)::int from d), 0, 'anon cannot delete objects');
with d as (update storage.objects set name = name where bucket_id = 'content-images' returning 1) select is((select count(*)::int from d), 0, 'anon cannot overwrite objects');

-- ------------------------------------------------------------------ feedback submissions (by the gateway)
set local role service_role;
select lives_ok($$select * from public.submit_feedback('Asha Teacher', null, 5, 'Very good ID cards, thank you.', 'f1111111-1111-4111-8111-111111111111',
  'feedback/f1111111-1111-4111-8111-111111111111/f1111111-1111-4111-8111-111111111111.jpg', 'Annual Function 2026 – स्कूल.jpg')$$, 'feedback with an uploaded photo is accepted');
select is((select count(*)::int from public.submit_feedback('Asha Teacher', null, 5, 'Very good ID cards, thank you.', 'f1111111-1111-4111-8111-111111111111',
  'feedback/f1111111-1111-4111-8111-111111111111/f1111111-1111-4111-8111-111111111111.jpg', 'Annual Function 2026 – स्कूल.jpg')), 1,
  'a retry with the same request id is answered (and creates nothing new; counted below)');
select lives_ok($$select * from public.submit_feedback('Ravi Kumar', 'Sunrise School', 4, 'Good work on the lanyards.', 'f2222222-2222-4222-8222-222222222222',
  'feedback/f2222222-2222-4222-8222-222222222222/f2222222-2222-4222-8222-222222222222.png', 'lanyard.png')$$, 'a second visitor attaches a PNG');
select lives_ok($$select * from public.submit_feedback('Plain Person', null, 3, 'No picture, just words, thank you.')$$, 'the four-argument call (no photo) still works');
select is((select count(*)::int from pg_proc p, unnest(p.proargnames) a where p.proname = 'submit_feedback' and a ~ 'url'), 0,
  'submit_feedback has no image-link parameter any more (SR-04)');
select throws_ok($$select * from public.submit_feedback(p_name => 'Link', p_organization => null, p_rating => 5, p_message => 'Trying to send a link.', p_image_url => 'https://evil.invalid/a.jpg')$$,
  '42883', null, 'an image link cannot be sent, not even by naming the old parameter');
select throws_ok($$select * from public.submit_feedback('Thief', null, 5, 'Attaching someone else upload.', 'f9999999-9999-4999-8999-999999999999',
  'feedback/f3333333-3333-4333-8333-333333333333/f3333333-3333-4333-8333-333333333333.webp', 'a.webp')$$, '22023', 'invalid_image', 'an object outside this submission''s own folder cannot be attached');
select throws_ok($$select * from public.submit_feedback('No Id', null, 5, 'An upload without a request id.', null,
  'feedback/f3333333-3333-4333-8333-333333333333/f3333333-3333-4333-8333-333333333333.webp', 'a.webp')$$, '22023', 'invalid_image', 'an upload needs its request id');
select throws_ok($$select * from public.submit_feedback('Disguised', null, 5, 'Stored type does not match.', 'f4444444-4444-4444-8444-444444444444',
  'feedback/f4444444-4444-4444-8444-444444444444/f4444444-4444-4444-8444-444444444444.jpg', 'x.jpg')$$, '22023', 'invalid_image', 'a .jpg object stored as PNG is refused');
select throws_ok($$select * from public.submit_feedback('Missing', null, 5, 'The object was never uploaded.', 'f5555555-5555-4555-8555-555555555555',
  'feedback/f5555555-5555-4555-8555-555555555555/f5555555-5555-4555-8555-555555555555.jpg', 'x.jpg')$$, 'P0001', 'image_not_uploaded', 'an object that does not exist is refused');
select throws_ok(format($$select * from public.submit_feedback('Bidi', null, 5, 'A file name with a direction override.', 'f3333333-3333-4333-8333-333333333333',
  'feedback/f3333333-3333-4333-8333-333333333333/f3333333-3333-4333-8333-333333333333.webp', %L)$$, 'photo' || chr(8238) || 'gpj.webp'), '22023', 'invalid_input',
  'a file name with a bidirectional override character is refused');
select throws_ok($$select * from public.submit_feedback('Slash', null, 5, 'A file name with a path in it.', 'f3333333-3333-4333-8333-333333333333',
  'feedback/f3333333-3333-4333-8333-333333333333/f3333333-3333-4333-8333-333333333333.webp', '../a.webp')$$, '22023', 'invalid_input', 'a file name with a path separator is refused');
set local role anon;
select is((select count(*)::int from public.list_approved_feedback(100) where image_path is not null), 0, 'nothing with a photo is public while pending');
select throws_ok($$select image_path from public.feedback$$, '42501', null, 'anon cannot read feedback records');
reset role;

select is((select count(*)::int from public.feedback where request_id = 'f1111111-1111-4111-8111-111111111111'), 1, 'the retried submission exists once');
select is((select status::text || '|' || image_original_name || '|' || image_mime_type || '|' || image_size_bytes from public.feedback where request_id = 'f1111111-1111-4111-8111-111111111111'),
  'pending|Annual Function 2026 – स्कूल.jpg|image/jpeg|2000', 'pending, with the original name (Unicode, spaces), type and size from storage');
select is((select count(*)::int from public.feedback where name = 'Plain Person' and image_url is null and image_path is null), 1, 'a feedback without a photo is stored as before');
select is((select count(*)::int from public.feedback where image_url is not null), 1, 'the legacy link row is kept untouched (nothing deleted)');

-- ------------------------------------------------------------------ approval gates public reads
update public.feedback set status = 'approved' where request_id = 'f1111111-1111-4111-8111-111111111111';
update public.feedback set status = 'approved' where name = 'Plain Person';
set local role anon;
select set_config('request.jwt.claims', '', true);
select is((select array_agg(name order by name) from storage.objects where bucket_id = 'content-images'),
  array['feedback/f1111111-1111-4111-8111-111111111111/f1111111-1111-4111-8111-111111111111.jpg'], 'anon can read exactly the approved feedback photo, nothing else');
select is((select count(*)::int from public.list_approved_feedback(100) where image_path is not null), 1, 'the public list returns the approved upload');
select is((select count(*)::int from pg_proc p, unnest(p.proallargtypes) with ordinality t(typ, i) join unnest(p.proargnames) with ordinality n(nm, j) on i = j
            where p.proname = 'list_approved_feedback' and n.nm = 'image_url'), 0, 'the public list no longer has an image_url column (SR-04)');
select is((select count(*)::int from public.list_approved_feedback(100) where name = 'Legacy Link' and image_path is null), 1,
  'the legacy link entry is still listed, without any picture');
select is((select count(*)::int from public.list_approved_feedback(100) where name = 'Plain Person' and image_path is null), 1, 'and image-less feedback as before');
select is((select count(*)::int from public.list_approved_feedback(100) where name = 'Ravi Kumar'), 0, 'pending feedback is not listed');
reset role;
update public.feedback set status = 'rejected' where request_id = 'f1111111-1111-4111-8111-111111111111';
set local role anon;
select is((select count(*)::int from storage.objects where bucket_id = 'content-images'), 0, 'after rejection the photo is private again');
reset role;

-- ------------------------------------------------------------------ service images (administrator only)
set local role anon;
select throws_ok($$select * from public.admin_set_service_image('5e000000-0000-4000-8000-000000000001', 'x', 'x.jpg')$$, '42501', null, 'anon cannot call admin_set_service_image');
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$select * from public.admin_set_service_image('5e000000-0000-4000-8000-000000000001', 'x', 'x.jpg')$$, '42501', 'not_authorized', 'a signed-in non-administrator is refused');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('content-images', 'services/5e000000-0000-4000-8000-000000000001/b1111111-1111-4111-8111-111111111111.jpg')$$, '42501', null,
  'a non-administrator cannot upload service images');
reset role;

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$insert into storage.objects (bucket_id, name, metadata) values ('content-images', 'services/5e000000-0000-4000-8000-000000000001/b0000000-0000-4000-8000-000000000000.jpg', '{"size": 3000, "mimetype": "image/jpeg"}')$$,
  '42501', null, 'the administrator cannot upload directly either: images go through the gateway''s validation');
set local role service_role; -- the gateway stores the validated images
insert into storage.objects (bucket_id, name, metadata) values
  ('content-images', 'services/5e000000-0000-4000-8000-000000000001/b1111111-1111-4111-8111-111111111111.jpg', '{"size": 3000, "mimetype": "image/jpeg"}'),
  ('content-images', 'services/5e000000-0000-4000-8000-000000000001/b2222222-2222-4222-8222-222222222222.webp', '{"size": 3000, "mimetype": "image/webp"}'),
  ('content-images', 'services/5e000000-0000-4000-8000-000000000001/b3333333-3333-4333-8333-333333333333.png', '{"size": 9000000, "mimetype": "image/png"}'),
  ('content-images', 'services/5e000000-0000-4000-8000-000000000002/b4444444-4444-4444-8444-444444444444.jpg', '{"size": 3000, "mimetype": "image/jpeg"}');
set local role authenticated; -- registration runs as the administrator (is_admin() is checked)
select throws_ok($$select * from public.admin_set_service_image('5e000000-0000-4000-8000-000000000003', 'services/5e000000-0000-4000-8000-000000000001/b1111111-1111-4111-8111-111111111111.jpg', 'a.jpg')$$,
  '22023', 'invalid_image', 'an object from another service''s folder is refused');
select throws_ok($$select * from public.admin_set_service_image('5e000000-0000-4000-8000-000000000001', 'services/5e000000-0000-4000-8000-000000000001/b3333333-3333-4333-8333-333333333333.png', 'big.png')$$,
  '22023', 'invalid_image', 'an object over 5 MB (as measured by storage) is refused');
select throws_ok($$select * from public.admin_set_service_image('5e000000-0000-4000-8000-000000000001', 'services/5e000000-0000-4000-8000-000000000001/b9999999-9999-4999-8999-999999999999.jpg', 'a.jpg')$$,
  'P0001', 'image_not_uploaded', 'a missing object is refused');
select throws_ok($$select * from public.admin_set_service_image('5e000000-0000-4000-8000-000000000001', 'services/5e000000-0000-4000-8000-000000000001/b1111111-1111-4111-8111-111111111111.jpg', 'a\b.jpg')$$,
  '22023', 'invalid_input', 'an unsafe original name is refused');
select is((select previous_path from public.admin_set_service_image('5e000000-0000-4000-8000-000000000001',
  'services/5e000000-0000-4000-8000-000000000001/b1111111-1111-4111-8111-111111111111.jpg', 'School Banner.jpg')), null, 'the first uploaded image has no predecessor');
select is((select image_url is null and image_original_name = 'School Banner.jpg' and image_mime_type = 'image/jpeg' and image_size_bytes = 3000 from public.services where id = '5e000000-0000-4000-8000-000000000001'), true,
  'the uploaded image replaces the link; original name, type and size are stored');
select is((select previous_path from public.admin_set_service_image('5e000000-0000-4000-8000-000000000001',
  'services/5e000000-0000-4000-8000-000000000001/b2222222-2222-4222-8222-222222222222.webp', 'Banner v2.webp')),
  'services/5e000000-0000-4000-8000-000000000001/b1111111-1111-4111-8111-111111111111.jpg', 'replacing returns the previous object (kept until the update succeeded)');
with d as (delete from storage.objects where name = 'services/5e000000-0000-4000-8000-000000000001/b2222222-2222-4222-8222-222222222222.webp' returning 1) select is((select count(*)::int from d), 0,
  'the administrator cannot delete an object a record still uses');
with d as (delete from storage.objects where name = 'services/5e000000-0000-4000-8000-000000000001/b1111111-1111-4111-8111-111111111111.jpg' returning 1) select is((select count(*)::int from d), 1,
  'the replaced, now unreferenced object can be removed');
select throws_ok($$update public.services set image_path = null where id = '5e000000-0000-4000-8000-000000000001'$$, '42501', null, 'image columns cannot be written directly');
select lives_ok($$select * from public.admin_set_service_image('5e000000-0000-4000-8000-000000000002', 'services/5e000000-0000-4000-8000-000000000002/b4444444-4444-4444-8444-444444444444.jpg', 'hidden.jpg')$$,
  'a disabled service can have an image');
reset role;

set local role anon;
select set_config('request.jwt.claims', '', true);
select is((select array_agg(name order by name) from storage.objects where bucket_id = 'content-images'),
  array['services/5e000000-0000-4000-8000-000000000001/b2222222-2222-4222-8222-222222222222.webp'], 'anon can read the enabled service''s image, not the disabled one''s');
select is((select array_agg(title || ':' || coalesce(image_path, '-') || ':' || coalesce(image_url, '-') order by title) from public.list_enabled_services()),
  array['Link Only Service:-:https://example.invalid/link.jpg', 'Upload Service:services/5e000000-0000-4000-8000-000000000001/b2222222-2222-4222-8222-222222222222.webp:-'],
  'public list: the link-only service is unchanged, the uploaded image is listed, the disabled service is not');
reset role;

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select is((select previous_path from public.admin_clear_service_image('5e000000-0000-4000-8000-000000000001')),
  'services/5e000000-0000-4000-8000-000000000001/b2222222-2222-4222-8222-222222222222.webp', 'removing the image returns its object for clean-up');
select throws_ok($$select * from public.admin_clear_service_image('5e000000-0000-4000-8000-000000000001')$$, 'P0001', 'no_change', 'removing it again is no_change');
select is((select count(*)::int from storage.objects where bucket_id = 'content-images'), 7, 'the administrator can read every object in the bucket');
reset role;

-- ------------------------------------------------------------------ orphan count
update storage.objects set created_at = now() - interval '2 hours' where bucket_id = 'content-images';
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select is((public.admin_summary() -> 'storage' -> 'byBucket' ->> 'content-images')::int, 4,
  'unreferenced content images are counted (the removed service image and three unused feedback uploads)');
reset role;

select * from finish();
rollback;
