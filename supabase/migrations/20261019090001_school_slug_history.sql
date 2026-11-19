-- A school's old link names can never be taken by another school (audit finding F-14).
--
-- Before: when school A changed its slug from "x" to "y", school B could take "x", and every link A had already shared
-- with parents (/school/x) then opened B's form — children's details would be submitted to the wrong school.
-- Now:
--   * every slug a school gives up is recorded in public.school_slug_history (by a trigger, whoever edits the school);
--   * no other school can take a recorded slug (the same school may take its own old slug back);
--   * resolve_school follows a recorded slug to the school that used it, so old links keep working for that school only.
-- Slugs changed BEFORE this migration are not known and are not protected (see docs/audit, F-14).

create table public.school_slug_history (
  slug text primary key check (slug = lower(slug)),
  school_id uuid not null references public.schools (id) on delete restrict,
  retired_at timestamptz not null default now()
);
create index school_slug_history_school_idx on public.school_slug_history (school_id);
comment on table public.school_slug_history is 'Link names (slugs) a school used before; reserved for that school forever (F-14).';

alter table public.school_slug_history enable row level security;
grant select on public.school_slug_history to authenticated;
create policy school_slug_history_admin_select on public.school_slug_history for select to authenticated using (private.is_admin());

create function private.guard_school_slug()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.school_slug_history h where h.slug = lower(new.slug) and h.school_id <> new.id) then
    raise exception 'slug_reserved' using errcode = '23505', detail = 'this link name belonged to another school';
  end if;
  if tg_op = 'UPDATE' and lower(old.slug) <> lower(new.slug) then
    insert into public.school_slug_history (slug, school_id) values (lower(old.slug), old.id)
      on conflict (slug) do update set retired_at = now() where public.school_slug_history.school_id = excluded.school_id;
  end if;
  -- Taking an old slug back makes it current again (it is protected by the schools unique index meanwhile).
  delete from public.school_slug_history h where h.slug = lower(new.slug) and h.school_id = new.id;
  return new;
end;
$$;
revoke all on function private.guard_school_slug() from public;

create trigger schools_guard_slug
  before insert or update of slug on public.schools
  for each row execute function private.guard_school_slug();

-- resolve_school: unchanged answers for current slugs; a recorded old slug resolves to its own school (never another).
create or replace function public.resolve_school(p_slug text)
returns table (status text, school_id uuid, name text, slug text)
language sql
stable
security definer
set search_path = ''
as $$
  with wanted as (
    select lower(btrim(p_slug)) as s where char_length(coalesce(p_slug, '')) <= 120
  ), hit as (
    select x.id, x.name, x.slug, x.is_active from (
      select sc.id, sc.name, sc.slug, sc.is_active, 1 as rank
        from public.schools sc join wanted w on lower(sc.slug) = w.s
      union all
      select sc.id, sc.name, sc.slug, sc.is_active, 2
        from public.school_slug_history h join wanted w on h.slug = w.s join public.schools sc on sc.id = h.school_id
    ) x
    order by x.rank
    limit 1
  )
  select
    case when h.id is null then 'not_found' when h.is_active then 'active' else 'inactive' end,
    case when h.is_active then h.id end,
    case when h.is_active then h.name end,
    case when h.is_active then h.slug end
  from (select 1) one
  left join hit h on true
$$;
