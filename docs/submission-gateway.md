# Submission gateway (Edge Function `submissions`)

Audit findings **SR-01** (abuse protection), **SR-03** (server-side image validation) and **SR-04** (no visitor image
links). Migration: `supabase/migrations/20261022090001_submission_gateway.sql`. Code: `supabase/functions/submissions/`
and `supabase/functions/_shared/`.

**Status: implemented and tested locally only.** The migration is **not applied** to the hosted project, the Edge
Function is **not deployed**, and nothing here has run against Cloudflare or a hosted Supabase project. Apply the
migration and deploy the function together. If you apply the migration alone, live submissions stop working, because
browsers can no longer write to Storage or call the submit functions themselves.

## What changed

Before: anyone holding the public (anon) key could call `submit_student`, `submit_feedback`, `submit_school_file` and
`submit_school_image`, and could insert objects into four Storage folders. They could do this as often as they liked,
with any bytes labelled as any allowed type. Browser checks could simply be skipped.

Now:

| Path | Before | After |
| --- | --- | --- |
| Student, feedback, school-file and school-image submissions | Browser → Storage upload + `rpc(submit_*)` | Browser → gateway (multipart) → validation → service-role upload → `submit_*` |
| Administrator service and school image uploads | Browser → Storage upload (admin insert policy) + admin RPC | Browser → gateway → validation → service-role upload → admin RPC **with the administrator's own token** (`is_admin()` still decides) |
| Feedback image | Uploaded file **or https link** | Uploaded file only. Links are refused (there is no such field). Old rows keep their value, which is never returned publicly or shown as an image. |
| Duplicate school-image pre-check | Anonymous RPC with a browser-computed SHA-256 | Gateway only, with a server-computed SHA-256 |

Unchanged: all reads, table RLS, private buckets, the public read rule for approved or enabled images, the orphan-only
delete policies, the administrator review flows, ZIP export, and demo (mock) mode. Demo mode shows no check and sends
nothing.

## Request flow for a public form

1. **Turnstile, server-verified.** The page shows Cloudflare Turnstile and gets a one-time token. On submit, the browser
   sends `action=session&scope=<form>&token=…`. The gateway calls `siteverify` with the secret key. It refuses a
   missing, invalid, expired or reused token, and a token solved for another form (the `action` must match). It also
   remembers each token's hash for a week and refuses it a second time. If Cloudflare cannot be reached, the check
   fails closed (HTTP 503).
2. **Ticket.** The gateway returns a ticket, signed with HMAC-SHA-256 using `SUBMISSION_TICKET_SECRET`. A ticket is for
   one form, bound to the client key (below), valid for **10 minutes**, with a limited number of uses: 3 for single
   forms (retries) and 25 for a school-image batch (up to 20 images plus retries). Uses are counted in the database, so
   copying a ticket gives nothing extra.
3. **Rate limits** (server-side, in the database). Refusals get HTTP 429 with `Retry-After` and a generic message.
4. **Eligibility.** The school must exist and be active.
5. **Validation on the server.** Images go through the pipeline below. Spreadsheets get a content check: `.xlsx` must
   be a real workbook package without macros, `.xls` must be OLE2, and `.csv` must be text with no NUL bytes and no HTML
   or PDF content. Spreadsheets are never opened or evaluated.
6. **Storage with the service role** at a path the gateway chooses. A client never supplies a path:
   - student photos: `submissions/<requestId>.<ext>`
   - spreadsheets: `incoming/<requestId>.<ext>`
   - feedback photos: `feedback/<requestId>/<requestId>.<ext>`
   - school images: `submissions/<school>/<server sha256>.<ext>`

   A retry of the same attempt finds its own object, and the database returns the original result.
7. **Registration.** The existing `submit_*` function re-checks every field, the stored object (type and size) and the
   path, and stores the record as **pending**. Objects stay in **private** buckets until the administrator approves
   them.

`requestId` is a random UUID made by the browser for one attempt. It only names the attempt. A different visitor
cannot guess it, and it gives no access to anything.

## Image pipeline (SR-03)

Code: `supabase/functions/_shared/imageHeader.ts` (structure), `imageSanitize.ts` (metadata removal),
`decoders/` (full decode) and `image.ts` (the pipeline). Every image upload goes through it: feedback photos, student
photos, public and administrator school images, and service images.

1. **Size limits first:** the input is at most **5 MB**. A request body is cut off at 11 MB, even without a
   `Content-Length` header.
2. **The format comes from the bytes:** JPEG, PNG or WebP only (student photos: JPEG or PNG). SVG, HTML, PDF, GIF,
   executables, archives and anything else are refused. The file name and the declared type are ignored.
3. **The structure is checked before decoding:**
   - a JPEG must reach its end-of-image marker after its image data;
   - every PNG chunk must lie inside the file and have a valid CRC up to IEND;
   - a WebP's RIFF size must match the file.

   Animated PNG and WebP are refused, and so are CMYK JPEGs (print files; save as RGB).
4. **Pixel caps before decoding**, read from the header: at most **4096 px per side and 5 megapixels**. A small
   "decompression bomb" is therefore never expanded.
5. **Metadata removal without re-encoding:** the file is rebuilt from an allowlist of structures.

   | Format | Kept | Dropped |
   | --- | --- | --- |
   | JPEG | the tables, frame and scans, JFIF, Adobe and a validated ICC profile | EXIF/GPS, XMP, IPTC, every other APPn segment, comments, anything after EOI |
   | PNG | the image and colour chunks | text chunks, `eXIf`, `tIME`, unknown ancillary chunks (an unknown *critical* chunk is refused) |
   | WebP | the bitstream, `ALPH`, a validated `ICCP` | EXIF, XMP, unknown chunks |

   An ICC profile is kept only if it is well formed: declared size, the `acsp` signature, at most 1 MB. A non-default
   EXIF orientation is written back as a fresh block holding **only** that tag.

   Pixel data is copied byte for byte, so no quality is lost. Payloads appended after the image (polyglots) or hidden
   in comments do not survive.
6. **Full decode of the stored bytes:** the rebuilt file is structure-checked again and then decoded completely with a
   format-specific decoder: mozjpeg, the squoosh PNG decoder, or libwebp, pinned versions vendored from `@jsquash`.
   The decoded size must equal the header's. This catches corrupt pixel data even when the container (and its CRCs) is
   valid.
7. **SHA-256 on the server**, of exactly the bytes that are stored.
8. **Stored size limits:** at most 5 MB (content and school images) or **2 MB** (student photos, the bucket limit).

Why no re-encoding: Supabase allows 2 s of CPU and 256 MB of memory per request. Decoding plus mozjpeg re-encoding
measured ~0.9 s of CPU for 3 MP, and ImageMagick ~1.5 s wall for 12 MP. The allowlist rebuild removes the same metadata
and trailing payloads at almost no cost. The full decode still proves the stored bytes are a genuine image.

**In the browser** (`src/lib/imageResize.ts`), photos larger than 2560 px on the long side or 4.9 MP are redrawn to fit
before upload. Drawing applies the orientation and drops metadata. This is a convenience only: the server enforces its
own caps and validates everything.

**Decoder packaging:** `decoders/vendor.mjs` vendors the three decoder glue files (unmodified, Apache-2.0, with a
provenance header). It embeds the three decoder wasm binaries in `decoders/wasm.generated.ts`, gzip + base64,
~0.26 MB in total. Each binary is checked against its pinned SHA-256 before compilation. There is no file access at
runtime, no `import.meta.resolve`, no static files and no npm packages, so the function bundles the same way locally
(20 MB limit) and server-side (5 MB limit). Regenerate with the pinned versions only:
`npm install --prefix <scratch> @jsquash/jpeg@1.6.0 @jsquash/png@3.1.1 @jsquash/webp@1.5.0`, then
`node supabase/functions/_shared/decoders/vendor.mjs <scratch>/node_modules`.

### Measured cost (local, Deno 2.9.6, desktop CPU; not the Supabase runtime)

| Image | CPU (warm) | Notes |
| --- | --- | --- |
| JPEG 2560×1920 (4.9 MP, the browser's resize target) | ~0.2–0.3 s | |
| WebP 2560×1920 | ~0.2–0.24 s | |
| PNG 2560×1920 | ~0.1–0.3 s | |
| JPEG 3264×2448 (8 MP) | ~0.5 s | above the cap, so refused before decoding |

**First request in a new worker:** ~0.35–0.41 s of CPU. This includes decompressing, checking and compiling the three
decoders (~50 ms in total).

**Memory at the cap:** each decoder keeps the WebAssembly memory its largest image needed: JPEG 38 MB, WebP 23 MB,
PNG 28 MB at 4.9 MP, against 62, 37 and 43 MB at 8 MP. So the caps were set at 5 MP.

**Sustained mixed load in one worker** (42 requests at the cap, all three formats): process memory oscillated between
~180 and ~280 MB and did not grow. That figure includes Deno's own ~40 MB baseline and garbage not yet collected,
including with V8's heap constrained.

A fresh decoder instance per request was tried first. It reached ~500 MB before garbage collection, so decoders are
reused.

How the Edge runtime counts this memory against its 256 MB limit can only be checked on staging (see "Staging
verification").

**Admin download fix.** The single feedback-photo download now reads the bytes, finds the real type, and saves the file
with that extension. A file that is not a JPEG, PNG or WebP is not saved. ZIP exports already sniffed the bytes and are
unchanged.

**Existing objects are not reprocessed.** Images uploaded before this change keep their bytes. They passed the browser
checks of the time, Storage served them with a fixed type, and the public read rule still applies to them.
Reprocessing them would be a separate, deliberate task.

## Rate limits

Stored in `private.rate_limit_counters`, written only by `public.gateway_rate_limit_hit` (service role only). Each hit
is one `INSERT … ON CONFLICT DO UPDATE` per (bucket, fixed window), so concurrent requests cannot both pass. Windows
are aligned, so a client cannot shift its own window. Up to 50 rows older than 8 days are removed on each call.

**Client key.** The key is an HMAC-SHA-256 of the client address, using `RATE_LIMIT_SALT`. IPv6 addresses are grouped
by /64, so rotating privacy addresses do not help. The raw address is never stored or logged.

**Client address (must be verified on the deployed runtime).** Supabase does not document which request header carries
the visitor's address inside an Edge Function. So the gateway assumes nothing: `CLIENT_IP_SOURCE` is **required**, and
the function refuses to start without it. It takes one of two forms:
- `header:<name>`: the whole value of one header that the platform itself sets and overwrites, for example
  `header:cf-connecting-ip`;
- `xff:<n>`: the n-th `x-forwarded-for` entry counted **from the right**. Entries a client sends end up on the left.

There is no fallback to any other header. A missing or malformed value (not a plain IPv4 or IPv6 address) becomes
`unknown`: one shared, strict bucket, logged as `client_address_unavailable` without the value. If the platform stops
sending the address, the per-client limit therefore tightens for everyone instead of disappearing.

Turnstile, the per-ticket, per-school and global limits do not depend on the address at all. Choose the source on
staging with the diagnostics action described under "Staging verification".

Defaults (override with `RATE_LIMIT_<NAME>=<limit>/<window seconds>`; an invalid value stops the function, fail closed):

| Name | Default | Meaning |
| --- | --- | --- |
| `SESSION_IP` | 90 / hour | Turnstile verifications per client. Every student form, feedback and school file needs its own check, so this must allow at least the largest per-client submission limit (60 student forms) plus spare for checks that expire. The function refuses to start if an override breaks that rule. |
| `STUDENT_IP` | 60 / hour | student forms per client (a school computer room may submit a class) |
| `STUDENT_SCHOOL` | 600 / hour | student forms per school |
| `STUDENT_GLOBAL` | 5000 / day | all student forms |
| `FEEDBACK_IP` | 5 / hour | feedback per client |
| `FEEDBACK_GLOBAL` | 300 / day | all feedback |
| `SCHOOL_FILE_IP` | 10 / hour | spreadsheets per client |
| `SCHOOL_FILE_SCHOOL` | 60 / day | spreadsheets per school |
| `SCHOOL_FILE_GLOBAL` | 500 / day | all spreadsheets |
| `SCHOOL_IMAGE_IP` | 60 / hour | school images per client (3 batches of 20) |
| `SCHOOL_IMAGE_SCHOOL` | 300 / day | school images per school |
| `SCHOOL_IMAGE_GLOBAL` | 2000 / day | all school images |
| `ADMIN_IMAGE_USER` | 600 / hour | administrator image uploads |
| `STUDENT_PHOTO_IP` | 1200 / hour | student photos from a ZIP, per client (two full 500-photo ZIPs plus retries) |
| `STUDENT_PHOTO_SCHOOL` | 3000 / day | student photos per school |
| `STUDENT_PHOTO_GLOBAL` | 20000 / day | all student photos |

## Configuration (names only, never commit values)

Edge Function secrets (`npx supabase secrets set NAME=…`; never `VITE_`, never in the repository):

| Name | Required | Notes |
| --- | --- | --- |
| `TURNSTILE_SECRET_KEY` | yes | Cloudflare Turnstile secret key |
| `SUBMISSION_TICKET_SECRET` | yes | random, at least 32 characters (e.g. `openssl rand -base64 48`) |
| `RATE_LIMIT_SALT` | yes | random, at least 32 characters, different from the ticket secret |
| `ALLOWED_ORIGINS` | yes | comma-separated site origins, e.g. `https://example.com,https://www.example.com` |
| `CLIENT_IP_SOURCE` | yes | `header:<name>` or `xff:<n>`, **as determined on staging** (see above); no default |
| `TURNSTILE_HOSTNAMES` | strongly recommended | hostnames the widget must have been solved on |
| `RATE_LIMIT_<NAME>` | no | see above |
| `GATEWAY_SECRET_KEY_NAME`, `GATEWAY_PUBLISHABLE_KEY_NAME` | no | which entry of the key dictionaries to use (default `default`) |
| `GATEWAY_IP_DIAGNOSTICS` | staging only | `enabled` adds the `ip-diagnostics` action; **never set in production** |

**Supabase API keys (provided by Supabase; never set or copy them yourself).** The gateway prefers the new keys and falls
back to the legacy JWT keys (which Supabase is deprecating) only when the new ones are absent:

| Use | Preferred | Fallback | Sent as |
| --- | --- | --- | --- |
| Server work (rate limiter, uploads, `submit_*`) | `SUPABASE_SECRET_KEYS["default"]` (`sb_secret_…`) | `SUPABASE_SERVICE_ROLE_KEY` | new key: `apikey` header only; legacy JWT: `apikey` + `Authorization: Bearer` |
| Administrator calls | `SUPABASE_PUBLISHABLE_KEYS["default"]` (`sb_publishable_…`) **plus the administrator's own token** | `SUPABASE_ANON_KEY` | `apikey` = public key, `Authorization: Bearer <admin token>` |

A publishable key is never accepted in the server slot, and a secret key never in the public slot. The function then
refuses to start. At startup it logs which kind of key it uses (`secret_keys` or `legacy_service_role`), never the
value. Disabling the legacy keys in the dashboard is safe for the gateway as long as a secret and a publishable key
exist. The function talks to PostgREST, Storage and Auth with `fetch` (`submissions/backend.ts`); it has no npm
dependencies.

If a required setting is missing or invalid, every request is refused with 503 and the **names** of the missing settings
are logged. Values are never logged.

Frontend (public by design): `VITE_TURNSTILE_SITE_KEY`. Live mode without it shows "submissions unavailable" on the
public forms and disables their submit buttons.

`supabase/config.toml` sets `[functions.submissions] verify_jwt = false`. The function does its own authorization:
public actions need a ticket, and administrator actions need a valid administrator session, checked through
`/auth/v1/user` and the `profiles` table, and again by `is_admin()` inside the admin RPC.

CSP (`public/_headers`, still report-only): `script-src` and `frame-src` now allow `https://challenges.cloudflare.com`.

## Logging

The gateway logs only the event, the action, the refusal code and the HTTP status (for 429 and 5xx), plus the Turnstile
refusal reason. It never logs tokens, tickets, addresses, names, file names, paths, signed URLs or error texts.

## Release order and compatibility

Hosted today (read-only `supabase migration list --linked`, 2026-11-20): migrations 1–16 applied; 17–23 pending.

| Step | Effect on the deployed (old) frontend |
| --- | --- |
| Apply 17–22 | Compatible by source review: added parameters have defaults; new constraints are `NOT VALID`; new columns are unused by the old frontend. Confirm on staging. |
| Deploy the function, set its secrets | No effect: nothing calls it yet. Until migration 23 exists, it fails closed (500, the rate limiter is missing). |
| Apply 23 (**breaking**) | The old frontend's public submissions (student, feedback, school file, school images) and administrator image uploads stop working. They now get "permission denied" because direct Storage inserts and `submit_*` calls are revoked. Reads, tracking and administrator review keep working. |
| Publish the new frontend | Requires migration 23 and the deployed, configured function. With migrations 1–22 only, its submissions fail closed. |

Migration 23 and the frontend publish therefore belong in one short maintenance window. Prepare the new frontend as a
locked or draft Netlify deploy beforehand, so that publishing takes seconds. Before applying 23, prepare and test a
rollback SQL script that restores the old grants and policies: a Netlify rollback alone cannot restore submissions for
the old frontend.

## Staging verification (required before production)

The complete staging-only checklist, including setup, test data, rollback and the verified compatibility matrix, is [staging-release-checklist.md](staging-release-checklist.md). The steps below are the gateway-specific part of it.

Use a separate Supabase project and a Netlify branch deploy. Apply 1–23, set the secrets, then deploy with
`npx supabase functions deploy submissions` (server-side bundling is enough; Docker is not needed). Then:

1. **Bundle and start:** the deploy succeeds, and the function log shows
   `{"event":"configured","serverKey":"secret_keys",…}` (or `legacy_service_role` if the project has no new keys).
2. **Client address (B3):**
   1. Set `GATEWAY_IP_DIAGNOSTICS=enabled` (leave `CLIENT_IP_SOURCE` unset).
   2. From two different networks (e.g. office Wi-Fi and a phone hotspot), POST multipart `action=ip-diagnostics`.
   3. Repeat while *sending your own* `cf-connecting-ip`, `x-real-ip` and `x-forwarded-for` headers with fake values.
   4. Choose the header (or `xff:<n>`) that shows each network's real public address and **ignores the values you sent**.
      If none qualifies, stop: the per-client limits cannot be trusted on this platform.
   5. Set `CLIENT_IP_SOURCE`, remove `GATEWAY_IP_DIAGNOSTICS`, and redeploy.
   6. Confirm that two networks get separate counters: `select bucket, hits from private.rate_limit_counters where bucket like 'feedback:ip:%'`
      shows two rows, and a spoofed header does not create new rows.
3. **CPU and memory (B1):**
   1. Submit, cold and then warm, real phone photos as JPEG, plus a PNG screenshot and a WebP, each resized by the
      browser to 2560 px.
   2. Then send, with `curl` and bypassing the browser resize, images at exactly the cap (2560×1952 JPEG, PNG and WebP)
      in a rapid mixed sequence of at least 30 requests.
   3. In the function's logs and metrics there must be **no 546 / WORKER_RESOURCE_LIMIT / CPUTime shutdowns**. Note the
      reported memory and CPU time.
   4. Send an image just over the cap and expect a 400 "too large" answer.
   5. If shutdowns occur, lower the caps in `image.ts` *and* the browser target in `imageResize.ts` together (e.g. to
      2048 px / 3.1 MP).
4. **Keys (B4):** the log shows the expected key kind. Submissions work, and an administrator image upload works, which
   proves the publishable key plus the admin token.
5. **Turnstile, with the real keys:** the same token used twice is refused; a token older than 5 minutes is refused; a
   token solved for another form is refused.
6. **Limits:** rapid repeats get 429 with `Retry-After`. A 10 MB spreadsheet is accepted, which checks the hosted
   request-body limit.
7. **Workflows:** run all six end to end (student, feedback ± photo, school file, school-image batch, admin service
   image, admin school image), then run `supabase/verification/verify-public-api.mjs`.

## Verified locally vs. unverified

Verified locally (no Docker; Deno 2.9.6):

- **49 Deno tests**:
  - the image pipeline with real JPEG, PNG and WebP (encoded by jSquash in the tests);
  - removal of EXIF/GPS, XMP, IPTC, comments and text chunks; orientation and ICC kept; byte-identical pixel data;
  - polyglots, truncation, corrupt pixel data behind valid CRCs, CMYK, APNG, dimension bombs, the caps;
  - decoder integrity pins;
  - Turnstile, tickets, rate limits, spoofed forwarding headers, diagnostics gating;
  - SR-04;
  - administrator authorization, CORS and body limits;
  - key selection and fail-closed configuration;
  - the `fetch` backend's headers, encoding and error handling.
- The function graph: 13 local modules, 420 KB, no npm packages. `deno bundle` output: 423 KB (240 KB gzipped).
- **DB emulator:** all 25 migrations, 642 assertions.
- Browser unit tests and production build.

Not verified (requires the staging steps above):

- behaviour inside the Supabase Edge runtime: CPU and memory accounting at the cap, `DecompressionStream` and
  WebAssembly support (both are standard there, but not tested in that runtime);
- which header carries the client address (B3);
- the hosted request-body limit for a 10 MB spreadsheet;
- real Cloudflare siteverify responses (the `action` and `hostname` fields).

## Original file names (migration 24, `20261023090001`)

The administrator sees each uploaded image's original file name (e.g. `Mohit Kumar.jpg`). The gateway keeps the name the
uploader chose exactly (spaces, Unicode, capitals and extension) and removes only what a stored name may not contain:
any folder part, control and direction-override characters, and `<` `>`. At most 255 characters (`safeName` in
`handler.ts`). The name is display metadata only. Storage keys are still chosen by the gateway (`submissions/<uuid>.<ext>`,
`submissions/<school>/<sha256>.<ext>`, …) and never derived from the name, and the file type always comes from the content.

- **Student photos:** after `submit_student` succeeds, the gateway calls `gateway_record_student_photo_name`. This step is
  best effort: if it fails (for example, migration 24 is not applied yet), the submission still succeeds, and
  `photo_name_not_recorded` is logged without the name. The admin student page shows "Original filename" under the photo,
  or "Filename unavailable" for older records.
- **School images, feedback and service images** already had a name column. These names are now stored exactly as
  uploaded, without an extension being forced onto them. School *spreadsheet* names still get their real extension,
  because the database requires it.
- **ZIP uploads:** every image in the archive keeps its own entry name, never the ZIP's name. The same name in different
  folders gives separate images.

Release order: any. The migration is additive, and the frontend falls back if the column is missing (error 42703).

## Student photos in a ZIP (migration 25, `20261024090001`)

A school sends up to **500 student photos in one ZIP** from the File Upload page ("Submit Student Photos (ZIP)"). Each
photo is named with the student's admission number (`1234.jpg`; `_` stands for `/`, so `2024_17.jpg` is `2024/17`).
Nothing changes for a student until an administrator approves the batch.

**In the browser** (`StudentPhotoZipForm`, `zipImport.ts`, `studentPhotoBatch.ts`):
- The ZIP is read piece by piece (`Blob.slice`), never whole. Limits: 500 photos, 3 MB per photo, 1600 MB archive,
  2000 entries; JPEG or PNG judged by content, not by extension.
- Names that are not an admission number and repeated admission numbers are listed and skipped.
- Every photo is reduced before sending (longest side 1600 px; a JPEG over 512 KB is re-saved at quality 0.9 when that
  saves at least 10%). Nothing over 2 MB is ever sent.
- Four photos are sent at a time, with the progress bar and the leave-page warning. Failed photos can be retried.
- One Turnstile check covers the batch: scope `student-photos`, at most 550 uses, valid for one hour.

**In the gateway** (action `student-photo`), in this order: ticket, rate limits (`STUDENT_PHOTO_*`), eligible school,
admission-number pattern, `gateway_match_student` (no match or more than one match is answered **before** the image is
decoded), the image pipeline, storage at `student-photos/batches/<batch>/<student>.<ext>`, then
`gateway_submit_student_photo` (removes the stored object if registration fails). The answer per photo is
`submitted`, `already_in_batch`, `not_matched` or `ambiguous`. A batch that has been reviewed refuses new photos (409).

**The administrator** sees pending batches on the Schools page (reminder) and on the school's page (panel): current
photo beside the new photo, remove one photo, approve or reject the whole batch, download the batch as a ZIP. Remove,
approve and reject go through gateway action `admin-photo-batch` (`op: remove | review`): the gateway calls
`admin_remove_student_photo_upload` / `admin_review_student_photo_batch` **with the administrator's own token**
(`is_admin()` is checked in the database), then deletes the returned objects with the service role. The browser still
cannot delete any stored object (D-RET; database tests 05 and 09 unchanged), and the gateway deletes only paths the
database returned that look like student photos.
- **Approve:** each photo becomes its student's photo (archived students are skipped); the replaced photos are deleted
  if nothing else refers to them.
- **Reject:** the batch's photos are unregistered and deleted; students are unchanged.

**Known trade-off.** The `not_matched` answer tells a sender whether an admission number exists at that school. This is
limited by Turnstile, the ticket cap and `STUDENT_PHOTO_IP`, and it reveals nothing else about the student.

**Storage.** Pending photos are kept in the `student-photos` bucket until R2 replaces it. The orphan tool
(`supabase/maintenance`) now also checks the `batches/` folder.

Release order: migration first, then the gateway, then the frontend. The migration is additive (two new tables, four
functions, no change to existing data).
