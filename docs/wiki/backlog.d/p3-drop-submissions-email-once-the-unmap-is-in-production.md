## P3 - Drop `submissions.email` once the unmap is in production

target: 1.10.0

Owner decision 2026-12-08: empty then drop. Measured on production the same day: 0 of 1566 submissions holds a non-empty `email`, so nothing is lost. The code no longer maps, writes or reads the column (PR #4611); [register C8](../compliance/register-of-processing.md) says "unmapped now, dropped later".

**The DROP-after-unmap rule** (as migration 134, [durable-rules](../durable-rules.md), Release and CI): migrations apply BEFORE the rolling replacement, and an image that still maps `email` names it in every `INSERT INTO submissions` and in the account erasure's UPDATE. So the migration ships in its OWN pull request, only once `prod-released` contains the commit that unmapped it (and dev too). After it has run, a rollback to an older image fails every submission INSERT. It is HELD (a DROP, with the marker): its approval line in `infrastructure/migration-approvals.txt` is merged by the lead or the owner, and `bun infrastructure/local/migration-class.mjs --write` classifies it. Number it with the next free one (it was drafted as 202).

```sql
-- canari:hold-for-owner - a DROP COLUMN: `submissions.email`, a column nothing writes any more.
--
-- Measured on production: 0 of 1566 submissions holds a non-empty `email`. The current client never
-- sent it; a guest's address lives in `guestEmail` (migration 138), a member's identity in
-- `respondentIdentity` (migration 174). docs/wiki/compliance/register-of-processing.md, C8.
--
-- Ships only once `prod-released` contains the commit that removed the entity property and the SQL
-- naming the column (same rule as migration 134).
--
-- Idempotent: `DROP COLUMN IF EXISTS`. No CASCADE: nothing names the column, and one that did should
-- stop this file loudly. LOCKS: ACCESS EXCLUSIVE on `submissions` for a catalogue change alone (no
-- scan, no rewrite), released at COMMIT.
--
-- ROLLBACK (the values were all empty): ALTER TABLE submissions ADD COLUMN IF NOT EXISTS email varchar;

SET lock_timeout = '5s';

ALTER TABLE submissions DROP COLUMN IF EXISTS email;
```

Delete this entry in the pull request that ships the migration, and move the register's C8 wording to "dropped by migration N".
