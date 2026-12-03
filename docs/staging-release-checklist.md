# Staging release checklist (staging only)

For the submission-gateway release:
- migrations **17–23**;
- the Edge Function `submissions`;
- the frontend with Turnstile and gateway calls.

**Production is not covered here and is not approved.** Every hosted step below targets the **staging** project and
needs its own go-ahead. Use **fictional test data only**: no real student, parent or school information.

Background: [submission-gateway.md](submission-gateway.md) (design, limits, measurements),
[maintenance-orphan-uploads.md](maintenance-orphan-uploads.md),
[retention-policy-proposal.md](retention-policy-proposal.md).

## 0. Before you start

- [ ] **Commit the work to a dedicated branch** (e.g. `staging/submission-gateway`). Today it is uncommitted in the working
      tree. Netlify builds from Git. Committing and pushing are your decisions; nothing here does them.
- [ ] **Do not re-link the CLI.** This repository's Supabase CLI is linked to the **production** project. Do not run
      `supabase link` to staging, and do not run any `--linked` command for staging. Name the staging project explicitly
      on every command: `--project-ref <staging-ref>`, and `--db-url` for database pushes. Before every hosted command,
      read the target in it twice.

## 1. Staging Supabase project (new, separate)

- [ ] Create a new project (e.g. `anuditya-staging`) in the same region as production. Note its ref: `<staging-ref>`.
- [ ] Auth: disable sign-ups, and set the 12-character minimum password (as in `supabase/config.toml`).
- [ ] API keys: create a **secret** key and a **publishable** key. The gateway prefers them, and the legacy keys may stay
      enabled for the test.
- [ ] Database password: keep it in your password manager only.
- [ ] Apply **all 24 migrations in order** from a clean database:

  ```
  npx supabase db push --db-url "postgresql://postgres:<password>@db.<staging-ref>.supabase.co:5432/postgres" --dry-run
  ```

  The list must be all 24 files (`20261011150001` … `20261023090001`). Then repeat without `--dry-run`. Enter the URL
  at the prompt or through an environment variable; never commit it.
- [ ] Load `supabase/seed.sql` (fictional services and schools only).
- [ ] Create the single administrator. Follow [supabase/admin-provisioning.md](supabase/admin-provisioning.md) against
      the staging project, then run the read-only preflight `supabase/provisioning/01_preflight_read_only.sql`. Expect
      23 migration versions and OVERALL PASS.
- [ ] Back up the empty, migrated database (Dashboard → Database → Backups, or `pg_dump` to your machine). This is the
      restore point for rollback rehearsals.

## 2. Edge Function (deploy before any frontend points at it)

- [ ] Secrets, staging only:

  ```
  npx supabase secrets set --project-ref <staging-ref> NAME=value
  ```

  Values never go in Git or in tickets.

  | Name | Staging value |
  | --- | --- |
  | `TURNSTILE_SECRET_KEY` | from the staging Turnstile widget (section 4) |
  | `SUBMISSION_TICKET_SECRET` | new random value, at least 32 characters, **different from production** |
  | `RATE_LIMIT_SALT` | new random value, at least 32 characters, different from the ticket secret |
  | `ALLOWED_ORIGINS` | the staging site origin(s) only, e.g. `https://anuditya-staging.netlify.app` |
  | `TURNSTILE_HOSTNAMES` | the staging hostname(s) |
  | `GATEWAY_IP_DIAGNOSTICS` | `enabled` **for step 6 only**, then unset |
  | `CLIENT_IP_SOURCE` | leave unset until step 6 has chosen it |

- [ ] Deploy:

  ```
  npx supabase functions deploy submissions --project-ref <staging-ref>
  ```

  Server-side bundling is fine: the function is 13 files, ~420 KB, with no npm packages. Docker is not needed.
- [ ] The function log shows `{"event":"configured","serverKey":"secret_keys",…}`. Without `CLIENT_IP_SOURCE`, only
      `ip-diagnostics` answers; every submission gets 503 (fail closed).

## 3. Staging frontend (Netlify)

- [ ] Use a **separate Netlify site** (recommended) or a branch deploy whose environment variables are scoped to the
      branch-deploy context only. Never edit the production context's variables.
- [ ] Build settings: `npm run build`, publish directory `dist`. `public/_redirects` (SPA fallback) and
      `public/_headers` (security headers; CSP report-only, allowing Turnstile) are copied automatically.
- [ ] Variables:
  - `VITE_SUPABASE_URL=https://<staging-ref>.supabase.co`
  - `VITE_SUPABASE_PUBLISHABLE_KEY=<staging publishable key>`
  - `VITE_TURNSTILE_SITE_KEY=<staging widget site key>`
  - leave `VITE_DATA_SOURCE` and `VITE_ALLOW_DEMO_IN_PRODUCTION` unset.
- [ ] After the deploy: the public forms show the Turnstile widget, not "submissions unavailable".

## 4. Turnstile (staging widget)

- [ ] In Cloudflare, create a widget for the staging hostname only, mode "Managed". Use its site key in Netlify and its
      secret key in Supabase.
- [ ] Optional first smoke test with Cloudflare's always-pass test keys. Switch to the real staging keys before step 7:
      the test keys do not exercise replay or expiry.

## 5. Database backup and rollback preparation

- [ ] Backup taken (section 1). For production later: a fresh backup immediately before the window.
- [ ] Rollback script reviewed: `supabase/rollback/20261022090001_submission_gateway.rollback.sql`.
  - It is outside `supabase/migrations`, so `db push` never runs it.
  - It restores the direct-submission grants, the six Storage INSERT policies, `submit_feedback(… p_image_url)` and
    `list_approved_feedback` with `image_url`.
  - It deletes nothing.
  - Locally verified: `release-compatibility.mjs --rollback` finds the committed frontend fully working again.
- [ ] **Rehearse on staging:**
  1. Run the rollback in the SQL editor.
  2. Confirm a direct-upload build works: deploy the committed frontend to the staging site.
  3. Restore from the backup, or re-apply migration 23.
  4. Record the result.
- [ ] Rollback order for production, documented and rehearsed:
  1. Publish the previous Netlify deploy.
  2. Run the rollback SQL.
  3. Record the revert in the migration history: `supabase migration repair --status reverted 20261022090001`.
     This is a hosted write; approve it separately.

## 6. Client address (B3): diagnostics, then fix the source

- [ ] With `GATEWAY_IP_DIAGNOSTICS=enabled`, from **two different networks** (office Wi-Fi, phone hotspot):

  ```
  curl -s -X POST https://<staging-ref>.supabase.co/functions/v1/submissions -F action=ip-diagnostics
  ```

- [ ] Repeat, adding fake headers you send yourself:

  ```
  -H "cf-connecting-ip: 198.51.100.1" -H "x-real-ip: 198.51.100.2" -H "x-forwarded-for: 198.51.100.3"
  ```

- [ ] Choose the header, or `xff:<n>` counted from the right, that:
  - shows each network's **real** public address (compare with an IP-lookup site);
  - is **unchanged** by the fake headers.

  If none qualifies, stop and report: per-client limits are not trustworthy on this platform. Turnstile, per-ticket,
  per-school and global limits still apply.
- [ ] Set `CLIENT_IP_SOURCE=header:<name>` or `xff:<n>`, **unset `GATEWAY_IP_DIAGNOSTICS`**, and redeploy.
      `ip-diagnostics` must now answer 400.
- [ ] Submit feedback from both networks. The counters must show one row per network, and spoofed headers must not add
      rows:

  ```sql
  select bucket, hits from private.rate_limit_counters where bucket like 'feedback:ip:%';
  ```

## 7. Functional tests (fictional data)

| # | Workflow | Steps | Expect |
| --- | --- | --- | --- |
| 1 | Student photo | Student form with a fictional pupil and a phone photo (JPEG) | Reference number; record **pending**; photo in `student-photos/submissions/<uuid>.jpg`; no EXIF/GPS in the stored file (download it as admin and inspect) |
| 2 | Feedback, no photo | Submit feedback | Pending; not public |
| 3 | Feedback with photo | Upload a photo; there is no link option | Pending; photo private; after approval shown on `/feedback`; after rejection hidden again |
| 4 | School file | Upload a fictional `.csv`, then a **10 MB `.xlsx`** | Both accepted (10 MB checks the hosted body limit); stored as `text/csv` / `.xlsx` type; a renamed `.exe` → refused |
| 5 | School-image batch | One Turnstile check, 20 images, including a duplicate | 19 submitted, 1 "already present"; pending; private |
| 6 | Admin service image | Sign in as the administrator; set a service image; replace it | New image shown; the old object removed |
| 7 | Admin school image | Upload two images to a fictional school | Registered; checksum from the server |
| 8 | Admin authentication | Call `admin-image` with no token, and with a non-admin token if you create a throwaway user (delete it afterwards) | 403 both times |
| 9 | Turnstile | Reuse one token for two sessions; use a token older than 5 minutes; use a feedback token for the student form | All refused (403) |
| 10 | Rate limit | Submit feedback 6 times in an hour from one network | 6th → 429 with `Retry-After` |
| 11 | CMYK / damaged | A CMYK JPEG; a truncated JPEG; an SVG renamed `.jpg` | The CMYK one is refused in the browser with the RGB guidance; the others are refused with clear messages; nothing stored |
| 12 | Public API | `node supabase/verification/verify-public-api.mjs`, with the staging URL and publishable key in the environment | All PASS: `school_image_already_present` denied; `list_approved_feedback` without `image_url` |

## 8. Image processing load test (B1)

- [ ] Prepare files at exactly the server cap (2560×1952; JPEG, PNG, WebP) and a few phone photos.
- [ ] Send them with `curl`, bypassing the browser's resizing, in a rapid mixed sequence of at least 30 requests. Each
      request needs a fresh ticket, or use the school-image batch (25 uses per ticket).
- [ ] In Dashboard → Edge Functions → `submissions` → Logs / Metrics: there must be **no 546 / WORKER_RESOURCE_LIMIT /
      CPUTime shutdowns**. Record peak memory and CPU per invocation.
- [ ] Send one image just over the cap (e.g. 4100×1300 or 2600×2000): expect 400 "too large".
- [ ] If shutdowns occur, lower the caps together, then redeploy and repeat:
  - server: `MAX_SIDE` / `MAX_PIXELS` in `supabase/functions/_shared/image.ts`;
  - browser: `UPLOAD_MAX_SIDE` / `UPLOAD_MAX_PIXELS` in `src/lib/imageResize.ts`.

## 9. Orphan cleanup (staging only)

- [ ] Produce an orphan on purpose (e.g. a submission refused by the database after upload), wait past the threshold,
      or rehearse with `--min-age-hours=24` and an object older than that.
- [ ] Dry run, then execute with `--project-ref=<staging-ref>`. Only the orphan is removed; referenced files (pending,
      approved, rejected) remain. A second run deletes nothing.

## 10. Sign-off before any production discussion

- [ ] Steps 6 (client address) and 8 (load) passed, with notes.
- [ ] All workflows in section 7 passed.
- [ ] Rollback rehearsed.
- [ ] Retention periods: approved by the owner, or explicitly deferred (nothing is deleted automatically except the
      8-day rate-limit counters).
- [ ] The live Netlify production deploy's commit identified: see the compatibility matrix below.
- [ ] `npm audit` clean. On 2026-12-03 it reported two high-severity React Router advisories (GHSA-2rq8-3rm6-2w8f,
      GHSA-qhgm-jj2j-75wj; fixed in 7.18.5). This app is a client-side SPA (`createBrowserRouter`, no SSR, no
      framework-mode data loading), so neither path is reachable. Still, update `react-router-dom` to ≥ 7.18.5 (7.18.6 is
      more than two weeks old) and re-run the tests before production. The update was not made here: dependency changes
      need your approval.

## Release compatibility matrix

Checked against the actual code and migrations with
`node supabase/verification/emulator/release-compatibility.mjs old=<HEAD src> new=src --rollback`. The check:
- applies migrations 1..N in an emulator;
- verifies every database call each frontend makes: function, parameters, role grant, selected columns, Storage insert
  policy, and gateway prerequisites.

It checks the database level only. "Existing frontend" means the **committed** frontend (HEAD `4505e2a`). The build
actually live on Netlify may be older: confirm it from the Netlify deploy log.

| Frontend | Database | Result | Why (from the check) |
| --- | --- | --- | --- |
| Existing (HEAD) | 1–16 (hosted today) | **Fails for feedback** | HEAD's feedback form sends `p_request_id`, which `submit_feedback` only has from migration 18 (`20261017090001`). Everything else matches. If the live site is HEAD, feedback submission is already broken in production. |
| Existing (HEAD) | 1–22 | **Safe** | No database-level problem found. |
| Existing (HEAD) | 1–23 | **Fails (expected)** | `submit_student`, `submit_feedback`, `submit_school_file`, `submit_school_image`, `school_image_already_present` are no longer executable by anon; there is no INSERT policy for `student-photos`, `school-uploads` or `school-images`. Reads, tracking and admin review still work. |
| New | 1–16 | **Fails** | `admin_clear_service_image` is missing; the `services` / `feedback` image columns are missing (admin pages fail); the gateway fails closed (no `gateway_rate_limit_hit`). |
| New | 1–22 | **Fails (closed)** | The gateway fails closed: no rate limiter. All submissions and admin image uploads are refused; reads work. |
| New + configured gateway | 1–23 | **Safe** | No database-level problem found. Gateway behaviour is covered by 49 Deno tests; the runtime itself by sections 6–8. |
| Existing (HEAD) | 1–23 + rollback script | **Safe** | Rollback verified: no database-level problem. |

**Consequence for production (later, after staging sign-off):**
1. Migrations 17–22 can go first, safely, while the existing frontend stays live. They also fix HEAD's feedback form.
2. The function can be deployed any time; it fails closed until migration 23.
3. Migration 23 and the new frontend must go together in one short window:
   1. pre-build the new frontend as a locked Netlify deploy;
   2. apply 23;
   3. publish immediately.
