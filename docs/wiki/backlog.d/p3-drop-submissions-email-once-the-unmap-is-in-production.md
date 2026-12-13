## P3 - Drop `submissions.email` once the unmap is in production

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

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

**The places the later PR must change** (all of them name the column on purpose, so none is stale until the DROP lands):

- `apps/social-service/src/forms/anonymous-answer-batches.ts` `SUBMISSION_COLUMNS_A_RELEASE_LEAVES_UNSET` no longer names `email` (removed by the unmap PR, because its integration spec compares the list with the table the entity synchronises, which no longer has the column): nothing to change there when the DROP lands.
- `apps/social-service/src/forms/dto/submit-form.legacy-email.spec.ts` stays: old clients keep sending `email: ''`, and the field is still ignored, not refused.
- The wiki lines saying `email` is "unmapped and no longer written": `docs/wiki/account-erasure.md` (two places), `docs/wiki/compliance/data-subject-requests.md`, `docs/wiki/frontend/modules/forms.md`.
- The register's C8 wording, and the new migration classified with `bun infrastructure/local/migration-class.mjs --write` plus its approval line.

Delete this entry in the pull request that ships the migration, and move the register's C8 wording to "dropped by migration N".
