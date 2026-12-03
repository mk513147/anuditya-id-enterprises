# Anuditya ID Enterprises — Student ID Card & Printing Portal

A public website for schools, parents and customers, and a protected administrator panel, built with React 19,
TypeScript, Vite and Tailwind CSS on Supabase (Auth, PostgreSQL with Row Level Security, RPC functions, private Storage),
hosted on Netlify.

> **Readiness (2026-10-30): ready for controlled staging validation, not for public production.** Open launch blockers:
> server-side abuse protection for anonymous submissions, an approved data-retention / erasure process, applying the
> pending migrations, and hosted end-to-end checks. See [docs/audit/final-audit-2026-10-27.md](docs/audit/final-audit-2026-10-27.md).

## What it does

| Area | Public | Administrator |
| --- | --- | --- |
| Student details | `/student-form`, `/school/:slug` (per-school link): details + photo, always **pending** | review (approve / reject), edit, archive / restore, Excel export, ZIP export with photos |
| School data files | `/file-upload` → "Submit School Data File" (xlsx / xls / csv, 10 MB) | review with notes and history, signed download |
| School images | `/file-upload` → "Submit School Images" (JPEG / PNG / WebP, 5 MB, 20 per batch), always **pending** | upload (approved), review, choose the primary image |
| Orders | `/job-status`: order number **and** secret tracking code | create (code shown once), change status, issue a new code |
| Services, offers | `/services`, `/advertisement`, Home | create, publish / enable, schedule; service image as a link **or an upload**; create draft services from an image ZIP; download service images as a ZIP (original file names) |
| Feedback | `/feedback`, always **pending**, optional photo (https link or upload, private until approved) | approve / reject (only approved feedback and its photo are public); download photos as a ZIP |

There is exactly one administrator account (enforced by the database). There is no public sign-up.

## Status of each part

| | Meaning |
| --- | --- |
| **Implemented** | All features above, in both the Supabase repositories (`src/services/supabase/`) and the demo repositories (`src/services/mock/`). |
| **Tested locally** | 876+ unit/component tests (Vitest; Supabase repositories against a fake client), database tests for every migration in an in-memory PostgreSQL emulator (PGlite), provisioning tests, demo-mode browser tests (Puppeteer). |
| **Verified on the hosted project (read-only)** | Migrations 1–16 recorded as applied; anonymous access: every private table and admin function refused, public functions return only public columns, private buckets not listable, tracking needs the secret code; grants, RLS and Storage policies inspected by catalog queries. See the audit report. |
| **Not verified on the hosted project** | Submissions, uploads, reviews, exports and logins end to end (they would write data); migrations 17–22 (not applied). |
| **Needs manual configuration** | Netlify environment variables; Supabase Auth settings (sign-ups off, leaked-password protection); backups / PITR; the Content-Security-Policy (shipped as Report-Only). |
| **Not implemented** | Rate limiting / CAPTCHA for anonymous submissions; retention and deletion of personal data; server-side content verification of uploads; cancelled orders and order editing; review history for students and images. |

## Run it

```sh
npm ci
npm run dev        # http://localhost:5173 — uses Supabase if .env.local is set, otherwise demo data
npm test           # unit and component tests
npm run lint
npm run build      # type-check + production build into dist/
```

Database tests (no Docker or hosted project needed):

```sh
npm install --no-save @electric-sql/pglite   # or set PGLITE_ROOT to a folder where it is installed
node supabase/verification/emulator/run-db-tests.mjs
node supabase/verification/emulator/provisioning.test.mjs
```

Read-only checks of a hosted project (anonymous key only; never writes): `node supabase/verification/verify-public-api.mjs --check-get-refused`.

## Configuration (names only — never commit values)

Copy `.env.example` to `.env.local` (git-ignored).

| Variable | Where | Notes |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | build (public) | the bare project URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | build (public) | publishable / anon key only; a secret or service-role key is refused at start-up |
| `VITE_DATA_SOURCE` | build, optional | leave **unset** in production. `mock` = in-memory demo data |
| `VITE_ALLOW_DEMO_IN_PRODUCTION` | build, optional | a production build uses demo data only if this is exactly `true` **and** `VITE_DATA_SOURCE=mock` |
| `VITE_TURNSTILE_SITE_KEY` | build (public) | Cloudflare Turnstile **site** key; required for live public submissions (the forms say "unavailable" without it). Not needed for demo data |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | verification scripts | optional alternatives to the two `VITE_` values |
| `TURNSTILE_SECRET_KEY`, `SUBMISSION_TICKET_SECRET`, `RATE_LIMIT_SALT`, `ALLOWED_ORIGINS`, `CLIENT_IP_SOURCE` | Edge Function secrets | server-side only (`supabase secrets set`); see [docs/submission-gateway.md](docs/submission-gateway.md) |

Every `VITE_` value is compiled into the public site. The service-role key, secret keys and the database password must
never be placed in the frontend, a `VITE_` variable or a committed file.

## Database changes

Migrations live in `supabase/migrations/` and are forward-only: never edit one that has been applied. To apply (after
review and a backup), see the deployment checklist in the audit report: `npx supabase migration list --linked`, then
`npx supabase db push --linked --dry-run`, then `npx supabase db push --linked`. Migration `20261022090001` (submission
gateway) must be applied together with deploying the `submissions` Edge Function; see docs/submission-gateway.md.

## Documentation

- [docs/audit/final-audit-2026-10-27.md](docs/audit/final-audit-2026-10-27.md) — findings, test evidence, deployment and handover checklists
- [docs/supabase/README.md](docs/supabase/README.md) — schema, migrations, repository mapping
- [docs/submission-gateway.md](docs/submission-gateway.md) — public submissions and image uploads through the Edge Function: Turnstile, rate limits, server-side image validation (not yet deployed)
- [docs/supabase/security.md](docs/supabase/security.md), [docs/supabase/testing.md](docs/supabase/testing.md)
- [docs/supabase/admin-provisioning.md](docs/supabase/admin-provisioning.md) — creating and recovering the administrator
- Feature notes: [service & feedback images, ZIP import / download](docs/content-images.md), [orders](docs/order-management.md), [files](docs/file-management.md), [students](docs/student-management.md), [school images](docs/supabase/exports-and-school-images.md), [school links](docs/school-links.md)
