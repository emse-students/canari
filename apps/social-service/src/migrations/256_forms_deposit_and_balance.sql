-- Migration 256: PAYMENT IN TWO TIMES, A DEPOSIT THEN THE BALANCE (G-DEPOSIT; owner, 2026-12-25;
-- docs/wiki/frontend/modules/forms-seats-earlybird-instalments.md). (254 is taken by another change: a gap is harmless.)
--
-- `forms."depositCents"`: the deposit PER SEAT an answer owes at the send; `forms."balanceDueAt"`: the date before which the
--   balance is asked. Both or neither, the deposit at least the provider's minimum (CHECK).
-- `submissions."depositCents"`: the deposit THIS answer owes, FROZEN when it was sent (NULL = paid in one time, as every answer
--   was); the balance is `totalPaid - depositCents`.
-- `submissions."depositPaidAt"` / `"balanceRequestedAt"` / `"balancePaidAt"`: where the two payments stand, stamped by the
--   payment's own settlement (`markPaid`) and by the balance request's issue.
-- `submissions."balanceReminderNotifiedAt"`: the claim of the ONE notice before the balance date (like the cash reminder).
-- `submissions."balanceRecordedAt"`: the claim of the balance's purchase record (`purchaseRecordedAt` is the deposit's).
-- `submissions."depositOrderRef"` / `"depositVendorToken"` / `"depositRequestId"`: the Lydia order_ref, Business and numeric
--   request id of the DEPOSIT's request, copied when it settled (the id tells a repeated deposit callback from a foreign one): the balance request replaces the row's own, and a refund of each part needs its own.
-- `purchase_records."lydiaOrderRef"`: the order_ref a payment was made under, written for the parts of a plan, so each part is
--   refunded through ITS request (NULL = the answer's own, as before).
--
-- ADDITIVE: nullable columns with no default (no table rewrite), CHECKs that hold on every existing row; no row read or changed.
-- Idempotent for CD.
--
-- ROLLBACK. An older image never reads them (an answer in two times would then read as a deposit-only `paid_deposit` it does
-- not know: roll back only with no such answer):
--   ALTER TABLE forms DROP CONSTRAINT IF EXISTS forms_deposit_chk;
--   ALTER TABLE purchase_records DROP COLUMN IF EXISTS "lydiaOrderRef";
--   ALTER TABLE submissions DROP COLUMN IF EXISTS "depositRequestId", DROP COLUMN IF EXISTS "depositVendorToken", DROP COLUMN IF EXISTS "depositOrderRef", DROP COLUMN IF EXISTS "balanceRecordedAt",
--     DROP COLUMN IF EXISTS "balanceReminderNotifiedAt", DROP COLUMN IF EXISTS "balancePaidAt", DROP COLUMN IF EXISTS "balanceRequestedAt",
--     DROP COLUMN IF EXISTS "depositPaidAt", DROP COLUMN IF EXISTS "depositCents";
--   ALTER TABLE forms DROP COLUMN IF EXISTS "balanceDueAt", DROP COLUMN IF EXISTS "depositCents";

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE forms ADD COLUMN IF NOT EXISTS "depositCents" integer;
ALTER TABLE forms ADD COLUMN IF NOT EXISTS "balanceDueAt" timestamptz;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "depositCents" integer;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "depositPaidAt" timestamptz;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "balanceRequestedAt" timestamptz;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "balancePaidAt" timestamptz;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "balanceReminderNotifiedAt" timestamptz;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "balanceRecordedAt" timestamptz;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "depositOrderRef" varchar(64);
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "depositVendorToken" varchar(256);
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "depositRequestId" varchar(32);
ALTER TABLE purchase_records ADD COLUMN IF NOT EXISTS "lydiaOrderRef" varchar(64);

ALTER TABLE forms DROP CONSTRAINT IF EXISTS forms_deposit_chk;
ALTER TABLE forms ADD CONSTRAINT forms_deposit_chk CHECK (
  ("depositCents" IS NULL) = ("balanceDueAt" IS NULL)
  AND ("depositCents" IS NULL OR "depositCents" >= 50)
);

COMMIT;
