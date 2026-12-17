-- Migration 219: a verified Lydia confirm that Lydia's own state read did not yet agree with is kept
-- as durable evidence on the attempt (docs/wiki/frontend/modules/payments.md, "A confirm callback
-- Lydia's state lags behind").
--
-- Three NULLable columns on `product_checkouts`, no default:
--   `confirmCallbackAt`  when a callback VERIFIED with the Business key said "confirmed" while a
--                        server-to-server read of the attempt's own request still answered `open`.
--                        Evidence that schedules a re-read, NEVER a payment: money is recorded only
--                        on Lydia's own answer (`ProductsService.applyRequestState`).
--   `confirmCallbackReadAt`      when the sweep last re-read that evidence: the sweep reads the
--                        longest-unread first, so attempts Lydia keeps answering `open` cannot starve
--                        the others.
--   `confirmCallbackMismatchAt`  when a re-read first answered something that does NOT verify; the
--                        ERROR line is said once per attempt, from this column, not every tick.
--
-- ADDITIVE and plain (not held): one nullable column added without a rewrite; no row read or changed.
-- Idempotent for CD.
--
-- ROLLBACK. An older image never reads the column:
--   ALTER TABLE product_checkouts DROP COLUMN IF EXISTS "confirmCallbackAt",
--     DROP COLUMN IF EXISTS "confirmCallbackReadAt", DROP COLUMN IF EXISTS "confirmCallbackMismatchAt";

SET lock_timeout = '5s';

ALTER TABLE product_checkouts
  ADD COLUMN IF NOT EXISTS "confirmCallbackAt" timestamptz NULL,
  ADD COLUMN IF NOT EXISTS "confirmCallbackReadAt" timestamptz NULL,
  ADD COLUMN IF NOT EXISTS "confirmCallbackMismatchAt" timestamptz NULL;
