-- Migration 241: who wrote a stored GroupInfo (admission fix-forward, slice 5, prerequisite A).
--
-- The commit gate may only REFUSE on a base an accepted commit wrote in its own transaction
-- (COMM-22): a refresh route (a holder's repair, a key group's publisher) can store one too, and the
-- gate cannot vouch for it. `writtenBy` records which: 'commit' or 'refresh'.
--
-- EVERY EXISTING ROW READS 'refresh' (the default), because nothing records which of them a commit
-- wrote. That is the safe direction: such a base reads `unread` at the gate, which never refuses,
-- and the next accepted commit of the group rewrites the row as 'commit'.
--
-- ADDITIVE ONLY: a column with a default. A release that predates it never reads it, so a rollback
-- is safe. Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

-- `mls_group_info` is locked by every external commit and read by every join: give up rather than
-- queue behind a long transaction (an ALTER takes ACCESS EXCLUSIVE), and fail the deploy loudly.
-- Safe to re-run: the migration is idempotent.
SET lock_timeout = '5s';

ALTER TABLE mls_group_info
  ADD COLUMN IF NOT EXISTS "writtenBy" VARCHAR(8) NOT NULL DEFAULT 'refresh';
