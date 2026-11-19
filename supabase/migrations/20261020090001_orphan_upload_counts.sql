-- Orphaned uploads are counted in all three private buckets (audit finding F-08).
--
-- admin_summary().storage.unregisteredUploads counted only the student-photo and spreadsheet folders. Images in the
-- school-images bucket (administrator uploads whose registration or clean-up failed, and public submissions that were
-- uploaded but never registered) were invisible. The count now covers all three buckets and is split per bucket
-- (storage.byBucket). An object counts only when it is older than one hour AND no record references its exact path
-- (the same reference columns the registration functions write, each backed by a unique index).
-- Counting only: nothing is deleted. Same signature and grants (create or replace).

create or replace function public.admin_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  if not private.is_admin() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'schools', (select jsonb_build_object('total', count(*), 'active', count(*) filter (where s.is_active)) from public.schools s),
    'students', (select jsonb_build_object(
        'total', count(*),
        'notArchived', count(*) filter (where st.archived_at is null),
        'archived', count(*) filter (where st.archived_at is not null),
        'pending', count(*) filter (where st.approval_status = 'pending' and st.archived_at is null),
        'approved', count(*) filter (where st.approval_status = 'approved' and st.archived_at is null),
        'rejected', count(*) filter (where st.approval_status = 'rejected' and st.archived_at is null)
      ) from public.students st),
    'studentSections', (select coalesce(jsonb_agg(distinct upper(st.section) order by upper(st.section)), '[]'::jsonb) from public.students st),
    'orders', jsonb_build_object(
      'total', (select count(*) from public.orders),
      'byStatus', (select jsonb_object_agg(e.status::text, (select count(*) from public.orders o where o.status = e.status))
                   from unnest(enum_range(null::public.order_status)) as e(status))
    ),
    'files', (select jsonb_build_object(
        'total', count(*),
        'totalBytes', coalesce(sum(f.size_bytes), 0),
        'stored', count(*) filter (where f.storage_state = 'stored'),
        'byType', jsonb_build_object('xlsx', count(*) filter (where f.file_type = 'xlsx'), 'xls', count(*) filter (where f.file_type = 'xls'), 'csv', count(*) filter (where f.file_type = 'csv')),
        'pendingReview', count(*) filter (where f.review_status = 'pending'),
        'byReview', jsonb_build_object(
          'pending', count(*) filter (where f.review_status = 'pending'),
          'approved', count(*) filter (where f.review_status = 'approved'),
          'rejected', count(*) filter (where f.review_status = 'rejected'),
          'corrections_required', count(*) filter (where f.review_status = 'corrections_required'))
      ) from public.uploaded_files f),
    'storage', (select jsonb_build_object(
        'unregisteredUploads', c.photos + c.files + c.images,
        'byBucket', jsonb_build_object('student-photos', c.photos, 'school-uploads', c.files, 'school-images', c.images)
      ) from (
        select
          count(*) filter (where o.bucket_id = 'student-photos' and o.name like 'submissions/%'
            and not exists (select 1 from public.students st where st.photo_path = o.name)) as photos,
          count(*) filter (where o.bucket_id = 'school-uploads' and o.name like 'incoming/%'
            and not exists (select 1 from public.uploaded_files f where f.storage_bucket = o.bucket_id and f.storage_path = o.name)) as files,
          count(*) filter (where o.bucket_id = 'school-images'
            and not exists (select 1 from public.school_images i where i.storage_path = o.name)) as images
        from storage.objects o
        where o.created_at < now() - interval '1 hour' and o.bucket_id in ('student-photos', 'school-uploads', 'school-images')
      ) c),
    'services', (select jsonb_build_object(
        'total', count(*), 'enabled', count(*) filter (where sv.enabled), 'disabled', count(*) filter (where not sv.enabled),
        'byCategory', jsonb_build_object(
          'id-cards', count(*) filter (where sv.category = 'id-cards'),
          'school-materials', count(*) filter (where sv.category = 'school-materials'),
          'design-printing', count(*) filter (where sv.category = 'design-printing'))
      ) from public.services sv),
    'advertisements', (select jsonb_build_object(
        'total', count(*),
        'live', count(*) filter (where a.active and a.is_published and (a.starts_at is null or a.starts_at <= now()) and (a.ends_at is null or a.ends_at >= now())),
        'scheduled', count(*) filter (where a.active and a.is_published and a.starts_at > now()),
        'ended', count(*) filter (where a.active and a.is_published and (a.starts_at is null or a.starts_at <= now()) and a.ends_at < now()),
        'hidden', count(*) filter (where not a.active or not a.is_published),
        'drafts', count(*) filter (where not a.is_published),
        'disabled', count(*) filter (where not a.active)
      ) from public.advertisements a),
    'feedback', (select jsonb_build_object(
        'total', count(*), 'pending', count(*) filter (where fb.status = 'pending'),
        'approved', count(*) filter (where fb.status = 'approved'), 'rejected', count(*) filter (where fb.status = 'rejected')
      ) from public.feedback fb),
    'recentSchools', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) from (
        select s.id, s.name, s.code, s.is_active, s.created_at,
               (select count(*) from public.students st where st.school_id = s.id and st.archived_at is null) as student_count
        from public.schools s order by s.created_at desc limit 4
      ) x)
  ) into v;
  return v;
end;
$$;
