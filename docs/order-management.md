# Admin order management

Routes: `/admin/orders` (list) and `/admin/orders/:orderId` (detail and status update). Public tracking: `/job-status`.

> **Status (2026-10-30).** Implemented against Supabase (`src/services/supabase/orders.ts`, migrations 5, 10 and 18) and
> in the demo repository (`src/services/mock/orders.ts`). The public tracking function was verified read-only against the
> hosted project (`supabase/verification/verify-public-api.mjs`: wrong / malformed / missing codes return nothing). The
> admin flows were tested locally (unit tests, PGlite emulator, demo-mode browser tests), not on the hosted project.

## Data and access

- `public.orders` (+ `order_status_history`, written by a trigger). Admin-only RLS. There is no client DELETE or UPDATE
  grant: changes go through `admin_create_order`, `admin_set_order_status` and `admin_rotate_tracking_code`, which each
  re-check `private.is_admin()`.
- Order numbers come from a sequence: `JOB-YYYY-NNNN` (the year is the IST year of creation). Since migration
  `20261016090001` a number wider than four digits is kept whole (it used to be truncated, which made orders #10000+
  collide).
- Expected delivery cannot be earlier than the order date for new orders (migration `20261018090001`).

## Tracking codes

- Every order has a random 25-character tracking code (about 125 bits). Only `sha256(order id : code)` is stored; the
  code is shown to the administrator **once**, when the order is created or when a new code is issued.
- "Issue new code" (`admin_rotate_tracking_code`) replaces the hash, so the old code stops working immediately.
- `track_order(order_no, code)` returns only order number, customer/school name, service, quantity, status, order date
  and expected delivery. Wrong, malformed, missing or oversized input all return the same empty answer.
- Codes never appear in URLs, browser storage, the query cache or logs. `?ref=` only pre-fills the order number.
- There is no server-side rate limit on `track_order` (see the audit, F-02). Brute force is impractical because of the
  code's entropy, but the endpoint can still be flooded.

## Status workflow

The eight statuses (`Order Received` … `Delivered`) map to seven public timeline stages. The administrator picks a status
and confirms it; nothing advances automatically. **Any status may follow any other** (to correct mistakes); the database
only refuses "no change". The row is locked while it changes (migration `20261018090001`), so two tabs cannot lose an
update silently.

## Not implemented (owner decisions needed)

- Cancelled orders, refunds and reprints.
- Editing an order after creation (quantity, service, dates, notes).
- A restricted transition graph, and expiry of tracking codes after delivery.
- Orders belong to schools, not to individual students.
