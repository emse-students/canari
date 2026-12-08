-- canari:hold-for-owner - a DROP COLUMN: `submissions.email`, a column nothing writes any more.
--
-- Migration 202 (owner, 2026-12-08: empty then drop). Measured on production the same day: 0 of 1566
-- submissions holds a non-empty `email`, so there was nothing to empty and nothing is lost. The column
-- was the member's e-mail on an answer; the current client never sent it, a guest's address lives in
-- `guestEmail` (migration 138) and a member's identity in `respondentIdentity` (migration 174).
-- docs/wiki/compliance/register-of-processing.md, C8.
--
-- NOT IN THE RELEASE THAT UNMAPS IT. The deploy applies migrations before the rolling replacement, and
-- an image that still maps `email` names it in every `INSERT INTO submissions` and in the account
-- erasure's UPDATE. So this file ships only once `prod-released` contains the commit that removed the
-- entity property and that SQL (the same rule as migration 134, docs/wiki/durable-rules.md, Release
-- and CI), and dev too. After it has run, a rollback to an older image fails every submission INSERT.
--
-- Held for the approval line (`-- canari:hold-for-owner`, docs/wiki/cicd.md): a DROP, which the judge
-- holds anyway. The deploy takes a backup right before it.
--
-- Idempotent for CD: `DROP COLUMN IF EXISTS`. No CASCADE: no index, view or constraint names the column,
-- and one that did should stop this file loudly. LOCKS: ACCESS EXCLUSIVE on `submissions` for a
-- catalogue change alone (no scan, no rewrite), released at COMMIT.
--
-- ROLLBACK (the values were all empty): ALTER TABLE submissions ADD COLUMN IF NOT EXISTS email varchar;

SET lock_timeout = '5s';

ALTER TABLE submissions DROP COLUMN IF EXISTS email;
