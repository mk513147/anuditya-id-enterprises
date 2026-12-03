-- Submission gateway support (migration 20261022090001): the server-side rate limiter, gateway-only access to it, and
-- the removal of direct client submission paths. (Concurrency of the counter cannot be exercised here — the emulator has
-- one connection — the update is a single INSERT … ON CONFLICT DO UPDATE, which PostgreSQL serialises per row.)
begin;
select plan(16);

-- ------------------------------------------------------------------ the limiter, as the gateway (service_role)
set local role service_role;
select is(public.gateway_rate_limit_hit('feedback:ip:abc', 3, 3600), true, 'first hit is within the limit');
select is(public.gateway_rate_limit_hit('feedback:ip:abc', 3, 3600), true, 'second hit is within the limit');
select is(public.gateway_rate_limit_hit('feedback:ip:abc', 3, 3600), true, 'third hit reaches the limit');
select is(public.gateway_rate_limit_hit('feedback:ip:abc', 3, 3600), false, 'the fourth hit in the same window is refused');
select is(public.gateway_rate_limit_hit('feedback:ip:abc', 3, 3600), false, '...and stays refused (refused hits still count)');
select is(public.gateway_rate_limit_hit('feedback:ip:other', 3, 3600), true, 'another client key has its own count');
select is(public.gateway_rate_limit_hit('feedback:global', 1, 86400), true, 'a global bucket works the same way');
select throws_ok($$select public.gateway_rate_limit_hit('', 3, 60)$$, '22023', 'invalid_input', 'an empty bucket is refused');
select throws_ok($$select public.gateway_rate_limit_hit('x', 0, 60)$$, '22023', 'invalid_input', 'a limit below one is refused');
select throws_ok($$select public.gateway_rate_limit_hit('x', 1, 0)$$, '22023', 'invalid_input', 'a zero-length window is refused');
select throws_ok($$select public.gateway_rate_limit_hit(repeat('x', 201), 1, 60)$$, '22023', 'invalid_input', 'an over-long bucket is refused');
reset role;

select is((select hits from private.rate_limit_counters where bucket = 'feedback:ip:abc'), 5, 'hits are counted in one row per bucket and window');
select is((select window_start = to_timestamp(floor(extract(epoch from now()) / 3600) * 3600) from private.rate_limit_counters where bucket = 'feedback:ip:abc'), true,
  'windows are aligned fixed windows (a client cannot shift its own window)');
insert into private.rate_limit_counters (bucket, window_start, hits) values ('old:bucket', now() - interval '9 days', 99);
set local role service_role;
select public.gateway_rate_limit_hit('cleanup:trigger', 5, 60);
reset role;
select is((select count(*)::int from private.rate_limit_counters where bucket = 'old:bucket'), 0, 'expired windows are removed as the limiter is used');

-- ------------------------------------------------------------------ clients cannot touch it
set local role anon;
select set_config('request.jwt.claims', '', true);
select throws_ok($$select public.gateway_rate_limit_hit('feedback:ip:abc', 1000, 3600)$$, '42501', null, 'anon cannot call the limiter (cannot reset or inflate counts)');
reset role;
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$select * from private.rate_limit_counters$$, '42501', null, 'a signed-in user cannot read the counters');
reset role;

select * from finish();
rollback;
