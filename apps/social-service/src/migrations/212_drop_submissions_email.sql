-- canari:hold-for-owner - a DROP COLUMN: `submissions.email`, a column nothing writes any more.
--
-- Measured on production: 0 of 1566 submissions holds a non-empty `email`. The current client never
-- sent it; a guest's address lives in `guestEmail` (migration 138), a member's identity in
-- `respondentIdentity` (migration 174). docs/wiki/compliance/register-of-processing.md, C8.
--
-- Ships only once `prod-released` contains the commit that removed the entity property and the SQL
-- naming the column (same rule as migration 134): #4611, in `prod-released` since 1.10.1.
--
-- Idempotent: `DROP COLUMN IF EXISTS`. No CASCADE: nothing names the column, and one that did should
-- stop this file loudly. LOCKS: ACCESS EXCLUSIVE on `submissions` for a catalogue change alone (no
-- scan, no rewrite), released at COMMIT.
--
-- ROLLBACK (the values were all empty): ALTER TABLE submissions ADD COLUMN IF NOT EXISTS email varchar;

SET lock_timeout = '5s';

ALTER TABLE submissions DROP COLUMN IF EXISTS email;
