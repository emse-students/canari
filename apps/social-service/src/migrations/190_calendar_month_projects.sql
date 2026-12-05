-- Migration 190: a month of the agenda is a saved project, and publishing it freezes two files
-- (owner, 2026-12-01; docs/wiki/frontend/modules/calendar.md, "A month is a saved project, and
-- publishing it freezes two files").
--
-- TWO new tables, schema only:
--   calendar_month_projects     - one row per space and month: the sheet's settings (the export
--                                 page's controls, `calendar-sheet-settings.json`) and its photo, a
--                                 media REFERENCE (`photo`, below) or null.
--   calendar_month_publications - at most one row per project: references to the PDF and the PNG
--                                 the editor rendered from it, frozen, and the fingerprints of what
--                                 they were rendered from (the editor's "older than" notice). What
--                                 the agenda's signed-in readers of the space download.
--
-- THE BYTES LIVE IN THE MEDIA SERVICE, NOT HERE (review of #4342): each file and each photo is an
-- AES-256-GCM object the editor uploaded (`calendar-sheet-pending`, chunked past the host's 10 MiB
-- body limit), CLAIMED as `calendar-sheet` and bound to the space by social-service when a save or a
-- publish cites it, and released to the idle sweep once no row cites it. A reference is
-- `{ mediaId, key, iv, mimeType, size }`, written by `parseSheetMediaRef` field by field; the key is
-- what lets a reader the service admits decrypt it - the media route has no per-object ACL.
--
-- NO ACCOUNT ID IS STORED: no table names who saved or published (the service logs it). So the
-- account erasure owes nothing here. A space deleted takes its months with it (ON DELETE CASCADE),
-- a project its publication; the media objects they cited are released by the hourly
-- reconciliation (`CalendarMonthsService.reconcileOnce`), which finds them cited by no row.
--
-- NO BACKFILL (nothing was saved before this image: the export page's options were page state).
--
-- ROLLBACK. Nothing reads the tables but this feature; an older image ignores them. The claimed
-- media objects would then be kept and cited by nothing until a release is run by hand.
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
  photo jsonb CHECK (photo IS NULL OR jsonb_typeof(photo) = 'object'),
  "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "updatedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT calendar_month_projects_space_month UNIQUE ("spaceId", month)
);

CREATE TABLE IF NOT EXISTS calendar_month_publications (
  "projectId" uuid PRIMARY KEY REFERENCES calendar_month_projects (id) ON DELETE CASCADE,
  pdf jsonb NOT NULL CHECK (jsonb_typeof(pdf) = 'object'),
  png jsonb NOT NULL CHECK (jsonb_typeof(png) = 'object'),
  "settingsFingerprint" char(64) NOT NULL CHECK ("settingsFingerprint" ~ '^[0-9a-f]{64}$'),
  "eventsFingerprint" char(64) NOT NULL CHECK ("eventsFingerprint" ~ '^[0-9a-f]{64}$'),
  "publishedAt" timestamptz NOT NULL DEFAULT clock_timestamp()
);

COMMIT;
