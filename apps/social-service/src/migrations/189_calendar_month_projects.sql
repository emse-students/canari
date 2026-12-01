-- Migration 189: a month of the agenda is a saved project, and publishing it freezes two files
-- (owner, 2026-12-01; docs/wiki/frontend/modules/calendar.md, "A month is a saved project, and
-- publishing it freezes two files").
--
-- THREE new tables, schema only:
--   calendar_month_projects     - one row per space and month: the sheet's settings (the export
--                                 page's controls, `calendar-sheet-settings.json`) and its photo, a
--                                 PUBLIC media asset named by id (never a data URL).
--   calendar_month_publications - at most one row per project: the PDF and the PNG the editor
--                                 rendered from it, frozen, and the fingerprints of what they were
--                                 rendered from (the editor's "older than the live events" notice).
--                                 What the agenda's signed-in readers of the space download.
--   calendar_month_publish_parts - the two files of a publish IN FLIGHT, one request each (the
--                                 host drops a body over 10 MiB, so a PNG and a PDF never travel
--                                 together), tagged with the attempt that sent them; the publish
--                                 moves both into the publication in one transaction and deletes
--                                 them. At most one per project and kind, replaced by the next
--                                 attempt: an abandoned publish leaves two rows, never more.
--
-- NO ACCOUNT ID IS STORED: no table names who saved or published (the service logs it). So the
-- account erasure owes nothing here. A space deleted takes its months with it (ON DELETE CASCADE),
-- a project its publication and its parts.
--
-- NO BACKFILL (nothing was saved before this image: the export page's options were page state).
--
-- ROLLBACK. Nothing reads the tables but this feature; an older image ignores them.
--   DROP TABLE IF EXISTS calendar_month_publish_parts;
--   DROP TABLE IF EXISTS calendar_month_publications;
--   DROP TABLE IF EXISTS calendar_month_projects;
--
-- LOCKS. CREATE TABLE takes a SHARE ROW EXCLUSIVE lock on `spaces` for the foreign key, for the
-- length of the statement (a new empty table); the migration gives up after 5 s rather than queue
-- behind a long transaction. IDEMPOTENT: IF NOT EXISTS.

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS calendar_month_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "spaceId" uuid NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  month char(7) NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  settings jsonb NOT NULL,
  "photoMediaId" varchar(64),
  "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "updatedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT calendar_month_projects_space_month UNIQUE ("spaceId", month)
);

CREATE TABLE IF NOT EXISTS calendar_month_publications (
  "projectId" uuid PRIMARY KEY REFERENCES calendar_month_projects (id) ON DELETE CASCADE,
  pdf bytea NOT NULL,
  png bytea NOT NULL,
  "settingsFingerprint" char(64) NOT NULL CHECK ("settingsFingerprint" ~ '^[0-9a-f]{64}$'),
  "eventsFingerprint" char(64) NOT NULL CHECK ("eventsFingerprint" ~ '^[0-9a-f]{64}$'),
  "publishedAt" timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS calendar_month_publish_parts (
  "projectId" uuid NOT NULL REFERENCES calendar_month_projects (id) ON DELETE CASCADE,
  kind varchar(3) NOT NULL CHECK (kind IN ('pdf', 'png')),
  attempt uuid NOT NULL,
  bytes bytea NOT NULL,
  PRIMARY KEY ("projectId", kind)
);

COMMIT;
