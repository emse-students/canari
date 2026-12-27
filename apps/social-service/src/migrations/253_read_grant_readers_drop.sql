-- canari:hold-for-owner - a DROP TABLE: `read_grant_readers`, the retired per-reader switch "voit les
-- commentaires" created by migration 132 (the switch was retired by the owner on 2026-12-23, decision
-- docs/wiki/decisions/2026-12-23/posts-open-by-link.md).
--
-- Migration 251: the retired table goes.
--
-- WHAT IS DESTROYED. One row per named reader whose switch was ever set (who, whether they saw the
-- comments, the admin who set it, when). The CHANGES stay in the append-only `read_grant_journal` as
-- `cmt_show` / `cmt_hide` lines, which this file does not touch; 132's other effects
-- (`post_notifications."commentId"`, the widened journal checks) stay too.
--
-- COUNT BEFORE (read-only, on the estate about to run it):
--   SELECT count(*) FROM read_grant_readers;
--
-- WHY IT IS SAFE NOW. Nothing reads or writes the table: the live watch rule, the bell, the comment
-- search and the post gate ignore it (since 1.12.2), and the account erasure skips it once absent
-- (`ErasureStatement.ifTable`, #5274, an ancestor of `prod-released`, `v1.12.3`; first served by dev
-- in `v1.12.3-alpha.4`). The guard is removed by a LATER pull request. No dependent object exists in
-- the baseline: no foreign key, view or trigger names the table.
--
-- ROLLBACK FLOOR, FOR GOOD. No image older than `v1.12.3` (on dev, older than `v1.12.3-alpha.4`) may
-- serve after this has run: `v1.12.2` still runs `DELETE FROM read_grant_readers` and
-- `UPDATE read_grant_readers` inside the ONE account-erasure transaction, so a rollback to it would
-- abort every account erasure (GDPR Art. 17); servers before 1.12.2 also still read the table. The
-- approval line is merged by hand for that reason, once `v1.12.2` is no longer a rollback target.
--
-- Idempotent: `DROP TABLE IF EXISTS`. No CASCADE: a dependent object stops this file loudly.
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
