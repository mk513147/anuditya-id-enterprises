# Launch blockers: decisions and implementation plans

Companion to [final-audit-2026-10-27.md](final-audit-2026-10-27.md). Written 2026-10-30 for the business owner (section A)
and the engineer who will implement the fixes (sections B–D). Nothing in this document has been implemented or deployed;
the proposals need approval first.

---

## A. Decisions the business owner must make (with legal / accounting advice)

The site collects personal data about **children** (name, parents' names, date of birth, address, mobile, photo). Nothing
is ever deleted today: there is no way to honour a deletion request, and abandoned uploads stay forever. Please confirm or
change each row below. **The periods are proposals, not established requirements.** India's Digital Personal Data
Protection Act, 2023 (children's data, purpose limitation, erasure) and tax record rules should be checked with counsel /
your accountant.

| # | Data | Why we keep it | Depends on | Proposed trigger → period | How it would be removed | Needs approval from | Recovery / audit |
|---|---|---|---|---|---|---|---|
| 1 | Student record (details) | Print the ID card; answer the school's questions | Orders reference the **school**, not the student | Card delivered for that school's order, or end of the academic year → **12 months** | Anonymise the row (keep reference number, school, dates; blank the personal fields) or delete | Owner + legal | Purge log: reference numbers and counts only |
| 2 | Student photo | Printing | Row 1 | Same as row 1, or earlier: **30 days after the order is Delivered** | Delete the Storage object, then clear `photo_path` | Owner + legal | Log entry; no copy kept |
| 3 | Rejected / archived students | Disputes, duplicates | — | Rejection or archive → **90 days** | As rows 1–2 | Owner | Log |
| 4 | Completed orders + status history | Business and tax records, support | Tracking hash | **Keep** for the statutory period (often several years; confirm). Optionally clear the tracking hash 90 days after delivery so old codes stop working | Clear hash only | Accountant | — |
| 5 | Cancelled orders | — | (cancellation does not exist yet) | Decide when cancellation is designed | — | Owner | — |
| 6 | School data files + submitter contact | Prepare the card data | Review history | Review closed (approved / rejected) → **6 months** | Delete the object; blank contact details; keep the reference number and review history | Owner + legal | Review history kept (no file content) |
| 7 | School images — approved | School branding on cards | Primary image | While the school is a customer; on off-boarding → **90 days** | Admin action or job | Owner | — |
| 8 | School images — pending / rejected public submissions + submitter contact | Moderation | Duplicate rule (a rejected image keeps its checksum slot) | Rejected → **30 days**; pending older than **90 days** → treat as rejected | Delete object and record | Owner | Count logged |
| 9 | Abandoned uploads (objects no record references) | None | Must never touch referenced objects | Older than **72 hours** | Service-role sweep with dry run (section C) | Owner | Dry-run report before every deletion |
| 10 | Feedback (approved) | Testimonials | — | Until the person asks to remove it | Admin | Owner | — |
| 11 | Feedback (pending / rejected) | Moderation | — | **90 days** | Job | Owner | Count logged |
| 12 | Moderation / review history | Accountability | Administrator profile (`reviewed_by` is set to NULL when the admin account is replaced) | Same as the record it belongs to | With the record | Owner | — |
| 13 | Purge / audit log itself | Prove what was removed | — | **3 years**, no personal data in it | — | Owner | — |

Also decide: who may request deletion (parent, school), how a request is verified, and the response time.

---

## B. F-02 — abuse protection for anonymous submissions (public launch blocker)

**Problem.** Anyone can call `submit_student`, `submit_feedback`, `submit_school_file`, `submit_school_image`, the
lookups (`track_order`, `resolve_school`, `school_image_already_present`), and insert objects into the three private
buckets directly, with the public key, as often as they like. A CAPTCHA or a disabled button in the page does not help,
because the API can be called without the page.

**Smallest safe design that cannot be bypassed** (Supabase Edge Functions + Cloudflare Turnstile):

1. **Edge Function `public-submit`** (Deno, deployed to the same project). For each submission type it:
   - verifies a Turnstile token server-side (`TURNSTILE_SECRET_KEY`, an Edge Function secret — never a `VITE_` value);
   - applies a per-IP and per-school limit using a new table `private.rate_limits (key text, window_start timestamptz, count int)`
     updated atomically (`insert … on conflict … do update … returning count`), e.g. 20 student submissions per IP per
     hour and 300 per school per day (**limits to be agreed** — schools upload whole classes);
   - enforces payload limits before reading bodies (JSON ≤ 16 KB; files by `Content-Length`);
   - for uploads, returns a **signed upload URL** (`createSignedUploadUrl`, single path, short expiry) instead of letting the
     browser insert into the bucket;
   - calls the existing `submit_*` function with the service role (`SUPABASE_SERVICE_ROLE_KEY`, provided to Edge Functions
     by the platform — never in the frontend).
2. **Migration (after the function works on staging):** revoke `EXECUTE` on the four `submit_*` functions from `anon`
   and `authenticated`, and drop the three anonymous INSERT policies on `storage.objects`. Only then is the limit
   unbypassable. Keep the read functions public but add the same per-IP limit for `track_order` (call it through the
   function too, or accept the risk: codes are 125-bit).
3. **Frontend:** add the Turnstile widget (`VITE_TURNSTILE_SITE_KEY`, public) to the four forms; send to the function.
4. **Tests:** Deno unit tests for the limiter and token check; DB tests that `anon` can no longer execute `submit_*` or
   insert objects; an end-to-end test on a staging project (not production).

**Configuration needed (names only):** `TURNSTILE_SECRET_KEY` (Edge Function secret), `VITE_TURNSTILE_SITE_KEY`
(Netlify), a Cloudflare Turnstile site, `supabase functions deploy public-submit`.

**Why it is still open:** it needs a Cloudflare account and an Edge Function deployment (external configuration), and
revoking the current grants before the replacement is live would break every public form. Interim mitigations that need
no code: keep Supabase Auth sign-ups disabled, watch Storage growth and the dashboard's "uploads not linked to any record"
notice, and tighten the Supabase API rate limits in the dashboard if abuse appears.

---

## C. F-03 — safe clean-up process (design; do not schedule until section A is approved)

1. **Preview (read-only).** A function `private.retention_candidates(p_category text)` (service role only) returns ids /
   storage paths and counts of what *would* be removed under the approved rules. An object counts as abandoned only when
   it is older than the threshold **and** no row references its exact path (`students.photo_path`,
   `uploaded_files.storage_path`, `school_images.storage_path` — each backed by a unique index; the same predicate
   `admin_summary` uses since migration `20261020090001`).
2. **Separate confirmation.** The job takes the preview's id and a hash of its result; it refuses to run if the
   candidates changed since the preview (no surprise deletions).
3. **Idempotent execution.** Delete Storage objects first (missing objects count as done), then update / delete rows in
   one transaction per batch; record each batch in `private.retention_log (run_id, category, item_count, started_at,
   finished_at, status)` — **no personal data, no paths**. A failed batch can be re-run safely.
4. **Recovery.** Storage deletions cannot be undone (no object versioning). Database rows are recoverable only through
   Point-in-Time Recovery if the plan includes it — confirm in Dashboard → Database → Backups before enabling the job.
5. **Never automatic until approved.** Run manually (dry run, then confirm) for the first months; schedule only afterwards.

---

## D. F-04 / F-05 — server-side verification of uploads (recommended before launch)

**Problem.** The database checks the object's size (measured by Storage) and its content type (declared by the
uploader), and for public school images trusts a SHA-256 the browser computed (the object is named after it). A direct
API caller can therefore store arbitrary bytes labelled as an image or spreadsheet, or "squat" a known image's checksum
so a genuine submission later registers the squatter's object or is reported "already present".

**Design** (in the same `public-submit` Edge Function as section B, after the upload through a signed URL):

1. Download the object with the service role; refuse if larger than the bucket limit.
2. **Images:** check the signature (JPEG / PNG / WebP), decode the header for dimensions (reject 0×0 and absurd sizes),
   optionally re-encode (also strips metadata on the server), and compute the **server's** SHA-256.
3. **Spreadsheets:** `xlsx` — open the ZIP, require `[Content_Types].xml` and `xl/workbook.xml`, refuse `vbaProject.bin`
   (macros) and absurd uncompressed sizes (zip bombs); `xls` — consider refusing (legacy binary, can carry macros);
   `csv` — UTF-8 text without NUL bytes. Cells starting with `= + - @` cannot be neutralised without changing the data, so
   warn the administrator on download.
4. Register with the server-computed checksum and type (the registration functions become service-role only), and delete
   the object if any check fails.
5. **Public image paths:** switch to random object names (`submissions/<school>/<uuid>.<ext>`), keep duplicate detection
   on the server-computed checksum only, and exclude rejected images from the uniqueness rule (partial unique index
   `where review_status <> 'rejected'`) so a rejected squat can never block the real image. Needs a migration.

**What is already done in the browser (helps honest users only):** signature and decode checks for photos and images,
lossless removal of EXIF / GPS / XMP / text metadata before upload and when photos are exported (audit F-06, F-07).
