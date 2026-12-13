# Supabase integration

**Status (read-only check, 2026-10-30):** `npx supabase migration list --linked` shows migrations **1-16 recorded as
applied** in the linked project's history; migrations **17-23 (`20261016090001` … `20261022090001`) are local only and
not applied**. A recorded
version is not proof that the hosted schema matches the files: run the read-only preflight
(`supabase/provisioning/01_preflight_read_only.sql`) and `supabase/verification/verify-public-api.mjs` to confirm. The app now has Supabase repository adapters for every module (Phase 3, see
[phase3-integration.md](phase3-integration.md)); which data source runs is chosen at start-up (`src/services/runtime.ts`).

Contents: this file (plan, migrations, mapping) · [phase3-integration.md](phase3-integration.md) (runtime modes, deployment) · [security.md](security.md) · [testing.md](testing.md) ·
[decisions.md](decisions.md) (assumptions and open business rules).
Authentication and the administrator account: [authentication.md](authentication.md) (frontend login, environment, hosting) and
[admin-provisioning.md](admin-provisioning.md) (how the single administrator is created and recovered). The manual SQL for provisioning is in `supabase/provisioning/`.

## Implementation plan

| Phase | Scope | State |
| --- | --- | --- |
| **A (this change)** | SQL migrations, RLS, public functions, private buckets, DB tests, docs. | Tested locally in an emulator (see testing.md); recorded as applied in the linked project. |
| B | Real login and route guard for the single administrator. | Done (see authentication.md) |
| 3 | `supabase` repository adapters for every module, insert-only public uploads, admin summary RPC, tracking-code UX, student review, CSV export. | Implemented and tested locally; migration 13 recorded as applied in the linked project. |
| C | Data/seed strategy for real data, bot protection / rate limiting, end-to-end tests against a hosted project, production rollout. | Not started |

## Migrations (apply in this order; each depends on the ones before)

| # | File | Contents |
| --- | --- | --- |
| 1 | `20261011150001_foundation.sql` | `extensions`/`private` schemas, enums, default-deny privileges, `updated_at` trigger, reference sequences. |
| 2 | `20261011150002_profiles_admin.sql` | `profiles`, the single-administrator unique index, write guards, `private.is_admin()`, `private.provision_administrator()`. |
| 3 | `20261011150003_schools.sql` | `schools`. |
| 4 | `20261011150004_students.sql` | `students` (+ approval workflow, reference trigger, immutability, admission-number rule). |
| 5 | `20261011150005_orders.sql` | `orders` (+ tracking hash), `order_status_history`, status-history and school-rename triggers. |
| 6 | `20261011150006_uploaded_files.sql` | `uploaded_files` (metadata only, honest `storage_state`). |
| 7 | `20261011150007_services_advertisements_feedback.sql` | `services`, `advertisements`, `feedback`. |
| 8 | `20261011150008_rls_policies_and_grants.sql` | Column-level grants and admin-only RLS policies. No DELETE anywhere. |
| 9 | `20261011150009_public_read_functions.sql` | Five public read functions. |
| 10 | `20261011150010_write_and_tracking_functions.sql` | `submit_student`, `submit_feedback`, `track_order`, four `admin_*` functions. |
| 11 | `20261011150011_private_storage.sql` | Private buckets and the one admin-only read policy. |
| 12 | `20261011160001_restrict_private_schema_usage.sql` | Forward-only hardening: `anon`/`authenticated` lose USAGE on `private` (they keep EXECUTE on `private.is_admin()` for RLS). |
| 15 | `20261014090001_school_images.sql` | Private `school-images` bucket (JPEG/PNG/WebP, 5 MB), `school_images` table (one primary image per school, checksum de-duplication), administrator-only upload/read and orphan-only delete policies, `admin_register_school_image`, `admin_set_primary_school_image`. See [exports-and-school-images.md](exports-and-school-images.md). |
| 14 | `20261013090001_school_file_submissions.sql` | School data file submissions: submission details and review state on `uploaded_files`, `uploaded_file_reviews` history, `submit_school_file` (public, always pending; replaces `submit_file_upload` for client roles), `admin_review_file`, file review counts and an orphaned-upload count in `admin_summary`. See [school-file-submissions.md](school-file-submissions.md). |
| 16 | `20261015090001_public_school_image_submissions.sql` | Public school-image submissions: review state, source and submitter details on `school_images`; an insert-only policy for content-named objects under `submissions/<school>/<sha256>.<ext>` in `school-images`; `school_image_already_present` and `submit_school_image` (public, always pending, never primary); `admin_review_school_image`; `admin_set_primary_school_image` now requires an approved image. See [exports-and-school-images.md](exports-and-school-images.md). Recorded as applied (linked project). |
| 17 | `20261016090001_reference_number_width.sql` | Fix: `private.format_reference` no longer truncates numbers wider than their padding (`lpad` truncates), which made student #100000+ / file #100000+ / order #10000+ collide permanently. Same signature, grants kept. Not applied. |
| 18 | `20261017090001_idempotent_public_submissions.sql` | A retried public submission returns its original result: student (same photo object + same details), school file (same object + same details), feedback (new optional `p_request_id`, unique). A different submission presenting a used object is still refused. Not applied. |
| 19 | `20261018090001_rpc_hardening.sql` | Oversized input refused early by `track_order`, `resolve_school`, `school_image_already_present`; image functions lock the school `FOR NO KEY UPDATE`; set-primary locks, then re-reads the image; row locks in `admin_set_order_status` / `admin_review_student`; new orders cannot be expected before their order date (`NOT VALID`). Not applied. |
| 20 | `20261019090001_school_slug_history.sql` | `school_slug_history` (admin-read only): a school's old link names are reserved for it; `resolve_school` follows an old name to its own school. Not applied. |
| 22 | `20261021090001_service_and_feedback_images.sql` | Uploaded images for services (administrator) and feedback (public, private until approved): private bucket `content-images`, image metadata columns, least-privilege Storage policies (public read only for enabled services / approved feedback), `admin_set_service_image`, `admin_clear_service_image`, `submit_feedback` with an optional https link or uploaded image, public lists return the image key, orphan count includes the new bucket. See [../content-images.md](../content-images.md). Not applied. |
| 23 | `20261022090001_submission_gateway.sql` | Submission gateway (audit SR-01/03/04, [../submission-gateway.md](../submission-gateway.md)): server-side rate limiter (`private.rate_limit_counters`, `gateway_rate_limit_hit`, service role only); the four public submit functions and the school-image pre-check become gateway-only (no `anon`/`authenticated` EXECUTE); `submit_feedback` loses `p_image_url` (old values kept, never written or returned again); `list_approved_feedback` no longer returns `image_url`; all client Storage INSERT policies dropped (public and administrator uploads are stored by the gateway after server-side validation). Must be applied together with deploying the Edge Function. Not applied. |
| 24 | `20261023090001_student_photo_original_name.sql` | Original photo file names for the administrator: adds nullable `students.photo_original_name` (checked like other stored names: 1-255 characters, no `/` `\` `<` `>`, control or direction-override characters, not `.`/`..`) and `gateway_record_student_photo_name(p_photo_path, p_original_name)` (SECURITY DEFINER, `service_role` only, write-once, only for a `submissions/<uuid>.jpg|png` photo already linked to a student). Display metadata only: the storage key is unchanged and never derived from the name. Existing rows keep NULL (shown as "Filename unavailable"). Additive; safe before or after the gateway/frontend deploy. Not applied. |
| 25 | `20261024090001_student_photo_batches.sql` | Student photos in a ZIP ([../submission-gateway.md](../submission-gateway.md#student-photos-in-a-zip-migration-25-20261024090001)): tables `student_photo_batches` and `student_photo_uploads` (RLS, administrator read only, no client writes); `gateway_match_student` and `gateway_submit_student_photo` (service role only); `admin_review_student_photo_batch` and `admin_remove_student_photo_upload` (administrator, called through the gateway, which deletes the returned objects). No storage policy is added: the browser still cannot delete. Additive. Applied (linked project, December 2026). |
| 26 | `20261025090001_student_photo_zip_download_only.sql` | Student photos are no longer matched to students (client decision, 13 December 2026; [../submission-gateway.md](../submission-gateway.md)): drops `gateway_match_student`, `admin_review_student_photo_batch`, `admin_remove_student_photo_upload`, the batch status and the photo-to-student link; adds `student_photo_uploads.photo_name` (unique per batch, case ignored) and `numbered` (4-5 digits); new `gateway_submit_student_photo` (service role) and `admin_delete_student_photo_batch` (administrator, through the gateway, which deletes the objects). No storage policy. Apply with the gateway deploy. Not applied. |
| 21 | `20261020090001_orphan_upload_counts.sql` | `admin_summary().storage` counts unregistered uploads in all three buckets (`byBucket`), counting only. Not applied. |
| 13 | `20261012090001_phase3_public_uploads_and_admin_summary.sql` | Insert-only upload policies (fixed folder, random name, allowed extension) for the two private buckets; `submit_student` validates the uploaded photo; `submit_file_upload`; `admin_summary()` (counts only, admin only). |

`supabase/seed.sql` is a **local-only** development seed (12 services and 5 fictional demo schools; no students,
orders, files, feedback or secrets). `supabase/config.toml` was changed locally to disable signup and require
12-character passwords. That file is **not** pushed anywhere by anything in this repo (see security.md).

## Entity mapping (existing code → table)

Every column below exists in `src/types/index.ts` unless marked **new**. `ID` becomes `uuid`; camelCase becomes snake_case.

| Entity (TypeScript) | Table | Notes |
| --- | --- | --- |
| *(none: no users in the app)* | `profiles` | **new** (business requirement): id → `auth.users`, `role` (`admin` only), timestamps. At most one admin row. |
| `School` | `schools` | All fields kept. `code` stored upper-case, `slug` lower-case, both unique case-insensitively. |
| `Student` | `students` | All fields kept. `isArchived`/`archivedAt` → `archived_at`. `photoUrl` → `photo_path` (a private-bucket path, never a URL). **New:** `approval_status`, `reviewed_at` (business requirement). |
| `Order` | `orders` | All fields kept (`notes` → `internal_notes`). **New:** `tracking_secret_hash` (business requirement). `schoolId` stays optional. `customer` → `customer_name`. |
| `Order.statusHistory` | `order_status_history` | `{status, at}` → `status`, `changed_at`, plus the order id. |
| `UploadedFile` | `uploaded_files` | All fields kept. **New:** `storage_bucket`, `storage_state` (so a record never claims contents exist). |
| `Service` | `services` | All fields kept (`order` → `display_order`, `image` → `image_url`). |
| `Advertisement` | `advertisements` | All fields kept (`isPublished` → `is_published`, `whatsappMessage` → `whatsapp_message`). |
| `Feedback` | `feedback` | All fields kept. **Added:** `updated_at` only. No moderator or moderation time was invented. |

Not mapped, because the code has no such concept: quote requests (the quote form only builds a WhatsApp message),
cancelled orders, enrolments or student roles.

## Repository method mapping

| Repository method | Database operation | Direct table access? |
| --- | --- | --- |
| `SchoolRepository.listActive()` | `rpc list_active_schools()` | no |
| `SchoolRepository.resolveBySlug()` | `rpc resolve_school(slug)` | no |
| `SchoolRepository.list/getDetail/create/update/setActive` | admin `select`/`insert`/`update` on `schools` (+ counts via a future admin RPC) | yes, admin only |
| `ServiceRepository.listPublic()` | `rpc list_enabled_services()` | no |
| `ServiceRepository.list/getDetail/create/update/setEnabled` | admin `select`/`insert`/`update` on `services` | yes, admin only |
| `AdvertisementRepository.listPublic()` | `rpc list_published_advertisements()` | no |
| `AdvertisementRepository.list/getDetail/create/update/setActive/setPublished` | admin `select`/`insert`/`update` on `advertisements` | yes, admin only |
| `FeedbackRepository.listApproved()` | `rpc list_approved_feedback(limit)` | no |
| `FeedbackRepository.submit()` | `rpc submit_feedback(...)` | no |
| `FeedbackRepository.list/getDetail/setStatus` | admin `select` / `update (status)` on `feedback` | yes, admin only |
| `StudentRepository.submit()` | `rpc submit_student(...)` (always pending) | no |
| `StudentRepository.list/getDetail/update/setArchived/getFilterOptions` | admin `select` / column-limited `update` on `students` | yes, admin only |
| *(new)* approve or reject a submission | `rpc admin_review_student(id, decision)` | no |
| `OrderRepository.findByReference()` → **changes to `(orderNo, trackingCode)`** | `rpc track_order(order_no, code)` | no |
| `OrderRepository.list/getDetail` | admin `select` (listing columns explicitly) on `orders`, `order_status_history` | yes, admin only |
| `OrderRepository.updateStatus()` | `rpc admin_set_order_status(id, status)` | no |
| *(new)* create an order and issue its code | `rpc admin_create_order(...)` | no |
| *(new)* replace a lost tracking code | `rpc admin_rotate_tracking_code(id)` | no |
| `FileRepository.upload()` | insert-only upload to `school-uploads/incoming/<uuid>.<ext>`, then `rpc submit_file_upload(path, name)` | no |
| `FileRepository.list/getDetail` | admin `select` on `uploaded_files` | yes, admin only |
| `FileRepository.getDownloadUrl()` | admin signed URL (60 s) on `school-uploads` | storage, admin only |
| `DashboardRepository.getCounts/getRecentSchools` | `rpc admin_summary()` | no |
| `DashboardRepository.getRecentOrders` | admin `select` on `orders` (explicit columns) | yes, admin only |

Phase 3 made the two planned interface changes: `OrderRepository.track(orderNo, trackingCode)` replaced
`findByReference`, and `StudentRepository` gained `review`, an approval filter/counts and `exportRows`.
