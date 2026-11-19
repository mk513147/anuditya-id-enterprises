# Final production-readiness audit — Anuditya ID Enterprises

Date: 2026-10-27 · Branch `master` at `be6eccd` (working tree was clean at the start) · Changes from this audit are local
and **uncommitted**. Nothing was deployed, pushed, committed or applied to the hosted project.

**Continued 2026-10-30** (same branch and commit; all earlier fixes were confirmed present). The continuation section
below supersedes the earlier verdict, test counts and finding statuses; sections A–I further down are the 2026-10-27
record, kept for history.

## Continuation 2026-10-30 — current state

### Verdict

**1. Ready for controlled staging validation** — not ready for handover as a public production system. Launch blockers:
F-02 (abuse protection), F-03 (retention / erasure decision), applying migrations 17–21 with approval, and hosted
end-to-end verification of the write paths (F-15). Decision sheets and implementation plans:
[launch-blockers-decisions.md](launch-blockers-decisions.md).

### Finding status

| ID | Sev | Status 2026-10-30 | What changed / evidence |
|---|---|---|---|
| F-01 | High | **Fixed locally**, hosted pending | Migration 17 `20261016090001`; DB test 11 (fails without the migration). |
| F-02 | High | **Open — blocker** | Design, configuration names and cut-over order in launch-blockers-decisions.md §B. Not implemented: needs a Cloudflare Turnstile site and an Edge Function deployment, and the current grants must not be revoked before the replacement works. |
| F-03 | High | **Open — blocker (owner/legal decision)** | Retention decision sheet and safe clean-up design (dry run, confirmation, idempotent batches, audit log) in launch-blockers-decisions.md §A, §C. No purge job created. |
| F-04 | Medium | Open | Server-side hashing / random public paths / partial unique index: plan in §D. Docs corrected. |
| F-05 | Medium | Open (partly mitigated in the browser) | Browser checks only help honest users; server plan in §D. |
| F-06 | Medium | Fixed (browser) | Photo signature + decode; stored type from bytes. |
| F-07 | Medium | **Fixed (browser + export)** | `src/lib/imageMetadata.ts`: lossless removal of EXIF/GPS/XMP/comments (JPEG), text/eXIf chunks (PNG), EXIF/XMP (WebP); JPEG orientation kept; pixel data byte-identical; school-image checksum computed on the cleaned bytes; ZIP export also cleans photos stored earlier; malformed files refused. Tests: `imageMetadata.test.ts` (6) and an export test. Not a substitute for server checks (F-05). PNG/WebP orientation stored in EXIF is not preserved (rare). |
| F-08 | Medium | **Fixed locally**, hosted pending | Migration 21: `admin_summary` counts orphans in all three buckets (`byBucket`); dashboard notice; DB test 15; adapter + render tests. Counting only. |
| F-09 | Medium | Fixed locally | `public/_headers` (CSP Report-Only). Needs checking on the deployed site. |
| F-10 | Medium | Fixed | Route error screen. |
| F-11 | Medium | **Fixed** | Production builds honour `VITE_DATA_SOURCE=mock` only with `VITE_ALLOW_DEMO_IN_PRODUCTION=true`; otherwise live data (fail closed; a console error names the setting). Every success screen says "Demo mode — not sent." in demo mode only. Tests: `runtime.test.ts` (+10), browser `demo-mode.mjs` 6/6. **Behaviour change:** an existing deliberate demo deployment must add the new flag. |
| F-12, F-13 | Medium | Open (owner decisions) | Unchanged; see section C below. |
| F-14 | Medium | **Fixed locally**, hosted pending | Migration 20: `school_slug_history`; another school can never take an old link name; old links resolve to their own school. Slugs changed before the migration are not protected. DB test 14; mock + adapter tests. |
| F-15 | Medium | Partly resolved | Hosted catalog checks (read-only, below). Write paths and concurrency still unverified on hosted; the emulator has one connection. |
| F-16, F-17, F-18 | — | Fixed | (2026-10-27) Re-verified present. |
| F-19 | Low | **Fixed further** | Demo repositories and data removed from production bundles (build-time guarded dynamic import). Initial JS 1,417 kB → 1,255 kB (10-27) → **1,219 kB** (gzip 406 → 372 → **366 kB**); no demo strings in the production build. |
| F-20 | Low | **Fixed** | Export keeps paging on short pages (hosted `max_rows`), stops at the exact count / empty page / cap, de-duplicates, reports `truncated` correctly, fails on a later-page error. 5 regression tests (fail on the old code). |
| F-21 | Low | **Fixed** | Lists survive a summary failure (`counts: null`, shown as "—" / "totals unavailable", never invented); a list failure still fails. 12 tests. |
| F-22 | Low | **Fixed locally**, hosted pending | Migration 19: input caps on 3 anonymous lookups; `FOR NO KEY UPDATE` school locks; set-primary locks then re-reads; row locks for order status and student review; expected delivery ≥ order date (`NOT VALID`). DB test 13. `submit_file_upload` dead code kept (test 07 still exercises it; revoked from clients). Real concurrency cannot be exercised in the emulator. |
| F-23 | Low | **Fixed** | Quote dialog: no simulated request, says "not sent yet"; reject confirmation for school images and student submissions; feedback form says what is published; focus moves to the main region on navigation (both layouts). Tests: `ui-honesty.test.tsx`, image e2e step. |
| F-24 | Low | **Fixed** (accidental duplicates) | UI: synchronous guard on the student form. DB (migration 18): a retry of the same request returns the original result (student via photo object + details, file via object + details, feedback via `p_request_id`); a *different* submission with a used object is still refused. DB test 12 (17 assertions) + unit tests. **Does not stop deliberate abuse** (that is F-02). |
| F-25 | Low | Open | `vercel.json` still present next to the Netlify files. |
| F-26 | Low | **Fixed** | Root README rewritten (implemented / tested locally / hosted-verified / manual configuration / not implemented); five stale feature docs corrected; migration table and test counts current. |
| **F-27** | **Medium (new)** | **Fixed** | Student and feedback success screens ALWAYS said "kept in temporary demo memory … not stored", also on the live site, telling real submitters their data was not stored. Now shown in demo mode only (`DemoSubmissionNotice`). |
| **F-28** | **Low (new)** | Open — hosted configuration | Supabase advisor (read-only): Auth "leaked password protection" is disabled. Enable it in Dashboard → Authentication (protects the administrator account). |

### Commands and results (2026-10-30, final code)

| Check | Result | Kind |
|---|---|---|
| `npx tsc -b` | exit 0 | local |
| `npx vitest run` | 40 files, **877 passed**, 0 failed, 0 skipped | local (demo repos + fake Supabase client) |
| `npm run lint` | exit 0; 2 existing warnings (`badge.tsx`, `button.tsx`) | local |
| `npm run build` | exit 0; one >500 kB chunk (exceljs, lazy-loaded) | local |
| `run-db-tests.mjs` | 21 migrations applied; 16 files; **514 assertions, 0 failed** | emulator (PGlite) |
| `provisioning.test.mjs` | **126/126** (preflight now expects 21 versions) | emulator |
| `npm audit --omit=dev` / `npm audit` | 0 / 3 high (dev-only: puppeteer-core → chromium-bidi → old zod) | local |
| Bundle scan (`dist/`) | 0 source maps; no secret key, no service-role JWT; `sb_secret_` only in the guard; one publishable key (public by design); no demo data | local |
| Browser sweep (8 widths, 9 public + 9 admin routes) | 13/14 — the known observation that the router fetches the requested admin page's code chunk during the redirect (no data) | demo build |
| School-image e2e | **21/21** (now includes the reject confirmation) | demo build |
| Demo-mode e2e | **6/6** (refused without opt-in; "not sent" label with opt-in) | production builds, local |
| `supabase migration list --linked` | 1–16 applied; **17–21 pending** | **hosted, read-only** |
| `verify-public-api.mjs --check-get-refused` (now covers `school_images`, `school-images`, the 3 admin image functions and the duplicate pre-check) | 36 checks: **30 PASS, 0 FAIL, 6 INCONCLUSIVE** | **hosted, read-only** |
| Catalog queries via `supabase db query --linked` (metadata only, no row data) | buckets private with the expected limits; Storage policies = the 7 in the migrations (anon INSERT only); anon has **no** table privileges; RLS on every table; anon can execute exactly the 11 intended functions; no client USAGE on `private` | **hosted, read-only** |
| `supabase db advisors --linked` | expected "SECURITY DEFINER callable" warnings (the designed public/admin surface); leaked-password protection off (F-28); 2 unindexed `reviewed_by` FKs; unused-index notes (low traffic) | **hosted, read-only** |

Earlier INCONCLUSIVE items resolved by hosted catalog evidence:
- **Bucket listing:** all three buckets hold objects (counts only: 20 / 2 / 7), yet the anonymous LIST returned nothing, so listing is denied by policy rather than empty.
- **Exposed `private` schema:** PGRST106, and neither client role has USAGE on `private`, so it is neither exposed nor usable.

Still inconclusive:
- **Real-order tracking:** needs an existing order number (not secret) passed as `--order-no=`.
- **GET probe of `track_order`:** a 404 rather than a 405. Tracking is POST-only by design, and DB test 04 covers it.

### Changes in this continuation

- **Migrations** (forward-only, new versions, none applied):
  - `20261017090001_idempotent_public_submissions.sql` (F-24)
  - `20261018090001_rpc_hardening.sql` (F-22)
  - `20261019090001_school_slug_history.sql` (F-14)
  - `20261020090001_orphan_upload_counts.sql` (F-08)
  - with `20261016090001` (F-01), the **pending set is 17–21**.
- **DB tests:** 12–15 new; 00 updated (12 tables, the new one reviewed: RLS on, admin-read only).
- **Provisioning:** the preflight, its static test and the emulator test now expect 21 versions.
- **App:**
  - runtime/demo gating: `runtime.ts`, `services/index.ts`, `mock/demoRepositories.ts`, `mock/demoConstants.ts`, `DataSourceNotice.tsx`, `DemoSubmissionNotice.tsx`, `vite-env.d.ts`, `.env.example`
  - export paging and summary separation: `supabase/students.ts`, `orders.ts`, `files.ts`, `feedback.ts`, `summary.ts`, `dashboard.ts`, types, admin pages, `StatCard.tsx`
  - retry safety: student photo reuse, feedback request id, `StudentForm.tsx`, `FeedbackForm.tsx`
  - slug messages: `supabase/schools.ts`, `mock/schools.ts`
  - metadata removal: `lib/imageMetadata.ts`, `validations/student.ts`, `schoolImage.ts`, `studentPhotoExport.ts`
  - UI honesty and accessibility: `QuoteDialog.tsx`, `SchoolImagesPanel.tsx`, `AdminStudentDetailPage.tsx`, `ScrollToTop.tsx`, `AdminLayout.tsx`, success screens
  - test fixtures: `src/test/imageFixtures.ts`
- **Verification script:** `verify-public-api.mjs` and its test.
- **Docs:** root `README.md`; `docs/order-management.md`, `file-management.md`, `public-pages.md`, `student-management.md`, `advertisement-feedback-admin.md`; `docs/supabase/README.md`, `testing.md`, `phase3-integration.md`, `admin-provisioning.md`; `launch-blockers-decisions.md` (new); this report.

### Hosted configuration required (not done by this audit)

1. Apply migrations 17–21 (with approval, after a backup): see the order below.
2. Netlify: confirm `_headers` is served; do **not** set `VITE_DATA_SOURCE` (or set `VITE_ALLOW_DEMO_IN_PRODUCTION=true` only for a deliberate demo site).
3. Supabase Auth: enable leaked-password protection (F-28); keep sign-ups disabled.
4. Confirm backups / PITR retention (Dashboard → Database → Backups). Not verified.
5. For F-02: a Cloudflare Turnstile site, an Edge Function and its secret (names in launch-blockers-decisions.md).

### Ordered next steps for human approval

1. Review this diff, run `npm ci && npm test && npm run lint && npm run build`, then commit.
2. Read-only: `npx supabase migration list --linked`. Expect 1–16 applied and **17–21 pending** (recalculate if anything else changed).
3. `npx supabase db push --linked --dry-run`. It must list exactly `20261016090001`, `20261017090001`, `20261018090001`, `20261019090001`, `20261020090001`, and nothing else.
4. Take a backup or confirm PITR, then `npx supabase db push --linked`.
5. Re-run the read-only preflight (expects 21 versions) and `verify-public-api.mjs --check-get-refused --order-no=<an existing order number>`.
6. Deploy the frontend **after** step 4 (the feedback request id and the orphan figures need migrations 18 and 21; the current frontend keeps working with the new database).
7. Staging smoke test with fictional data, then reject or archive it:
   - a student submission, including a retry after a forced network drop;
   - a file submission and an image submission, then their reviews;
   - an order (create → track → rotate);
   - both exports;
   - login and logout;
   - a CSP Report-Only console check.
8. Decide F-03 (retention sheet) and implement F-02 (+ F-04/F-05) before opening the public forms widely.


## A. Verdict

**PASS WITH BLOCKERS — ready for controlled staging validation, not for public production handover.**

The access-control core is sound and was confirmed both locally and (read-only) against the hosted API:
- RLS everywhere, no client DELETE, a single administrator enforced by the database, and SECURITY DEFINER functions with `search_path=''`.
- Public RPCs cannot set privileged fields, all buckets are private, and tracking codes are hashed.

Four items block a public launch (section I).

## B. Scope and limitations

| Kind | What |
| --- | --- |
| Inspected (static) | All of `src/`, 17 migrations, 12 DB test files, provisioning SQL, verification scripts, `public/`, `vercel.json`, `vite.config.ts`, docs. Four parallel reviewers (DB/RLS, frontend/auth, uploads/exports, workflows/retention), with every High finding re-verified by hand. |
| Executed locally | Clean `npm ci` from the lockfile (in a scratch copy), `tsc -b`, vitest, oxlint, production build, `npm audit`, PGlite DB emulator tests, provisioning emulator tests, Puppeteer browser tests on a **demo-mode** build (in-memory data, local fake auth stub). |
| Executed against hosted (read-only) | `npx supabase migration list --linked`; `node supabase/verification/verify-public-api.mjs --check-get-refused` (anonymous key, GET/allow-listed read-only RPCs, no writes). |
| Not verified | Hosted behaviour of uploads, Storage metadata, RLS bypass of definer functions on `storage.objects`, the school-image RPCs on hosted, concurrency (PGlite is single-connection), upgrade with existing data, real login/session expiry against hosted Auth, backups/PITR, Netlify headers in production. |

Demo-mode browser tests exercise the UI and the mock repository, **not** the Supabase repositories. The Supabase repositories are covered by unit tests with a fake client, and the SQL by the emulator.

## C. Findings

Severity follows the brief. "Fixed" means fixed **locally** with a regression test, not applied to hosted.

| ID | Sev | Area | Location | Evidence | Impact | Action | Regression test | Remaining risk |
|---|---|---|---|---|---|---|---|---|
| F-01 | **High** | Reference numbers | `private.format_reference` (migration `20261011150001`, used by students/files/orders) | `lpad('100000',5,'0')` = `'10000'` (reproduced in PGlite). Without the fix, the anonymous submission after #100000 fails with 23505. Rejected submissions also consume sequence values (BEFORE trigger runs before CHECKs). | Student #100000+, file #100000+ and order #10000+ collide permanently. Anyone can burn values by sending invalid submissions, permanently breaking public submissions. | **Fixed:** new migration `20261016090001_reference_number_width.sql` (same signature, grants kept). **Hosted application pending approval.** | `supabase/tests/database/11_reference_numbers.test.sql` (9 assertions; 5 fail without the migration) | Sequence burning still possible (see F-02), but now harmless. |
| F-02 | **High** | Abuse / rate limiting | All anon RPCs and insert policies (migrations 10, 13, 14, 16) | No throttle, CAPTCHA or per-IP limit anywhere. M10 itself says "Phase B must put them behind a server function with bot protection" — never done. Anon can upload unlimited 2/10/5 MB objects (no delete path) and create unlimited pending rows. | Storage cost, flooded review queues, availability. | **Recommend:** Edge Function with Turnstile + per-IP limits for `submit_*` and uploads, then revoke the direct anon grants. Interim: Supabase Auth/API rate limits, per-school daily caps. | — | **Release blocker.** |
| F-03 | **High** | Retention / minors' data | Whole schema (no DELETE grant; no purge job) | No way to delete a student, photo, file, rejected image or contact detail; orphaned uploads accumulate. | Cannot honour erasure requests; minors' photos kept indefinitely. Legal exposure (e.g. India DPDP Act 2023; confirm with counsel). | **Recommend:** agree a retention policy (section F), then a service-role purge job with dry-run and audit log. | — | **Release blocker (owner/legal decision).** |
| F-04 | Medium | Public school images | `submit_school_image`, `schools.ts` `storeImage` (409 handling) | The SHA-256 in the object name is browser-declared and never verified. | A direct caller can squat a known image's checksum: a genuine submitter's image becomes the squatter's bytes, or the image is reported "already present" and blocked for the admin too (rejected rows keep the slot). Requires knowing the image's bytes; the admin reviews every public image. | **Documented** (`exports-and-school-images.md`). Fix needs server-side hashing (Edge Function) and a partial unique index `where review_status <> 'rejected'` (migration). | — | Open. |
| F-05 | Medium | Upload content trust | `submit_student`, `submit_school_file`, image RPCs | Type checks read `storage.objects.metadata->>'mimetype'`, which is the uploader's Content-Type; only size is server-measured. Migration comments claiming "never trusts the browser" are inaccurate (applied migrations not edited; docs corrected). | Arbitrary bytes labelled as image/xlsx/csv can reach the admin. CSV/XLS opened in Excel → formula/macro risk. | **Recommend:** server-side sniff/re-encode (Edge Function), AV scan for spreadsheets, consider dropping `.xls`, warn admins on download. | — | Open. |
| F-06 | Medium | Student photo | `src/validations/student.ts`, both student repositories | No signature or decode check; extension chosen from name/type, so bytes and extension could disagree. | Renamed/corrupt files accepted from honest users. | **Fixed (client-side):** `inspectPhoto` checks the bytes are JPEG/PNG and decodable; stored type/extension come from the bytes. Error shown on the photo field. | `adapters.test.ts` "refuses a photo whose bytes are not a JPEG/PNG…" | Direct API callers bypass browser checks (F-05). |
| F-07 | Medium | Privacy | All image uploads | No EXIF/GPS stripping anywhere; ZIP export copies bytes unchanged. | Location/device metadata of minors stored and exported. | **Recommend:** canvas re-encode before upload (also fixes orientation); confirm acceptable quality loss with the owner. | — | Open. |
| F-08 | Medium | Orphans | `admin_summary` (migration 14) | `unregisteredUploads` ignores the `school-images` bucket and is shown nowhere in the UI; student photo retry uploads a new object each time. | Silent storage growth; no operator visibility. | **Recommend:** include `school-images`, show the count, reuse the path on retry (like `files.ts`), add a cleanup job (F-03). | — | Open. |
| F-09 | Medium | Security headers | `public/` (no `_headers`, no `netlify.toml`) | No CSP, frame-ancestors, nosniff, Referrer-Policy, HSTS. The admin session sits in localStorage. | XSS would expose the admin session; clickjacking possible. | **Fixed locally:** `public/_headers` with enforced nosniff/Referrer/X-Frame-Options/Permissions/HSTS, asset caching, noindex for admin/login, and a **Report-Only** CSP. | Build check: `dist/_headers` emitted | Enforce CSP after checking exports under Report-Only. Verify headers on the deployed site. |
| F-10 | Medium | Routing resilience | `src/router.tsx` | No `errorElement`: any render error or a stale chunk after a redeploy showed React Router's raw error screen. | Broken page with technical text. | **Fixed:** `RouteErrorPage` on both top-level routes (friendly message, reload/home; recognises stale chunks). | Static only: an SSR test cannot trigger error boundaries. **Manual check recommended.** | — |
| F-11 | Medium | Configuration | `src/services/runtime.ts` | `VITE_DATA_SOURCE=mock` is honoured in production builds. | One wrong env var deploys a site whose forms "succeed" into memory. | **Recommend** (business decision, may affect a current demo deployment): require an extra explicit flag in production and show demo mode on every success screen. | — | Open. |
| F-12 | Medium | Student review | `admin_review_student` (migration 10) | No history, reason or reviewer; any transition allowed; editing an approved record keeps it approved. | Decisions cannot be reconstructed; printed data can differ from approved data. | **Owner decision** on rules, then a `student_reviews` table (migration). | — | Open. |
| F-13 | Medium | Orders | `admin_set_order_status` (migration 10) | Any status to any status; no cancel state; no order edit; no row lock (last write wins); codes never expire. | Business-rule gaps. | **Owner decision** on the transition graph, cancellation and post-delivery tracking. | — | Open. |
| F-14 | Medium | Schools | slug edit (`SchoolFormDialog`, schools table) | A freed slug can be taken by another school; old links then submit to the wrong school. | Minors' data to the wrong school. | **Recommend:** slug history and no reuse (migration). | — | Open. |
| F-15 | Medium | Verification gap | Emulator | Upgrade-with-data, concurrency, real Storage metadata keys and definer RLS bypass on `storage.objects` are untested. | Hosted behaviour may differ. | **Recommend:** run DB tests 05/07–10 on a local `supabase start` stack; hosted smoke test (section G). | — | Open. |
| F-16 | Low–Med | Photo ZIP export | `studentPhotoExport.ts`, `StudentPhotoExportDialog.tsx` | Cancelling during "Building the archive" still downloaded the ZIP. | Personal data saved after the admin cancelled. | **Fixed:** abort checked after `generateAsync`; no progress or download after abort. | `studentPhotoExport.test.ts` "cancelling while the archive is written…" (fails on old code) | Downloads keep running after the size cap is hit (wasted transfer). |
| F-17 | Low | Auth cache | `authController.ts` `verifyRole` | If the role is withdrawn mid-session the UI closes but cached admin data stayed in memory. | Stale private data in memory. | **Fixed:** cache cleared on admin → not-admin. | `authController.test.ts` "drops the cached admin data…" | — |
| F-18 | Low | Dependencies | `zod` 4.6.5 (prod), `vite` 8.3.2 (dev) | `npm audit`: 4 high. | Memory exhaustion advisory (zod, browser-side); dev-server issues (vite). | **Fixed:** zod 4.6.7, vite 8.3.4. Production audit: 0. | Full suite re-run | 3 dev-only highs via `puppeteer-core` → `chromium-bidi` → old zod (local test tooling only). |
| F-19 | Low | Performance | `src/router.tsx` | Single 1.4 MB entry chunk with all admin pages and mock data. | Slow first load on mobile. | **Partly fixed:** admin pages and layout lazy-loaded. Initial JS 1,417 kB → 1,255 kB (gzip 406 → 372 kB). | `auth.security.test.ts` (guard still wraps every admin route); browser sweep | Mock data and the Supabase client remain in the entry chunks; lazy-load the mock repositories. |
| F-20 | Low | Exports | `supabase/students.ts` export loop | Stops after a short page; if hosted PostgREST `max_rows` < 1000 the export is silently truncated with `truncated:false`. | Incomplete export. | **Recommend:** check `max_rows` on hosted; loop until an empty page or use `count:'exact'`. | — | Open (hosted setting unknown). |
| F-21 | Low | Admin lists | students/orders/files/feedback repositories | Page and `admin_summary` fetched in `Promise.all`; a summary failure blanks the list. | Partial failure looks total. | Recommend: fetch counts separately. | — | Open. |
| F-22 | Low | Misc DB hardening | migrations 10, 15, 16 | `track_order`/`resolve_school`/`school_image_already_present` inputs have no length cap; anon `FOR UPDATE` on `schools`; set-primary reads before locking (raw 23514 under a race); unused `section` index; `submit_file_upload` dead code; `expected_delivery < order_date` accepted. | Minor contention/robustness. | Recommend: a follow-up hardening migration. | — | Open. |
| F-23 | Low | UX | `SchoolImagesPanel`, `AdminStudentDetailPage`, `QuoteDialog` | One-click reject; Quote dialog fakes a 900 ms request and says "prepared"; no focus on route change; feedback form does not say the name is published. | Minor UX/honesty issues. | Recommend. | — | Open. |
| F-24 | Low | Duplicate submissions | Student/feedback/file RPCs | No idempotency key; a lost response then retry creates a duplicate pending record. The student form has no synchronous re-entry guard. | Duplicate pending rows (admin can archive/reject). | Recommend: client request UUID deduplicated in the RPC. | — | Open. |
| F-25 | Low | Hosting config | `vercel.json` and `public/_redirects` both present | Deploy target ambiguous. | Confusion. | Recommend: keep the Netlify files, delete `vercel.json` once confirmed. | — | Open. |
| F-26 | Low | Docs | `docs/` | The README status said migrations 13+ were not applied, but the hosted history records 1–16. Several docs (`order-management.md`, `file-management.md`, `public-pages.md`, `student-management.md`) still describe in-memory/prototype behaviour; the root `README.md` is the Vite template. | Misleading handover. | **Partly fixed:** migration statuses, test counts, and the checksum/type-trust claims. Remaining stale docs listed here. | — | Open. |

Verified as sound (no finding):
- Admin role is read from `profiles`, which no client can write.
- No `user_metadata` reliance; signups are off.
- Error mapping never forwards raw Postgres/Storage text.
- No `dangerouslySetInnerHTML`; all `target=_blank` links are `noopener`.
- No open redirect (`safeAdminDestination`).
- Tracking: 125-bit codes, only a hash is stored, identical empty response for every failure, POST-only, and rotation invalidates the old code.
- Signed URLs last 60–300 s and are never logged or exported.
- Excel exports write literal values only (no formulas) and keep leading zeros.
- ZIP entry names are sanitised (no path traversal).
- No source maps are emitted.
- The production build never silently falls back to demo data.

## D. Test results (all observed in this audit)

| Check | Command | Result | Kind |
|---|---|---|---|
| Clean install + build | `npm ci && npm run build` (scratch copy of HEAD) | exit 0 / exit 0 | local |
| TypeScript | `npx tsc -b` | exit 0 | local |
| Unit/component | `npx vitest run` | 37 files, **827 passed**, 0 failed, 0 skipped | local (mock + fake Supabase client) |
| Lint | `npm run lint` | exit 0; 2 warnings (existing `badge.tsx`, `button.tsx`) | local |
| Production build | `npm run build` | exit 0; one >500 kB chunk warning (exceljs, lazy) | local |
| DB tests | `run-db-tests.mjs` (PGlite) | 17 migrations applied; 12 files, **461 assertions, 0 failed** | emulator |
| Provisioning | `provisioning.test.mjs` | **126/126** | emulator |
| Dependency audit | `npm audit --omit=dev` / `npm audit` | 0 / 3 high (dev-only, test tooling) | local |
| Bundle/secret scan | grep of `dist/assets` | No service-role JWT, no secret key. `sb_secret_` occurs only in the guard that refuses secret keys. One publishable key (expected). 0 `.map` files. | local |
| Browser sweep | `scratchpad/audit/sweep.mjs` | **13/14** (see note) | demo build |
| Public image e2e | `scratchpad/pubimg/e2e.mjs` | **20/20** | demo build |
| Hosted public API | `verify-public-api.mjs --check-get-refused` | 30 checks: **25 PASS, 0 FAIL, 5 INCONCLUSIVE** (exit 3) | **hosted, read-only** |
| Hosted migration history | `supabase migration list --linked` | 1–16 recorded as applied; 17 missing | **hosted, read-only** |

Browser sweep details:
- No horizontal overflow on 9 public routes at 320/360/390/412/768/1024/1280/1440 px, or on 9 admin pages at 320/390/768 px.
- Unique page titles; all internal links resolve; nested-route refresh works.
- Unknown public and admin routes show not-found.
- A signed-out visit to `/admin/*` redirects to the login page.
- The first Tab lands on a visible skip link.
- No console errors, no broken resources, no external requests besides Google Fonts.

The one failure: for a signed-out visit to `/admin/students`, React Router fetched that page's code chunk while the guard redirected. No admin data was loaded, and JavaScript is public in any case. This is reported as observed, not as a security issue.

The hosted check does not yet cover `school_images`, the `school-images` bucket or the image RPCs. Its 5 INCONCLUSIVE items need:
- an existing order number (`--order-no=`);
- non-empty buckets to prove they are not listable;
- a Dashboard check of the exposed schemas.

## E. Endpoint inventory

Anon-callable (also callable by `authenticated`); all SECURITY DEFINER with `search_path=''`:

| Function | Purpose | Validation (DB) | Limits | Tests |
|---|---|---|---|---|
| `list_active_schools()` | id+name of active schools | — | none | 02 |
| `resolve_school(slug)` | school by slug, only if active | — | none; no input cap | 02 |
| `list_enabled_services()` / `list_published_advertisements()` | public catalogue | DB-clock time window for ads | none | 02, 06 |
| `list_approved_feedback(n)` | approved feedback | n clamped 1–100 | 100 rows | 02, 06 |
| `submit_student(…)` | pending student | active school; CHECK lengths; photo path regex, object exists, mime/size (client-declared mime), unused | none (F-02) | 03, 07, 11 |
| `submit_feedback(…)` | pending feedback | rating 1–5; name 2–60, org ≤100, message 10–600 | none | 06 |
| `track_order(no, code)` | minimal order status | hash compare; empty on every failure | none; no input cap | 04 |
| `submit_school_file(…)` | pending file | active school; contact rules; path regex; extension = name; object exists; mime in list | 10 MB bucket; none | 08 |
| `school_image_already_present(school, sha)` | dedupe pre-check | sha format | none | 10 |
| `submit_school_image(…)` | pending public image | active school (row lock); contact/note; path = checksum name; mime = extension; ≤5 MB | 5 MB bucket; none | 10 |

Admin-only (granted to `authenticated`; each re-checks `private.is_admin()` → 42501):
- `admin_summary`
- `admin_review_student`
- `admin_create_order`
- `admin_rotate_tracking_code`
- `admin_set_order_status`
- `admin_review_file`
- `admin_register_school_image`
- `admin_set_primary_school_image` (approved only)
- `admin_review_school_image`

Tests 00/01/04/06/07/08/09/10 cover these; hosted anon refusal is confirmed for the functions the verify script probes.

Storage: three private buckets.
- Anon/authenticated: INSERT only, into fixed path patterns. There is no UPDATE policy, so nothing can be overwritten.
- Admin: SELECT on all three buckets, and DELETE only on unregistered `school-images` objects.

Tables:
- RLS is on for all 11 tables.
- anon has no table privileges; non-admin `authenticated` sees only its own profile.
- No client has DELETE.

## F. Data-retention matrix (PROPOSALS — require business/legal confirmation)

| Data | Purpose | Proposed trigger → period | Dependencies | Deletion method | Approval | Recovery/audit |
|---|---|---|---|---|---|---|
| Student record + photo | ID card production | Order delivered / school year end → 1 year, or on erasure request | Orders reference the school, not the student | Service-role job: delete photo object, then anonymise or delete the row | Owner + legal | Job log (ids, counts, no PII); backups expire per PITR window |
| Rejected/archived students | Dispute handling | Rejection/archive → 90 days | none | Same job | Owner | Same |
| Unregistered uploads (all 3 buckets) | none (failed uploads) | Upload → 24–72 h | Must exclude paths referenced by any row | Service-role sweep using the `admin_summary` predicate, dry-run first | Owner | Dry-run report before deletion |
| School data files + contact details | Card data intake | Review closed → 6–12 months | Review history | Delete object; keep a minimal history row | Owner + legal | Review history kept |
| School images (approved) | School branding | While the school is a customer | Primary image | Admin action, or on school offboarding | Owner | — |
| School images (rejected/pending public) + submitter contact | Moderation | Rejection → 30–90 days | Frees the checksum slot (F-04) | Service-role job | Owner | Count logged |
| Orders + status history | Business/tax records | Delivery → per tax rules (often several years in India; confirm) | Tracking hash | Keep; may null the tracking hash after N days | Accountant/legal | — |
| Feedback | Testimonials | Rejected → 90 days; approved → until withdrawn | none | Job / admin | Owner | — |
| Admin profile/reviewer ids | Accountability | Replacing the admin nulls `reviewed_by` today | FK SET NULL | Prefer keeping a denormalised reviewer label | Owner | — |

No automatic deletion was implemented in this audit.

## G. Deployment checklist (each step needs human approval)

1. Review and commit this audit's changes. Run `npm ci && npm test && npm run lint && npm run build`.
2. Migration-history reconciliation (read-only): `npx supabase migration list --linked`. Expect 1–16 applied and 17 pending. Run `supabase/provisioning/01_preflight_read_only.sql` in the SQL editor; it now expects 17 versions, so check 2 fails until 17 is applied.
3. Dry run: `npx supabase db push --linked --dry-run`. It must list **only** `20261016090001`.
4. Take a backup or confirm PITR (Dashboard > Database > Backups), then `npx supabase db push --linked`.
5. Hosted security checks:
   - `node supabase/verification/verify-public-api.mjs --check-get-refused --order-no=<a real order no>`;
   - extend it to `school_images` / `school-images` (a list must be denied, and the image RPCs refused for anon where admin-only);
   - re-run the preflight.
6. Netlify: set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`, and **do not** set `VITE_DATA_SOURCE=mock`. Build `npm run build`, publish `dist`. Confirm `_headers` with `curl -I`. Watch the Report-Only CSP in the browser console while running both exports, then enforce it.
7. Smoke test on the deployed site:
   - each public page;
   - one test student submission with a fictional record, then archive or reject it;
   - one file and one image submission, then review them;
   - admin login/logout;
   - order create → track → rotate;
   - Excel and ZIP export.
8. Rollback:
   - Frontend: Netlify "Publish previous deploy".
   - Migration 17 is forward-only and harmless. Rollback would be `create or replace` of the old function body, which is **not** recommended (it reintroduces F-01).
9. Monitoring:
   - Supabase logs for 42501/23505 spikes;
   - storage growth per bucket;
   - the `admin_summary` orphan count;
   - Netlify deploy notifications.

## H. Handover checklist

- **Environment variables (names only):**
  - frontend: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, optional `VITE_DATA_SOURCE` (leave unset in production);
  - verification scripts: `SUPABASE_URL`, `SUPABASE_ANON_KEY`;
  - never in the frontend: the service-role key and the DB password.
- **Admin access/recovery:** a single administrator (DB-enforced). Follow `docs/supabase/admin-provisioning.md` and the `supabase/provisioning/` SQL. Replacing the admin nulls `reviewed_by` on file reviews (F-03/F-26).
- **Tests and build:**
  - `npm test`, `npm run lint`, `npm run build`;
  - DB tests `node supabase/verification/emulator/run-db-tests.mjs` with `PGLITE_ROOT` pointing at a folder with `@electric-sql/pglite`;
  - `node supabase/verification/emulator/provisioning.test.mjs`.
- **Migrations:** section G, steps 2–4 only. Never edit an applied migration.
- **Verifying private Storage and RLS:**
  - DB tests 00/05/09/10;
  - the hosted verify script;
  - Dashboard > Storage: every bucket must be "Private".
- **Known limitations:** F-02 to F-05, F-07, F-08, F-11 to F-15, F-20 to F-26.
- **Backup/recovery:** not verified in this audit. Confirm the plan's backup and PITR retention in the Dashboard. There is no Storage-object versioning, so deleted objects are unrecoverable.
- **Failed uploads/cleanup:** today they accumulate. Do not delete objects by hand while a `school_images`/`students`/`uploaded_files` row references the path. Implement the dry-run sweep from section F first.
- **Files changed by this audit:**
  - `package.json`, `package-lock.json` (zod 4.6.7, vite 8.3.4);
  - `public/_headers`;
  - `src/router.tsx`, `src/layouts/LazyAdminLayout.tsx`, `src/pages/RouteErrorPage.tsx`;
  - `src/features/auth/authController.ts`;
  - `src/features/students/admin/studentPhotoExport.ts`, `StudentPhotoExportDialog.tsx`, `src/features/students/components/StudentForm.tsx`;
  - `src/validations/{student,schoolImage,imageSignature}.ts`;
  - `src/services/{mock,supabase}/students.ts`;
  - tests: `auth.security`, `authController`, `provisioning.static`, `studentPhotoExport`, `repositories`, `students`, `adapters`;
  - `supabase/migrations/20261016090001_reference_number_width.sql`, `supabase/tests/database/11_reference_numbers.test.sql`;
  - `supabase/provisioning/01_preflight_read_only.sql`, `supabase/verification/emulator/provisioning.test.mjs`;
  - `docs/supabase/{README,testing,admin-provisioning,exports-and-school-images,school-file-submissions}.md`;
  - this report.

## I. Final recommendation

**Ready only for controlled staging validation.** Unresolved release blockers:

1. **F-02** No server-side abuse protection on anonymous writes and uploads (Edge Function + CAPTCHA + rate limits).
2. **F-03** No retention/erasure capability for minors' data. Needs an agreed policy and a purge job.
3. **F-01 on hosted:** migration `20261016090001` is fixed locally but **not applied**. Apply it with approval (section G).
4. **Hosted verification gap (F-15):** the school-image flow, Storage metadata assumptions and the upgrade path have not been verified against hosted Supabase. Run the section-G smoke and security checks.

Strongly recommended before launch:
- F-04/F-05: server-side content verification;
- F-07: EXIF stripping;
- F-09: enforce the CSP after Report-Only;
- F-11: guard against demo mode in production.
