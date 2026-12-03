# Service and feedback images (upload, ZIP import, ZIP download)

Migration: `supabase/migrations/20261021090001_service_and_feedback_images.sql` (**local only, not applied** to the hosted
project). Status as of 2026-11-19: implemented in the Supabase and demo repositories; tested with unit tests (fake Supabase
client and demo repositories), the PGlite database emulator, and demo-mode browser tests. **Not tested on the hosted
project.**

## What changed for users

| Where | Before | Now |
| --- | --- | --- |
| Admin → Services → Add / Edit | Image link only | **Image link** or **Upload image** (JPEG / PNG / WebP, ≤ 5 MB), preview, original name, Replace / Remove. One image per service (unchanged). |
| Admin → Services | — | **Import ZIP**: each image becomes a new **disabled** service named after its file (a draft; never public until completed and enabled). **Download images (ZIP)** for the services matching the current filters. |
| Public → Feedback | No image at all | Optional photo: **No photo** (default) or **Upload photo**. Shown publicly only after the feedback is approved. (An *Image link* option existed briefly and was removed by audit finding SR-04; see [submission-gateway.md](submission-gateway.md).) |
| Admin → Feedback | — | Photo column; the detail view shows the photo, its original name, whether it is public, and a Download button. An image *link* from older feedback is shown as text only and is never loaded. **Download photos (ZIP)** for the feedback matching the filters (any status, up to 200 entries). |

Feedback had **no image field before** this change. The link option added with it was removed again (SR-04): visitors can
only upload a photo, which the server fully decodes, cleans of metadata and checks. ZIP *import* is offered for services only: feedback images come from visitors, one per submission.

## Storage and data model

- **Bucket `content-images`** (new, private, 5 MB, `image/jpeg`, `image/png`, `image/webp`). Separate from `school-images`
  because that bucket counts every object without a `school_images` row as an orphan, and because these objects have their
  own public-read rule.
- **Object names never contain the original file name:** `services/<service id>/<random uuid>.<ext>`,
  `feedback/<submission request id>/<random uuid>.<ext>`.
- **Metadata on the record** (nullable, all-or-nothing): `image_path`, `image_original_name`, `image_mime_type`,
  `image_size_bytes`, `image_uploaded_at` on `services` and `feedback`; `feedback.image_url` (https, ≤ 500). Existing rows are
  untouched; `services.image_url` keeps working. A service shows its uploaded image if it has one, else its link, else the
  placeholder. Setting an uploaded image clears the service's link (one image per service).
- Original names: 1–255 characters, no `/ \ < >`, no control or bidirectional-override characters (checked in the browser,
  in the functions and by CHECK constraints). Spaces and Unicode are kept.

## Who can do what (enforced by the database, not the UI)

| Action | anon | signed-in non-admin | administrator |
| --- | --- | --- | --- |
| Upload to `services/…` | no | no | yes (policy + `is_admin()`) |
| Upload to `feedback/<uuid>/<uuid>.<ext>` | yes (insert only) | yes (insert only) | yes |
| Read / list / sign an object | only while it is the image of an **enabled** service or of **approved** feedback | same | every object |
| Overwrite (update) | no | no | no (no UPDATE policy) |
| Delete | no | no | only objects **no record references** |
| Set / clear a service image | no (no EXECUTE) | no (`not_authorized`) | `admin_set_service_image`, `admin_clear_service_image` |
| Attach an image to feedback | only through `submit_feedback`, only an object in **its own request-id folder**, with a matching stored type and size | same | — |
| Choose a status / approval | never | never | via moderation only |

Public pages receive the object key only for enabled services / approved feedback and turn it into a **10-minute signed
link**; the read policy is re-checked on every request, so disabling a service or rejecting feedback makes the image private
again (a link already issued stays valid until it expires).

## Limits

| | Limit |
| --- | --- |
| One image (upload or extracted from a ZIP) | JPEG / PNG / WebP, ≤ 5 MB, real bytes (signature) + decode check, metadata (EXIF / GPS / XMP) removed losslessly |
| ZIP archive | `.zip` only, ≤ 50 MB, ≤ 50 images, ≤ 1000 entries, ≤ 200 MB declared total, compression ratio ≤ 100 per image, no ZIP64 / multi-part / encryption |
| ZIP download | ≤ 200 images, ≤ 400 MB total, 4 downloads at a time, cancellable |

## ZIP import safety (browser side)

`src/lib/zipImport.ts` reads the central directory itself (no library decides what is inside) and refuses or reports:
encrypted entries (whole archive refused), ZIP bombs (ratio check before decompressing, and a hard cap while inflating —
a header that lies about its size cannot expand the entry), absolute paths, `..`, drive letters, empty segments, control /
bidi / reserved characters, folders and system files (`__MACOSX`, dot-files), non-images, duplicate names (first kept),
damaged entries (CRC-32 mismatch), the same picture twice, and anything that fails the image check. Nothing is written to
disk or shown before it passed. Each image is then uploaded **individually** and checked again by the database.

## Original file names in ZIP downloads

`src/lib/imageZipExport.ts` names every file exactly as uploaded. Only what a file system cannot hold is changed (path
separators, control / bidi characters and `< > : " | ? *` become `_`; trailing dots / spaces are trimmed; the extension is
added if it does not match the real image type). Two different images with the same name never overwrite each other: the
first keeps the name, later ones become `name (2).ext`, `name (3).ext` (case-insensitive). Every change, and every missing or
failed image, is listed in the dialog and in `README.txt` inside the ZIP. README contains no links, storage paths or ids.

## Known limitations

- **Server-side content checks:** the database checks the stored object's size (measured by Storage) and recorded type, the
  path and the file name; the actual bytes are checked in the browser only (see `docs/audit/launch-blockers-decisions.md`,
  F-04 / F-05). A direct API caller could store other bytes labelled as an image in their own feedback folder; it stays
  private until an administrator approves the feedback.
- **Abandoned feedback uploads** (visitor closed the page after the upload) cannot be deleted by the visitor; they stay
  private and are counted on the admin dashboard (`storage.byBucket['content-images']`). No automatic clean-up (F-03).
- **Rejected feedback images are kept** (private) until a retention policy is decided (F-03).
- Public uploads are rate-limited and protected by Turnstile since migration 23 (SR-01), and every image is validated and
  fully decoded and cleaned of metadata on the server (SR-03). See [submission-gateway.md](submission-gateway.md).
- A ZIP import of N images creates N disabled draft services; there is no gallery of several images per service.
- Image links (http/https) are not included in ZIP downloads (they are not stored here); they are listed as links only.
- Concurrency of two administrators replacing the same service image is serialised by a row lock; the emulator cannot run
  real concurrent sessions, so this is checked by design and the single-session tests only.

## Applying (after review; not done)

```
npx supabase migration list --linked            # read-only: expect 1-16 applied, 17-23 pending
npx supabase db push --linked --dry-run         # must list exactly 20261016090001 … 20261022090001
# migration 23 must go together with deploying the Edge Function: see submission-gateway.md
npx supabase db push --linked                   # after a backup
node supabase/verification/verify-public-api.mjs --check-get-refused
```

Then deploy the frontend (it needs the new columns and functions; the current frontend keeps working with the new
database because the old `submit_feedback` arguments still work and the public lists only gained columns).
