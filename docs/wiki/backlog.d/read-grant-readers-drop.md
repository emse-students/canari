## P3 - Drop the retired `read_grant_readers` table (held migration)

target: 1.12.4

The first half is built (the account erasure checks the catalogue, `ErasureStatement.ifTable`, and skips `read_grant_readers` once it is gone); what is left is the DROP.

**THE CONDITION (corrected 2026-12-24, deep reviews of the first draft).** The guarded erasure ships in `1.12.4`, NOT in `1.12.3` (the 1.12.3 stable is cut from an alpha that lacks it). The DROP ships only in a stable once EVERY stable still deployable as a rollback target carries the guarded erasure: no earlier than the stable AFTER `1.12.4`, and only once `1.12.2` and `1.12.3` are no longer rollback targets. Production rolls back to stables only, so alphas do not count. Why: those stables still run `DELETE FROM read_grant_readers` and `UPDATE read_grant_readers` inside the ONE erasure transaction, so a rollback to one of them after the drop would abort every account erasure (GDPR Art. 17). Servers before 1.12.2 also still read the table (live watch rule, bell, comment search, post gate), so no target older than 1.12.2 may remain either. The migration is HELD: it merges only with the approval line ready, because a held migration on `main` blocks every release at gate 6 until approved ([held](../cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)).

**What to expect after the drop.** The guard stays in the code until a PR LATER than the drop removes it, so on every account erasure after the drop the log carries one `[ERASURE] read_grant_readers: table read_grant_readers is absent, skipped` line per guarded statement (two). That is the expected, necessary trace of the guard, not a fault; it disappears with the later PR.

**Build plan** (written for the first draft, kept as the plan): add `apps/social-service/src/migrations/246_read_grant_readers_drop.sql` (number free at the time of writing), classify it with `bun infrastructure/local/migration-class.mjs --write`, add an integration test of the drop, a second run and the rollback block, then delete the `132_read_grant_readers.sql` loads of fixtures that only needed the table (132 also added `post_notifications."commentId"` and the widened journal check: keep those). The drop PR leaves the erasure guards, the classification and the coverage entries alone. A LATER PR, once the drop has shipped everywhere, deletes the `ifTable` guards of `read_grant_readers`, its classification and coverage entries in `account-erasure.ts`, the register of processing's line, and this file. The journal lines `cmt_show` / `cmt_hide` stay (append-only record). In the integration specs the table lookup is `to_regclass('read_grant_readers')`, unqualified: tables live in a scratch schema. The file:

```sql
-- canari:hold-for-owner - a DROP TABLE: `read_grant_readers`, the retired per-reader switch "voit les
-- commentaires" created by migration 132 (docs/wiki/backlog.d entry `read-grant-readers-drop`; the
-- switch was retired by the owner on 2026-12-23, decision
-- docs/wiki/decisions/2026-12-23/posts-open-by-link.md).
--
-- WHY IT IS SAFE. Nothing reads or writes the table any more: the live watch rule, the bell, the
-- comment search and the post gate of the current server ignore it, and the account erasure skips
-- it once absent (`ErasureStatement.ifTable`; that guard is removed by a LATER pull request). The rows are the only thing destroyed: one per named reader whose switch was ever
-- set (who, whether they saw the comments, the admin who set it, when). The CHANGES stay in the
-- append-only `read_grant_journal` as `cmt_show` / `cmt_hide` lines, which this file does not touch;
-- 132's other effects (`post_notifications."commentId"`, the widened journal checks) stay too.
--
-- IT MAY RUN ONLY ONCE EVERY STABLE STILL DEPLOYABLE AS A ROLLBACK TARGET CARRIES THE GUARDED ERASURE
-- (no earlier than the stable after 1.12.4; 1.12.2 and 1.12.3 must no longer be rollback targets): they
-- still DELETE/UPDATE the table in the erasure transaction, and servers before 1.12.2 still read it,
-- so dropping it under a rollback would break them. The approval line is merged by hand for that reason.
--
-- Idempotent: `DROP TABLE IF EXISTS`. No CASCADE: nothing else depends on the table (no foreign key,
-- no view), so a dependent object stops this file loudly.
-- LOCKS: ACCESS EXCLUSIVE on `read_grant_readers` alone (a table nobody queries), released at COMMIT;
-- the migration gives up after 5 s rather than queue behind a long transaction.
--
-- ROLLBACK (the block between the two markers, run by hand): it re-creates the EMPTY table as 132
-- made it. The rows are not restorable except from the backup taken just before the deploy.
--   -- DOWN BEGIN
--   -- BEGIN;
--   -- CREATE TABLE IF NOT EXISTS read_grant_readers (
--   --   user_id varchar(255) PRIMARY KEY,
--   --   sees_comments boolean NOT NULL DEFAULT false,
--   --   updated_by varchar(255) NOT NULL,
--   --   updated_at timestamptz NOT NULL DEFAULT now()
--   -- );
--   -- COMMIT;
--   -- DOWN END

SET lock_timeout = '5s';

BEGIN;

DROP TABLE IF EXISTS read_grant_readers;

COMMIT;
```
