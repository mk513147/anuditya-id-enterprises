-- Reference numbers keep working past their padding width (regression: lpad used to truncate them).
begin;
select plan(9);

select is(private.format_reference('ANU', 7, 5) ~ '^ANU-[0-9]{4}-00007$', true, 'short numbers are still zero-padded');
select is(private.format_reference('ANU', 99999, 5) ~ '^ANU-[0-9]{4}-99999$', true, 'the last number of the width is unchanged');
select is(private.format_reference('ANU', 100000, 5) ~ '^ANU-[0-9]{4}-100000$', true, 'a number wider than the width is kept whole');
select isnt(private.format_reference('ANU', 100000, 5), private.format_reference('ANU', 100001, 5), 'wider numbers stay distinct');
select is(private.format_reference('JOB', 10000, 4) ~ '^JOB-[0-9]{4}-10000$', true, 'order numbers grow past four digits');

-- End to end: public submissions keep getting unique numbers across the boundary.
insert into public.schools (id, name, slug, code, contact_person, phone, is_active) values
  ('d0000000-0000-0000-0000-0000000000a1', 'Boundary School', 'boundary-school', 'BND-001', 'Test Person', '9000000001', true);
select setval('private.student_reference_seq', 99999, false);
set local role service_role; -- the gateway calls submit_student (migration 20261022090001)
select set_config('request.jwt.claims', '', true);
select lives_ok($$select * from public.submit_student('d0000000-0000-0000-0000-0000000000a1', 'First Student', 'Test Father', 'Test Mother', date '2012-04-12', 'Class 6', 'A', '1', 'B1', '1 Sample Road, Demo Town', '9000000021')$$, 'submission #99999 succeeds');
select lives_ok($$select * from public.submit_student('d0000000-0000-0000-0000-0000000000a1', 'Second Student', 'Test Father', 'Test Mother', date '2012-04-12', 'Class 6', 'A', '2', 'B2', '1 Sample Road, Demo Town', '9000000022')$$, 'submission #100000 succeeds');
select lives_ok($$select * from public.submit_student('d0000000-0000-0000-0000-0000000000a1', 'Third Student', 'Test Father', 'Test Mother', date '2012-04-12', 'Class 6', 'A', '3', 'B3', '1 Sample Road, Demo Town', '9000000023')$$, 'submission #100001 succeeds (it used to collide with #100000)');
reset role;
select is((select array_agg(right(reference_no, 6) order by length(reference_no), reference_no) from public.students where school_id = 'd0000000-0000-0000-0000-0000000000a1'),
  array['-99999', '100000', '100001'], 'the three numbers are distinct and complete');

select * from finish();
rollback;
