-- canari:hold-for-owner - a DROP TABLE: `read_grant_readers`, the retired per-reader switch "voit les
-- commentaires" created by migration 132 (docs/wiki/backlog.d entry `read-grant-readers-drop`; the
-- switch was retired by the owner on 2026-12-23, decision
-- docs/wiki/decisions/2026-12-23/posts-open-by-link.md).
--
-- WHY IT IS SAFE. Nothing reads or writes the table any more: the live watch rule, the bell, the
-- comment search and the post gate of the current server ignore it, and the account erasure no
-- longer names it. The rows are the only thing destroyed: one per named reader whose switch was ever
-- set (who, whether they saw the comments, the admin who set it, when). The CHANGES stay in the
-- append-only `read_grant_journal` as `cmt_show` / `cmt_hide` lines, which this file does not touch;
-- 132's other effects (`post_notifications."commentId"`, the widened journal checks) stay too.
--
-- IT MAY RUN ONLY ONCE NO ROLLBACK TARGET OLDER THAN 1.12.2 REMAINS: servers before 1.12.2 still read
-- the table (live watch rule, bell, comment search, post gate), so dropping it under a rollback would
-- break them. The approval line is merged by hand for that reason.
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
