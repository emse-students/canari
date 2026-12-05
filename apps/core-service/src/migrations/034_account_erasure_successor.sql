-- Migration 034: the account an erased Alumni duplicate's owed Le Cercle top-ups follow (D52).
--
-- When an Alumni merge completes, the duplicate's Canari account is erased, and social-service's
-- erasure anonymises `webhook_deliveries.userId`: a top-up the duplicate paid that had not yet
-- reached Le Cercle would be sent for '[deleted]', an id nobody claims. The merge now records the
-- target's subject on the duplicate's SOCIAL erasure job, and social-service re-points the owed
-- deliveries to it in the same transaction that anonymises the rest
-- (docs/wiki/profiles-and-access.md, D52).
--
-- NULL for every other job, and cleared when the successor's own account is erased
-- (`account_erasure_successor` in erasure-policy.ts). A pseudonymous id held only while the erasure
-- is pending: the journal's completed rows are purged after 30 days like the rest.
--
-- ADDITIVE ONLY: a nullable column. A release that predates it never reads it, so a rollback is safe.
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

ALTER TABLE account_erasure_jobs
  ADD COLUMN IF NOT EXISTS "successorId" VARCHAR(255);
