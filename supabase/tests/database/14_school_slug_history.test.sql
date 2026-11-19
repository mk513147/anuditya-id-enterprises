-- Old school links can never lead to another school (migration 20261019090001, F-14).
begin;
select plan(12);

insert into auth.users (id, email) values ('a0000000-0000-0000-0000-000000000001', 'admin@example.invalid');
select private.provision_administrator('a0000000-0000-0000-0000-000000000001');
insert into public.schools (id, name, slug, code, contact_person, phone, is_active) values
  ('d0000000-0000-4000-8000-0000000000f1', 'First School', 'first-school', 'FST-001', 'Test Person', '9000000001', true),
  ('d0000000-0000-4000-8000-0000000000f2', 'Second School', 'second-school', 'SND-002', 'Test Person', '9000000002', true);

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select lives_ok($$update public.schools set slug = 'first-school-renamed' where id = 'd0000000-0000-4000-8000-0000000000f1'$$, 'the administrator renames a school link');
select is((select school_id from public.school_slug_history where slug = 'first-school'), 'd0000000-0000-4000-8000-0000000000f1'::uuid, 'the old link name is recorded for that school');
select throws_ok($$update public.schools set slug = 'first-school' where id = 'd0000000-0000-4000-8000-0000000000f2'$$, '23505', 'slug_reserved',
  'another school cannot take the old link name');
select throws_ok($$insert into public.schools (name, slug, code, contact_person, phone) values ('Third School', 'first-school', 'THR-003', 'Test Person', '9000000003')$$,
  '23505', 'slug_reserved', 'a new school cannot take it either');
select throws_ok($$update public.schools set slug = 'FIRST-SCHOOL' where id = 'd0000000-0000-4000-8000-0000000000f2'$$, '23505', 'slug_reserved',
  'the reservation is case-insensitive');

set local role anon;
select set_config('request.jwt.claims', '', true);
select is((select school_id from public.resolve_school('first-school')), 'd0000000-0000-4000-8000-0000000000f1'::uuid, 'an old link still opens its own school');
select is((select slug from public.resolve_school('first-school')), 'first-school-renamed', '...and reports the current link name');
select is((select school_id from public.resolve_school('first-school-renamed')), 'd0000000-0000-4000-8000-0000000000f1'::uuid, 'the new link works');
select is((select status from public.resolve_school('never-used')), 'not_found', 'an unknown link is still not_found');
select throws_ok($$select * from public.school_slug_history$$, '42501', null, 'anon cannot read the history');

reset role;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select lives_ok($$update public.schools set slug = 'first-school' where id = 'd0000000-0000-4000-8000-0000000000f1'$$, 'a school may take its own old link name back');
select is((select count(*)::int from public.school_slug_history where slug = 'first-school'), 0, '...which makes it current again (no longer in the history)');

select * from finish();
rollback;
