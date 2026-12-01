-- Migration 192: which items of the admin queues a staff member has already SEEN (owner, 2026-12-01:
-- "pas besoin de laisser le petit rond rouge dans la barre du tableau de bord une fois que c'est vu,
-- rien n'est neuf" - for the agenda queue and the reported posts).
--
-- The dot on the dashboard place of the navigation bar means "something NEW", not "something
-- pending". The queue page lists the items; opening it records the ids it listed here, per account,
-- and the dot then counts only the pending items with NO row here (`AdminQueuesService.queueStatus`,
-- `unseen`). The count on the queue's own row in the dashboard stays the whole queue. A new item has
-- no row, so it lights the dot again; the rows are durable, so the answer is the same after a reload
-- and on every device of the account. docs/wiki/frontend/modules/admin.md, "A seen item".
--
-- ONE ROW PER (account, queue, item), the primary key: marking twice writes nothing new.
-- - "userId": the staff member who opened the page. No foreign key (`users` is core-service's).
-- - queue: 'agenda' or 'moderation' - the two queues whose items a person reads on a page.
-- - "itemId": the id of the calendar event or of the report. No foreign key, since one column serves
--   both queues; the TRIGGERS below delete a row in the SAME transaction as whatever ends the item's
--   wait: a status change (validated, rejected, reviewed, dismissed - and a REOPENING, which makes an
--   event news again) or the deletion of the item. So a row exists only while its item waits and the
--   account has seen it, whichever code path moved the item, and a path nobody remembered can only
--   leave the dot lit, never dark.
--
-- The account erasure deletes the rows of the erased account (`account-erasure.ts`).
--
-- ADDITIVE: one new table, one function, four triggers, no existing row read or changed, no backfill
-- (every pending item is "unseen" until its page is opened once).
--
-- ROLLBACK. An older image never reads the table; dropping it only lights the dot for every pending
-- item again.
--   DROP TRIGGER IF EXISTS "TRG_admin_queue_seen_report_status" ON content_reports;
--   DROP TRIGGER IF EXISTS "TRG_admin_queue_seen_report_delete" ON content_reports;
--   DROP TRIGGER IF EXISTS "TRG_admin_queue_seen_event_status" ON association_calendar_events;
--   DROP TRIGGER IF EXISTS "TRG_admin_queue_seen_event_delete" ON association_calendar_events;
--   DROP FUNCTION IF EXISTS admin_queue_seen_forget();
--   DROP TABLE IF EXISTS admin_queue_seen;
--
-- LOCKS. CREATE TABLE takes no lock another table feels. CREATE TRIGGER takes SHARE ROW EXCLUSIVE on
-- `content_reports` and `association_calendar_events` (writes wait, reads do not) for the instant it
-- takes; the migration gives up after 5 s rather than queue. IDEMPOTENT: IF NOT EXISTS, OR REPLACE,
-- DROP TRIGGER IF EXISTS before each CREATE.

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS admin_queue_seen (
  "userId" varchar(255) NOT NULL,
  queue varchar(16) NOT NULL CHECK (queue IN ('agenda', 'moderation')),
  "itemId" uuid NOT NULL,
  "seenAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("userId", queue, "itemId")
);

-- The triggers delete by item, not by reader.
CREATE INDEX IF NOT EXISTS "IDX_admin_queue_seen_item" ON admin_queue_seen (queue, "itemId");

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
