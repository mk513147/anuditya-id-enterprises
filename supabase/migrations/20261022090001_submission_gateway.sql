-- Public submissions and image uploads go through the server-side gateway (Edge Function `submissions`).
-- Audit findings SR-01 (abuse protection), SR-03 (server-side image validation), SR-04 (no visitor image links).
--
-- Before: anyone holding the public (anon) key could call submit_student / submit_feedback / submit_school_file /
-- submit_school_image directly and insert objects into four Storage folders, as often as they liked, with any bytes
-- labelled as any allowed type. Browser checks and a CAPTCHA in the page could simply be skipped.
-- Now:
--   * Only the gateway (service_role, server-side secret) may call the four public submit functions and store public
--     uploads. The gateway verifies a Cloudflare Turnstile token, applies server-side rate limits (this file, part 1),
--     and validates and re-encodes every image before storing it (signature, full decode, dimensions, size; metadata
--     removed; SHA-256 computed on the server).
--   * Administrator image uploads (service and school images) also go through the gateway's image validation; the
--     administrator's direct Storage insert policies are removed, the administrator functions still check is_admin().
--   * Visitors can no longer send an image link with feedback. Old rows keep their value (nothing is deleted) but it is
--     never returned to the public again.
-- Nothing else changes: reads, RLS on tables, administrator review, delete-unreferenced policies and the public read rule
-- for approved / enabled images are as before.

-- ------------------------------------------------------------------ 1. server-side rate limiting (fixed windows)
create table private.rate_limit_counters (
  bucket text not null check (char_length(bucket) between 1 and 200),
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, window_start)
);
alter table private.rate_limit_counters enable row level security;
revoke all on table private.rate_limit_counters from public, anon, authenticated;
comment on table private.rate_limit_counters is
  'Hit counters per (bucket, fixed time window) for the submission gateway. Buckets hold hashed client keys, never raw IP addresses.';

-- Counts one hit and answers whether it is within the limit. Concurrency-safe: a single INSERT … ON CONFLICT DO UPDATE
-- per call, so simultaneous requests can never both see the same count. A few expired windows are removed on each call.
create function public.gateway_rate_limit_hit(p_bucket text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_start timestamptz;
  v_hits integer;
begin
  if p_bucket is null or char_length(p_bucket) not between 1 and 200
     or p_limit is null or p_limit < 1
     or p_window_seconds is null or p_window_seconds not between 1 and 604800 then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  v_start := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into private.rate_limit_counters as c (bucket, window_start, hits)
  values (p_bucket, v_start, 1)
  on conflict (bucket, window_start) do update set hits = c.hits + 1
  returning c.hits into v_hits;
  delete from private.rate_limit_counters c
   where c.ctid in (select o.ctid from private.rate_limit_counters o where o.window_start < now() - interval '8 days' limit 50);
  return v_hits <= p_limit;
end;
$$;
revoke all on function public.gateway_rate_limit_hit(text, integer, integer) from public;
grant execute on function public.gateway_rate_limit_hit(text, integer, integer) to service_role;

-- ------------------------------------------------------------------ 2. public submit functions: gateway only
revoke execute on function public.submit_student(uuid, text, text, text, date, text, text, text, text, text, text, text, text, text, text, text, text) from anon, authenticated;
grant execute on function public.submit_student(uuid, text, text, text, date, text, text, text, text, text, text, text, text, text, text, text, text) to service_role;

revoke execute on function public.submit_school_file(uuid, text, text, public.file_category, text, text, text, text) from anon, authenticated;
grant execute on function public.submit_school_file(uuid, text, text, public.file_category, text, text, text, text) to service_role;

revoke execute on function public.submit_school_image(uuid, text, text, text, text, text, text) from anon, authenticated;
grant execute on function public.submit_school_image(uuid, text, text, text, text, text, text) to service_role;

-- The duplicate pre-check answered for a checksum the browser supplied; the gateway now computes checksums itself.
revoke execute on function public.school_image_already_present(uuid, text) from anon, authenticated;
grant execute on function public.school_image_already_present(uuid, text) to service_role;

-- ------------------------------------------------------------------ 3. feedback: uploaded photo only (no visitor link)
-- Same behaviour as migration 20261021090001 without p_image_url: an image link can no longer be stored by a visitor.
-- The image_url column stays (old rows are not modified); no client role can write it, and it is no longer returned.
drop function public.submit_feedback(text, text, integer, text, uuid, text, text, text);
create function public.submit_feedback(
  p_name text,
  p_organization text,
  p_rating integer,
  p_message text,
  p_request_id uuid default null,
  p_image_path text default null,
  p_image_name text default null
)
returns table (id uuid, status public.feedback_status)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_path text := nullif(btrim(coalesce(p_image_path, '')), '');
  v_name text := btrim(coalesce(p_image_name, ''));
  v_meta jsonb;
  v_ext text;
  v_mime text;
  v_size bigint;
  v_expected text;
begin
  if p_request_id is not null then
    return query select f.id, f.status from public.feedback f where f.request_id = p_request_id;
    if found then
      return;
    end if;
  end if;
  if p_rating is null or p_rating not between 1 and 5 then
    raise exception 'invalid_input' using errcode = '22023', detail = 'rating must be 1 to 5';
  end if;
  if v_path is not null then
    if p_request_id is null or v_path !~ ('^feedback/' || p_request_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$') then
      raise exception 'invalid_image' using errcode = '22023', detail = 'unexpected storage path';
    end if;
    if not private.is_safe_file_name(v_name) then
      raise exception 'invalid_input' using errcode = '22023', detail = 'image_name';
    end if;
    select o.metadata into v_meta from storage.objects o where o.bucket_id = 'content-images' and o.name = v_path;
    if not found or v_meta is null then
      raise exception 'image_not_uploaded' using errcode = 'P0001';
    end if;
    v_ext := substring(v_path from '\.([a-z]+)$');
    v_mime := v_meta ->> 'mimetype';
    v_size := nullif(coalesce(v_meta ->> 'size', v_meta ->> 'contentLength'), '')::bigint;
    if v_size is null or v_mime is null then
      raise exception 'image_not_uploaded' using errcode = 'P0001', detail = 'storage metadata missing';
    end if;
    v_expected := case v_ext when 'jpg' then 'image/jpeg' when 'png' then 'image/png' else 'image/webp' end;
    if v_mime <> v_expected or v_size not between 1 and 5242880 then
      raise exception 'invalid_image' using errcode = '22023', detail = 'stored type or size not allowed';
    end if;
    if exists (select 1 from public.services s where s.image_path = v_path) then
      raise exception 'invalid_image' using errcode = '22023', detail = 'object already used';
    end if;
  end if;
  begin
    return query
      insert into public.feedback as f (name, organization, rating, message, status, request_id,
                                        image_path, image_original_name, image_mime_type, image_size_bytes, image_uploaded_at)
      values (btrim(p_name), nullif(btrim(p_organization), ''), p_rating::smallint, btrim(p_message), 'pending', p_request_id,
              v_path, case when v_path is not null then v_name end, case when v_path is not null then v_mime end,
              case when v_path is not null then v_size::integer end, case when v_path is not null then now() end)
      returning f.id, f.status;
  exception when unique_violation then
    return query select f.id, f.status from public.feedback f where f.request_id = p_request_id;
    if not found then
      raise;
    end if;
  end;
end;
$$;
revoke all on function public.submit_feedback(text, text, integer, text, uuid, text, text) from public;
grant execute on function public.submit_feedback(text, text, integer, text, uuid, text, text) to service_role;

-- The public list no longer returns image links (old link-only feedback is shown without a picture).
drop function public.list_approved_feedback(integer);
create function public.list_approved_feedback(p_limit integer default 100)
returns table (id uuid, name text, organization text, rating smallint, message text, created_at timestamptz, image_path text)
language sql
stable
security definer
set search_path = ''
as $$
  select f.id, f.name, f.organization, f.rating, f.message, f.created_at, f.image_path
  from public.feedback f
  where f.status = 'approved'
  order by f.created_at desc, f.id
  limit greatest(1, least(coalesce(p_limit, 100), 100))
$$;
revoke all on function public.list_approved_feedback(integer) from public;
grant execute on function public.list_approved_feedback(integer) to anon, authenticated;

-- ------------------------------------------------------------------ 4. storage: no direct uploads by clients
-- Public uploads (photos, spreadsheets, school images, feedback photos) and administrator image uploads are written by
-- the gateway with the service role after validation. Read policies and the delete-unreferenced policies are unchanged.
drop policy "public can upload a submission photo" on storage.objects;
drop policy "public can upload a spreadsheet" on storage.objects;
drop policy "public can submit a school image" on storage.objects;
drop policy "public can attach a feedback image" on storage.objects;
drop policy "administrator can upload school images" on storage.objects;
drop policy "administrator can upload service images" on storage.objects;
