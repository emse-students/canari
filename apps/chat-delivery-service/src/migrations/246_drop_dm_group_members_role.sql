-- canari:hold-for-owner - a DROP COLUMN and a DROP TYPE: `dm_group_members.role` and `dm_group_members_role_enum`.
--
-- Migration 246: the group "admin" role that never existed in practice goes (owner, 2026-11-15: in an
-- encrypted group ALL MEMBERS ARE EQUAL; removing a member is open to every member).
--
-- WHAT IS DESTROYED. A per-seat enum (`admin` | `member`, default `member`). `utils/group-membership.ts`
-- stopped writing it on 2026-12-13, and `assertCallerMayMutateMembership` never read it, so every row
-- holds the default and the column carries no fact. COUNT BEFORE (read-only; it is informational, the
-- drop loses nothing a default does not rebuild):
--   SELECT role, count(*) FROM dm_group_members GROUP BY role;
--
-- WHY IT IS SAFE NOW. The entity maps the column INERT (`select`, `insert` and `update` all false) in
-- `prod-released` (`v1.12.4`), so no statement of that image names `role`. Migrations apply BEFORE the
-- rolling replacement; an image older than the inert mapping INSERTs the column and would fail every
-- seat it writes. `migration-drop-column.test.mjs` reads the reference entity and accepts the inert
-- mapping only (an inert property is not a mapped column).
--
-- ROLLBACK FLOOR, FOR GOOD. No image older than `v1.12.4` (on dev, older than `v1.12.4-alpha.1`) may
-- serve after this has run. ROLLBACK NOTE, the shape comes back with (every seat then reads `member`,
-- which is what every row held):
--   CREATE TYPE dm_group_members_role_enum AS ENUM ('admin', 'member');
--   ALTER TABLE dm_group_members ADD COLUMN IF NOT EXISTS role dm_group_members_role_enum NOT NULL DEFAULT 'member';
-- and the deploy takes a backup right before a held migration.
--
-- LOCKS. ACCESS EXCLUSIVE on `dm_group_members` for a catalogue change alone (a dropped column is only
-- marked dropped - no scan, no rewrite), released at COMMIT; every membership check reads this table, so
-- the migration gives up after 5 s rather than queue them behind it. The re-run is safe.
--
-- IDEMPOTENT: `IF EXISTS` on both. No CASCADE: nothing but the column uses the type, and a dependent
-- that appeared should stop this file loudly.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE dm_group_members DROP COLUMN IF EXISTS role;

DROP TYPE IF EXISTS dm_group_members_role_enum;

COMMIT;
