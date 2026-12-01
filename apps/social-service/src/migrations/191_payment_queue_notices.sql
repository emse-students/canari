-- Migration 191: the memory of two payment-queue notices (owner decisions of 2026-12-01,
-- docs/wiki/decisions/owner-decisions-of-2026-12-01.md).
--
-- 1. `associations."paymentDelegationRequestedAt"`: timestamptz NULL - WHICH payment delegation
--    request a pending link is. `requestPaymentDelegation` writes it in the SAME transaction as the
--    receiver's `delegation_requested` bell rows, and each row names it (`meta.requestedAt`), so the
--    bell shows a row only for the request still pending, never the rows of an earlier one. A
--    pending link with NULL here is a request made before this migration (or by an older image
--    during the deploy's overlap): never told. The idempotent backfill claims it by writing this
--    column (one conditional statement), in the transaction that writes its rows - so it is told
--    once, whichever replica or re-run gets there.
-- 2. `forms."cashPendingToldAt"`: timestamptz NULL - when the form's managers were last told that
--    cash answers wait for their validation (`form_cash_pending`). The daily sweep claims a form by
--    writing it: at most once per form per Paris day, and only when a waiting answer arrived or
--    changed since the last notice. The bell shows only the row naming the current value.
--
-- NULL on every existing row (no backfill here): the first sweep after the deploy tells the forms
-- and the requests that qualify then.
--
-- ADDITIVE and plain (not held): two nullable columns without default, no constraint, no rewrite.
-- Idempotent for CD (IF NOT EXISTS). An older container never names them. Reversible:
-- `ALTER TABLE associations DROP COLUMN "paymentDelegationRequestedAt"` and
-- `ALTER TABLE forms DROP COLUMN "cashPendingToldAt"` lose only the memory (the requests pending
-- then are told again once, the forms with cash waiting are told again the next morning).
-- LOCKS: ACCESS EXCLUSIVE on `associations`, then on `forms`, for the catalogue change alone (no
-- scan), released at COMMIT; the migration gives up after 5 s rather than queue behind a long
-- transaction.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE associations ADD COLUMN IF NOT EXISTS "paymentDelegationRequestedAt" timestamptz NULL;
ALTER TABLE forms ADD COLUMN IF NOT EXISTS "cashPendingToldAt" timestamptz NULL;

COMMIT;
