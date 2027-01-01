-- canari:hold-for-owner - a DROP INDEX: the redundant two-column index of `queued_message`.
--
-- Migration 247: `IDX_e6b70a54dd380c36f627fac768` on `queued_message ("recipientId", "deviceId")`, the
-- entity's old unnamed `@Index`, goes. It is a strict PREFIX of `IDX_queued_message_pull_keyset`
-- ("recipientId", "deviceId", "createdAt", id) built by migration 225, and every reader of the table
-- filters on that pair first, so the longer index serves them all; the shorter one only costs a write
-- on every send and a page of cache.
--
-- WHAT IS DESTROYED. An index: no data. WHY IT IS SAFE NOW: 225 is in every release since 1.12.2 and in
-- `prod-released`, so the covering index exists on production and dev (re-check before the approval:
--   SELECT indexrelid::regclass, indisvalid FROM pg_index WHERE indrelid = 'queued_message'::regclass;
-- the keyset index must be listed and valid). An older image reads the table through the same
-- queries, so no rollback floor appears.
--
-- ROLLBACK NOTE. The index comes back with
--   CREATE INDEX IF NOT EXISTS "IDX_e6b70a54dd380c36f627fac768" ON queued_message ("recipientId", "deviceId");
-- (on a table this hot, run by hand, outside a transaction, as CREATE INDEX CONCURRENTLY).
--
-- LOCKS. DROP INDEX takes ACCESS EXCLUSIVE on `queued_message` for an instant, which every send and pull
-- queues behind if a long transaction holds the table, so the migration gives up after 5 s. A guard
-- refuses to drop the index when the covering one is missing or invalid. IDEMPOTENT.

SET lock_timeout = '5s';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_index
        WHERE indexrelid = to_regclass('"IDX_queued_message_pull_keyset"') AND indisvalid
    ) THEN
        RAISE EXCEPTION 'IDX_queued_message_pull_keyset is missing or invalid: not dropping its prefix index';
    END IF;
END
$$;

DROP INDEX IF EXISTS "IDX_e6b70a54dd380c36f627fac768";
