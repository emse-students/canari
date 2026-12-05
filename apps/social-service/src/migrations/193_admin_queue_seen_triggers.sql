-- Migration 193: the triggers that keep `admin_queue_seen` (migration 192) true - a marker never
-- outlives its item's wait (owner, 2026-12-01, docs/wiki/frontend/modules/admin.md, "A seen item").
--
-- A staff member's marker says "I have seen this pending item". It stops being true the moment the
-- item is handled (validated, rejected, reviewed, dismissed), REOPENED (a validated event back to
-- pending: news again) or deleted. These triggers delete the item's markers in the SAME transaction
-- as any of those, whichever code does it, so there is no code to forget: a path nobody remembered
-- can only leave the dot lit, never dark.
--
-- Kept apart from 192 so that a local stack, which replays schema-only migrations (the replay list
-- skips a function), still gets the table.
--
-- ADDITIVE: one function and four triggers, no existing row read or changed.
--
-- ROLLBACK.
--   DROP TRIGGER IF EXISTS "TRG_admin_queue_seen_report_status" ON content_reports;
--   DROP TRIGGER IF EXISTS "TRG_admin_queue_seen_report_delete" ON content_reports;
--   DROP TRIGGER IF EXISTS "TRG_admin_queue_seen_event_status" ON association_calendar_events;
--   DROP TRIGGER IF EXISTS "TRG_admin_queue_seen_event_delete" ON association_calendar_events;
--   DROP FUNCTION IF EXISTS admin_queue_seen_forget();
--
-- LOCKS. CREATE TRIGGER takes SHARE ROW EXCLUSIVE on `content_reports` and
-- `association_calendar_events` (writes wait, reads do not) for the instant it takes; the migration
-- gives up after 5 s rather than queue. IDEMPOTENT: OR REPLACE, DROP TRIGGER IF EXISTS before each
-- CREATE.

SET lock_timeout = '5s';

BEGIN;

-- An item whose wait ended or restarted is news to nobody who saw it before: forget every marker.
CREATE OR REPLACE FUNCTION admin_queue_seen_forget() RETURNS trigger AS $$
BEGIN
  DELETE FROM admin_queue_seen WHERE queue = TG_ARGV[0] AND "itemId" = OLD.id;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "TRG_admin_queue_seen_report_status" ON content_reports;
CREATE TRIGGER "TRG_admin_queue_seen_report_status"
  AFTER UPDATE OF status ON content_reports
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION admin_queue_seen_forget('moderation');

DROP TRIGGER IF EXISTS "TRG_admin_queue_seen_report_delete" ON content_reports;
CREATE TRIGGER "TRG_admin_queue_seen_report_delete"
  AFTER DELETE ON content_reports
  FOR EACH ROW EXECUTE FUNCTION admin_queue_seen_forget('moderation');

DROP TRIGGER IF EXISTS "TRG_admin_queue_seen_event_status" ON association_calendar_events;
CREATE TRIGGER "TRG_admin_queue_seen_event_status"
  AFTER UPDATE OF status ON association_calendar_events
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION admin_queue_seen_forget('agenda');

DROP TRIGGER IF EXISTS "TRG_admin_queue_seen_event_delete" ON association_calendar_events;
CREATE TRIGGER "TRG_admin_queue_seen_event_delete"
  AFTER DELETE ON association_calendar_events
  FOR EACH ROW EXECUTE FUNCTION admin_queue_seen_forget('agenda');

COMMIT;
