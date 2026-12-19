-- canari:hold-for-owner - a DROP COLUMN: `calendar_month_projects."spaceId"`, the legacy single-space
-- link that migration 218 left nullable and unused (docs/wiki/backlog.d entry
-- `calendar-month-spaceid-column-drop`, owner, 2026-12-16; decision
-- docs/wiki/decisions/2026-12-16/one-month-sheet-for-several-spaces.md).
--
-- WHY IT IS SAFE. Since 218 the month-to-space link lives in `calendar_month_project_spaces`; every
-- project row of 190 was copied there 1:1, and a project saved by the current code inserts no
-- `"spaceId"` at all (`CalendarMonthsService`: `INSERT INTO calendar_month_projects (month,
-- settings, photo)`). No SQL, entity, other service or client names the column. 218 has shipped in
-- stable 1.11.1 and 1.11.2, so the rollback window the 218 header asked for has passed: the image
-- that still read the column is two stables old.
--
-- Idempotent: `DROP COLUMN IF EXISTS`. No CASCADE: the unique constraint and the foreign key on the
-- column were dropped by 218 and nothing else names it, so a dependent object stops this file loudly.
-- LOCKS: ACCESS EXCLUSIVE on `calendar_month_projects` for a catalogue change alone (no scan, no
-- rewrite), released at COMMIT; the migration gives up after 5 s rather than queue behind a long
-- transaction.
--
-- ROLLBACK (the block between the two markers, run by hand; `calendar-month-project-spaces.
-- integration.spec.ts` runs it on a real database). It restores the nullable column and refills it
-- with the LOWEST linked space of each project, which is what the 218 rollback block reads.
--   -- DOWN BEGIN
--   -- BEGIN;
--   -- ALTER TABLE calendar_month_projects ADD COLUMN IF NOT EXISTS "spaceId" uuid;
--   -- UPDATE calendar_month_projects p SET "spaceId" = (
--   --   SELECT l."spaceId" FROM calendar_month_project_spaces l
--   --   WHERE l."projectId" = p.id ORDER BY l."spaceId" LIMIT 1)
--   -- WHERE p."spaceId" IS NULL;
--   -- COMMIT;
--   -- DOWN END

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE calendar_month_projects DROP COLUMN IF EXISTS "spaceId";

COMMIT;
