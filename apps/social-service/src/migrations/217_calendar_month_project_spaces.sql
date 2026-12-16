-- Migration 217: a month of the agenda belongs to SEVERAL spaces, not one (owner, 2026-12-16:
-- "Une seule publication", docs/wiki/decisions/2026-12-16/one-month-sheet-for-several-spaces.md;
-- docs/wiki/frontend/modules/calendar.md, "A month is a saved project, and publishing it freezes
-- two files").
--
-- Migration 190 tied a project to one space (`calendar_month_projects."spaceId"`, unique with the
-- month), so a BDE that wanted the same sheet for three campuses or formations saved and published
-- it three times. A project now links to N spaces through ONE new table:
--
--   calendar_month_project_spaces ("projectId", "spaceId", month)
--     PRIMARY KEY ("projectId", "spaceId")
--     UNIQUE ("spaceId", month)          - A SPACE BELONGS TO AT MOST ONE PROJECT PER MONTH, enforced
--                                          by the schema, not by the service's good behaviour
--     FOREIGN KEY ("projectId", month)   - the month stored here IS the project's month (it cannot
--                                          drift), which is what lets the line above be a plain
--                                          UNIQUE; backed by a unique index on projects (id, month)
--     "spaceId" REFERENCES spaces ON DELETE CASCADE   - a deleted space leaves its projects; one
--                                          left with no space is deleted by the hourly reconcile
--                                          (`CalendarMonthsService.reconcileOnce`), which then
--                                          releases the media it cited
--
-- EXISTING ROWS ARE MIGRATED 1:1: every project gets the one link its `"spaceId"` was. Nothing is
-- deleted and nothing is rewritten.
--
-- EXPAND ONLY, AND WHY THE OLD COLUMN STAYS (not held: no DROP COLUMN, no data change that cannot be
-- undone). `"spaceId"` becomes NULLABLE, its unique constraint and its CASCADE foreign key are
-- dropped (a cascade on the old column would delete a project shared with other spaces the day ONE
-- of them is deleted), and nothing reads or writes it any more: a project saved by this image
-- leaves it NULL. The column is dropped by the backlog entry
-- `calendar-month-spaceid-column-drop.md`, a release later, once nothing could roll back past this.
-- A project an OLDER image saves during the rollout has no link row and is invisible to this one
-- until re-saved: the window is one deploy, and the editor's own save re-creates it.
--
-- ROLLBACK (the block between the two markers, run by hand; `calendar-month-project-spaces.
-- integration.spec.ts` runs it on a real database). A project with several spaces is COPIED, one
-- project per space, publication included - the shape 190 can hold; the copies cite the same media
-- objects, which a release only frees once no row cites them.
--   -- DOWN BEGIN
--   -- BEGIN;
--   -- WITH extra AS (
--   --   SELECT l."projectId", l."spaceId", gen_random_uuid() AS "newId"
--   --   FROM (SELECT "projectId", "spaceId",
--   --                row_number() OVER (PARTITION BY "projectId" ORDER BY "spaceId") AS rn
--   --         FROM calendar_month_project_spaces) l
--   --   WHERE l.rn > 1
--   -- ), copies AS (
--   --   INSERT INTO calendar_month_projects (id, "spaceId", month, settings, photo, "createdAt", "updatedAt")
--   --   SELECT e."newId", e."spaceId", p.month, p.settings, p.photo, p."createdAt", p."updatedAt"
--   --   FROM extra e JOIN calendar_month_projects p ON p.id = e."projectId"
--   --   RETURNING id
--   -- )
--   -- INSERT INTO calendar_month_publications
--   --   ("projectId", pdf, png, "settingsFingerprint", "eventsFingerprint", "publishedAt")
--   -- SELECT e."newId", pub.pdf, pub.png, pub."settingsFingerprint", pub."eventsFingerprint", pub."publishedAt"
--   -- FROM extra e JOIN calendar_month_publications pub ON pub."projectId" = e."projectId";
--   -- UPDATE calendar_month_projects p SET "spaceId" = (
--   --   SELECT l."spaceId" FROM calendar_month_project_spaces l
--   --   WHERE l."projectId" = p.id ORDER BY l."spaceId" LIMIT 1)
--   -- WHERE EXISTS (SELECT 1 FROM calendar_month_project_spaces l WHERE l."projectId" = p.id);
--   -- DELETE FROM calendar_month_projects WHERE "spaceId" IS NULL;
--   -- ALTER TABLE calendar_month_projects ALTER COLUMN "spaceId" SET NOT NULL;
--   -- ALTER TABLE calendar_month_projects ADD CONSTRAINT calendar_month_projects_space_month UNIQUE ("spaceId", month);
--   -- ALTER TABLE calendar_month_projects ADD CONSTRAINT "calendar_month_projects_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES spaces (id) ON DELETE CASCADE;
--   -- DROP TABLE calendar_month_project_spaces;
--   -- DROP INDEX IF EXISTS calendar_month_projects_id_month;
--   -- COMMIT;
--   -- DOWN END
--
-- LOCKS. CREATE TABLE takes a SHARE ROW EXCLUSIVE lock on `spaces` and on the projects table for the
-- foreign keys, for the length of the statement; the ALTERs take ACCESS EXCLUSIVE on the projects
-- table for a catalogue change only (a handful of rows); the migration gives up after 5 s rather
-- than queue behind a long transaction. IDEMPOTENT: IF NOT EXISTS, and the backfill only adds a link
-- to a project that has none.

SET lock_timeout = '5s';

BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS calendar_month_projects_id_month
  ON calendar_month_projects (id, month);

CREATE TABLE IF NOT EXISTS calendar_month_project_spaces (
  "projectId" uuid NOT NULL,
  "spaceId" uuid NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  month char(7) NOT NULL,
  PRIMARY KEY ("projectId", "spaceId"),
  CONSTRAINT calendar_month_project_spaces_space_month UNIQUE ("spaceId", month),
  CONSTRAINT calendar_month_project_spaces_project_fkey
    FOREIGN KEY ("projectId", month) REFERENCES calendar_month_projects (id, month) ON DELETE CASCADE
);

INSERT INTO calendar_month_project_spaces ("projectId", "spaceId", month)
SELECT p.id, p."spaceId", p.month
FROM calendar_month_projects p
WHERE p."spaceId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM calendar_month_project_spaces l WHERE l."projectId" = p.id)
ON CONFLICT DO NOTHING;

ALTER TABLE calendar_month_projects ALTER COLUMN "spaceId" DROP NOT NULL;
ALTER TABLE calendar_month_projects DROP CONSTRAINT IF EXISTS calendar_month_projects_space_month;
ALTER TABLE calendar_month_projects DROP CONSTRAINT IF EXISTS "calendar_month_projects_spaceId_fkey";

COMMIT;
