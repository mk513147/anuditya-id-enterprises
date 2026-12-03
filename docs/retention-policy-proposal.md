# Data retention and erasure: proposal

**Status: PROPOSAL.** Every period below is a recommendation that needs approval from the business owner, with legal and
accounting advice. They are not established legal requirements. Nothing here has been implemented as automatic
deletion, and no destructive migration exists.

The earlier decision table in [audit/launch-blockers-decisions.md](audit/launch-blockers-decisions.md) (section A)
remains the source of the open questions. This document refines it against the data the system actually stores today.

## 1. What is stored today, and what removes it

| Data | Where | Lifecycle states in the schema | What removes it today |
| --- | --- | --- | --- |
| Student details: name, parents' names, date of birth, address, mobile, admission no., roll no., house, bus route | `public.students` | `approval_status`: pending / approved / rejected; `archived_at` (archive, not delete) | Nothing. Archiving only hides the record. |
| Student photo | `student-photos` bucket, `students.photo_path` | follows the student row | Nothing. An unreferenced photo can be removed by the orphan cleanup (section 4). |
| Orders and their history | `public.orders`, `order_status_history` | `order_status`: Order Received … Delivered (no "cancelled" state exists) | Nothing. |
| School data files (spreadsheets) and submitter contact | `school-uploads` bucket, `public.uploaded_files`, `uploaded_file_reviews` | `review_status`: pending / approved / rejected / corrections_required | Nothing for records. Unreferenced objects: orphan cleanup. |
| School images (admin and public) and submitter contact | `school-images` bucket, `public.school_images` | `review_status`: pending / approved / rejected | Administrator delete of unreferenced objects only. |
| Feedback (name, organisation, message, rating) and its photo | `public.feedback`, `content-images` bucket | `status`: pending / approved / rejected | Nothing. |
| Old visitor image links on feedback | `feedback.image_url` | kept, never shown publicly (SR-04) | Nothing. |
| Service images | `content-images` bucket, `services.image_*` | replaced or removed by the administrator | Replaced images are removed. |
| Administrator account | `auth.users`, `public.profiles` | one administrator | Manual (admin-provisioning.md). |
| Rate-limit counters (hashed addresses, no raw IPs) | `private.rate_limit_counters` | fixed windows | **Automatic:** removed after 8 days (migration 23). |
| School link history | `public.school_slug_history` | permanent by design (protects shared links) | Nothing. |

## 2. Proposed retention (recommendations requiring approval)

| # | Data | Proposed trigger → period | Proposed action | Why this proposal |
| --- | --- | --- | --- | --- |
| R1 | **Abandoned submissions**: uploaded objects with no accepted record | Upload → **72 hours** | Delete the object (orphan cleanup, section 4) | Nothing refers to them, and they may contain a child's photo. |
| R2 | **Pending** student submissions never reviewed | Submission → **90 days** | Notify the administrator; then treat as rejected (R3) | A form nobody acted on should not hold a child's data forever. |
| R3 | **Rejected** student submissions | Rejection → **30 days** | Delete the photo; anonymise personal fields (keep reference number, school, dates) | Keeps an audit trail of numbers without personal data. |
| R4 | **Completed orders**: student details and photo | Order *Delivered* for the school (or end of the academic year) → **12 months** | Delete photos; anonymise student rows | ID cards are reprinted within the year; after that the data is no longer needed for printing. |
| R5 | Orders and status history (business records) | **Keep** for the statutory accounting period (**to be confirmed by the accountant**) | Optionally clear the tracking-code hash 90 days after delivery | Business and tax records. |
| R6 | School data files | Review closed (approved or rejected) → **6 months** | Delete the file; blank the contact details; keep the reference number and review history | The data has been transferred into student records or refused. |
| R7 | School images: approved | While the school is a customer; after off-boarding → **90 days** | Administrator action | Needed for printing. |
| R8 | School images: pending or rejected public submissions, and their contact details | Rejected → **30 days**; pending → **90 days**, then as rejected | Delete object and record | Moderation leftovers. |
| R9 | Feedback: approved | Until the person asks for removal | Administrator action | Published testimonial. |
| R10 | Feedback: pending or rejected, and its photo | **90 days** | Delete the photo and the record | Not published; no further use. |
| R11 | Old feedback image links (`image_url`) | Next maintenance window | Clear the column (one-off, reviewed) | Never shown since SR-04. |
| R12 | Administrative review history (`uploaded_file_reviews`, `order_status_history`, `reviewed_at`) | Same as the record it belongs to | With the record | Accountability without separate personal data. |
| R13 | Purge / audit log (to be created) | **3 years** | Counts and reference numbers only, never personal data | Proves what was removed and when. |

**Erasure requests.** The business must decide:
- who may ask (parent, school);
- how a request is verified;
- the response time.

Technically, an erasure is R3 applied to one student on demand: delete the photo, then anonymise the row.

## 3. Before anything is automated

1. The owner approves (or changes) each period above, with legal and accounting input.
2. A non-destructive migration adds a purge log and, if needed, timestamps the triggers require (e.g. `rejected_at`,
   `delivered_at`).
3. Each purge is a separate, reviewed job:
   - dry run first, reporting counts only;
   - a cap per run;
   - a project-ref guard;
   - like the orphan cleanup in section 4.
4. Purges run first on staging with fictional data, then on production only after sign-off.

## 4. Implemented now: abandoned upload cleanup (R1)

`supabase/maintenance/orphan-uploads.mjs` (operator tool; see [maintenance-orphan-uploads.md](maintenance-orphan-uploads.md)):
- **Dry run by default.** It deletes only objects that pass every check:
  - the exact gateway path pattern;
  - older than 72 h (never less than 24 h);
  - referenced by **no** record of any status.

  References are re-checked immediately before each delete.
- **Safe to repeat:** a second run deletes nothing new.
- **Guarded:** `--execute` requires the matching project ref.
- It has **not** been run against any hosted project.
