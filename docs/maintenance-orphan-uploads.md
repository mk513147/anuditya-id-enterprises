# Orphaned upload cleanup

Script: `supabase/maintenance/orphan-uploads.mjs`. Tests: `supabase/maintenance/orphan-uploads.test.mjs`, which run in
`npm test` against a fake local server.

**What it removes.** Storage objects that the submission gateway (or an administrator upload) stored but that no database
record references. This happens, for example, when the database refused the submission after the upload.

**What it never removes.** Any object referenced by a record, **whatever its status**: pending, approved, rejected and
archived records all keep their files. Retention is a separate, approved decision; see
[retention-policy-proposal.md](retention-policy-proposal.md). It also never removes:
- objects younger than the threshold (default **72 h**; the minimum allowed is 24 h);
- objects whose path does not match the exact pattern the gateway writes in that bucket (reported as "unrecognised" and
  kept).

| Bucket | Paths considered | Referenced by |
| --- | --- | --- |
| `student-photos` | `submissions/<uuid>.(jpg\|png)` | `students.photo_path` |
| `school-uploads` | `incoming/<uuid>.(xlsx\|xls\|csv)` | `uploaded_files.storage_path` (bucket `school-uploads`) |
| `school-images` | `schools/<uuid>/<uuid>.<img>`, `submissions/<uuid>/<sha256>.<img>` | `school_images.storage_path` |
| `content-images` | `services/<uuid>/<uuid>.<img>`, `feedback/<uuid>/<uuid>.<img>` | `services.image_path`, `feedback.image_path` |

**Safety.**
- **Dry run by default.**
- `--execute` also needs `--project-ref=<ref>` equal to the project in `SUPABASE_URL`.
- References are checked again immediately before each batch of up to 100 is deleted: a record created meanwhile
  protects its file.
- `--max-delete` caps a run (default 500).
- Repeating a run is harmless.
- The server key is read from the environment only, never printed, and publishable / anon keys are refused.

**Running it (staging first, never production without approval).**

```
# in a shell where the staging server key is set as SUPABASE_SECRET_KEY (never in a file in the repository)
SUPABASE_URL=https://<staging-ref>.supabase.co node supabase/maintenance/orphan-uploads.mjs            # dry run
SUPABASE_URL=https://<staging-ref>.supabase.co node supabase/maintenance/orphan-uploads.mjs --json     # dry run, JSON report
SUPABASE_URL=https://<staging-ref>.supabase.co node supabase/maintenance/orphan-uploads.mjs --execute --project-ref=<staging-ref>
```

Review the dry-run report before every execution: per bucket it lists the number of candidates, up to 20 sample paths,
and why the other objects are kept.
