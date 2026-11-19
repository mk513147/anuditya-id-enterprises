-- Reference numbers must never be truncated.
--
-- private.format_reference used lpad(number, width, '0'). PostgreSQL's lpad TRUNCATES a longer string to the width, so
-- student #100000 and #100001 both became ANU-YYYY-10000 (orders: JOB-YYYY-1000 from #10000), every later insert
-- collided with the unique index, and public submissions stopped working for good. Sequence values are also consumed by
-- rejected submissions (the BEFORE INSERT trigger runs before CHECK constraints), so anyone could reach the limit.
--
-- Fix: pad to the minimum width, never cut. Numbers already issued are unchanged (they were all within the width).
-- Forward-only: same signature, so the existing grants (service_role only) are kept.

create or replace function private.format_reference(p_prefix text, p_number bigint, p_width integer)
returns text
language sql
stable
set search_path = ''
as $$
  select p_prefix || '-' || to_char(now() at time zone 'Asia/Kolkata', 'YYYY') || '-'
    || case when length(p_number::text) >= p_width then p_number::text else lpad(p_number::text, p_width, '0') end
$$;
revoke all on function private.format_reference(text, bigint, integer) from public;
