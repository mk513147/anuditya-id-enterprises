# School data files (public upload and admin review)

Public route: `/file-upload` ("Submit School Data File"). Admin route: `/admin/files` (details open in a dialog).
Full design: [supabase/school-file-submissions.md](supabase/school-file-submissions.md).

> **Status (2026-10-30).** Implemented against Supabase (migrations 13, 14 and 17) and in the demo repository. The
> hosted migration history records 13–14 as applied; 17 (retry safety) is local only. The hosted anonymous API refuses to
> read file records (verified read-only). Upload, review and download were tested locally (unit tests with a fake
> Supabase client, PGlite emulator, demo-mode browser tests), **not** on the hosted project.

## What is stored

- The file itself in the private `school-uploads` bucket at `incoming/<random uuid>.<xlsx|xls|csv>` (max 10 MB).
  Anonymous visitors may only insert there: no read, list, overwrite or delete.
- A record in `uploaded_files`: reference number `FILE-YYYY-NNNNN`, school, contact person and contact details,
  category, description, optional instructions, original name, type, size and review state (`pending`, `approved`,
  `rejected`, `corrections_required`), plus a review history (`uploaded_file_reviews`).
- `submit_school_file` re-checks the active school, every field, the path, the stored object's size and recorded type,
  and always stores `pending`. Since migration `20261017090001` a retry of the same submission returns the original
  reference instead of failing.

## Admin

Search, filters, pagination and overall counts; a detail dialog with the submitter's details, review notes and history;
**Download** creates a 60-second signed link with an attachment disposition, after the record has been read under RLS.

## Known limitations

- The stored content type is the one the browser declared; the server never inspects the bytes (audit F-05). Open
  downloaded spreadsheets with care (do not enable macros or editing for unexpected files).
- The submitter cannot see the review status or notes; corrections reach them only through the contact details.
- Abandoned uploads (no record) are counted on the admin dashboard but never deleted (audit F-03 / F-08).
- In demo mode only metadata is kept, so download is not available there.
