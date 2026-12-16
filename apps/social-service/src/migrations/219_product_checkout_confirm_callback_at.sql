-- Migration 219: a verified Lydia confirm that Lydia's own state read did not yet agree with is kept
-- as durable evidence on the attempt (docs/wiki/frontend/modules/payments.md, "A confirm callback
-- Lydia's state lags behind").
--
-- One NULLable column on `product_checkouts`, no default:
--   `confirmCallbackAt`  when a callback VERIFIED with the Business key said "confirmed" while a
--                        server-to-server read of the attempt's own request still answered `open`.
--                        Evidence that schedules a re-read, NEVER a payment: money is recorded only
--                        on Lydia's own answer (`ProductsService.applyRequestState`).
--
-- ADDITIVE and plain (not held): one nullable column added without a rewrite; no row read or changed.
-- Idempotent for CD.
--
-- ROLLBACK. An older image never reads the column:
--   ALTER TABLE product_checkouts DROP COLUMN IF EXISTS "confirmCallbackAt";

SET lock_timeout = '5s';

ALTER TABLE product_checkouts
  ADD COLUMN IF NOT EXISTS "confirmCallbackAt" timestamptz NULL;
