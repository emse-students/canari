-- canari:hold-for-owner - DROPs: the column `dm_group_members.role` and the type `dm_group_members_role_enum`.
--
-- Migration 250: every member of an encrypted group is equal (owner, 2026-11-15), nothing reads the
-- column and every row holds `member`. The entity stopped mapping it in `1.12.5`; `v1.12.4` mapped it
-- with a `default` and TypeORM returns every defaulted column from an insert (`INSERT ... RETURNING
-- "id","awaitingAdmission","role"`), which is why the drop waited for `prod-released` to be a release
-- without the mapping. `prod-released` is `v1.12.5`, so no statement of the serving image names it.
--
-- WHAT IS DESTROYED. The value `member` on every row (and `admin` on any row that predates the
-- equality decision). READ FIRST if it matters:
--   SELECT role, count(*) FROM dm_group_members GROUP BY role;
--
-- COUNT BEFORE, read-only on 2027-01-01 (lead): production `role` = `member`: 1288 and no other value, so
-- no admin marker is lost; dev: 203 rows. The enum was never read for rights (v1.12.4 mapped the column
-- `select: false`; owner, 2026-11-15: all members of an encrypted group are equal), so what is lost is only
-- the historical marker.
--
-- ROLLBACK FLOOR, FOR GOOD. No image older than `1.12.5` may serve after this has run: `v1.12.4` would
-- fail every group-member insert. ROLLBACK NOTE, the shapes come back with
--   CREATE TYPE dm_group_members_role_enum AS ENUM ('admin', 'member');
--   ALTER TABLE dm_group_members ADD COLUMN IF NOT EXISTS role dm_group_members_role_enum NOT NULL DEFAULT 'member';
-- (every row reads `member` again; the deploy takes a backup right before a held migration).
--
-- LOCKS. ALTER TABLE takes ACCESS EXCLUSIVE on `dm_group_members` for a catalogue change alone (a dropped
-- column is only marked dropped - no scan, no rewrite), released at COMMIT; the migration gives up after
-- 5 s rather than queue every membership read behind it. IDEMPOTENT: `IF EXISTS` on every statement. No
-- CASCADE: a view, constraint or dependent that appeared should stop this file loudly.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE dm_group_members DROP COLUMN IF EXISTS role;

DROP TYPE IF EXISTS dm_group_members_role_enum;

COMMIT;
