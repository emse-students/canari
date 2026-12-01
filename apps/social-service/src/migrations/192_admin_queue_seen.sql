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
-- - "itemId": the pending item's id as text (a calendar event or a report; both are uuids). No foreign
--   key, since one column serves both queues; a row whose item left the queue is DELETED by the next
--   marking of that account and queue, and a reopened event's rows are deleted when it reopens
--   (`AssociationsService.announceEventReopened`), so an event that waits again is new again.
--
-- The account erasure deletes the rows of the erased account (`account-erasure.ts`).
--
-- ADDITIVE: one new table, no existing row read or changed, no backfill (every pending item is
-- "unseen" until its page is opened once).
--
-- ROLLBACK. An older image never reads it; dropping it only lights the dot for every pending item again.
--   DROP TABLE IF EXISTS admin_queue_seen;
--
-- LOCKS. CREATE TABLE of a new table with no foreign key takes no lock another table feels; the
-- migration gives up after 5 s all the same. IDEMPOTENT: IF NOT EXISTS.

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS admin_queue_seen (
  "userId" varchar(255) NOT NULL,
  queue varchar(16) NOT NULL CHECK (queue IN ('agenda', 'moderation')),
  "itemId" varchar(64) NOT NULL,
  "seenAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("userId", queue, "itemId")
);

-- The reopening of an event deletes its rows for every account: by item, not by reader.
CREATE INDEX IF NOT EXISTS "IDX_admin_queue_seen_item" ON admin_queue_seen (queue, "itemId");

COMMIT;
