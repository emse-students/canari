-- Migration 265 : the id an owed (offline) event create is sent under (2026-12-30).
--
-- docs/wiki/services/social-service-posts.md is the sibling statement for comments (migration 199);
-- this one is docs/wiki/offline.md, "An event create is an owed write". The app keeps an event the
-- member filed with no connection and sends it later, again and again until an answer arrives. The
-- device mints the event's UUID and sends it as the row id, so a resend of a create that landed is
-- one row by the PRIMARY KEY, never a second event. What the key alone cannot say is the other half:
-- an event the organiser deleted (or a retention pass removed) meanwhile must not come back from a
-- late resend.
--
-- 1. `event_client_ids`: ONE ROW PER CLIENT-MINTED EVENT ID. The row is the claim, written in the
--    same transaction as the event: it names the owner association and the writer, so a replay needs
--    both and anything else is a 409. `deletedAt` is set when the event row goes: a create under such
--    an id is a 410 (decided by the lead, 2026-12-30: a tombstone per client-created event, over
--    "a replay after a delete may resurrect the event").
-- 2. A TRIGGER AFTER DELETE ON association_calendar_events stamps `deletedAt` on the claim, so EVERY
--    hard delete path (the organiser's delete, an owed delete, a retention pass, any path added
--    later) leaves the tombstone with nothing for a writer to remember. It only UPDATEs: an event
--    that was never claimed (a server-minted id) has no row and gets none.
-- 3. A CLAIM LIVES AS LONG AS ITS ASSOCIATION: a trigger AFTER DELETE ON associations deletes the
--    rows naming it, so the tombstones of a deleted association do not outlive it. Either order of
--    the two triggers, in a cascade, ends with no row (the event trigger never inserts).
--
-- No content, no text: an id, the association, who wrote it and when. `userId` is emptied by the
-- erasure of the account (the row stays while the association does, so an id stays unique and retired).
--
-- canari:hold-for-owner: two trigger bodies that UPDATE and DELETE (the hold library judges a file
-- non-additive for them). Held until the owner or the lead under the 2026-11-03 delegation merges
-- its approval line.
--
-- ADDITIVE IN WHAT IT CHANGES: one new table, its indexes, two functions and two triggers; no
-- existing row is read or rewritten. Idempotent for CD: IF NOT EXISTS, CREATE OR REPLACE,
-- DROP TRIGGER IF EXISTS before CREATE TRIGGER.
-- LOCKS: CREATE TRIGGER takes SHARE ROW EXCLUSIVE on `association_calendar_events` and `associations`
-- (reads go on, writes wait) until COMMIT; the transaction holds nothing else and does no backfill,
-- so the wait is the catalogue change alone. The migration gives up after 5 s (`lock_timeout`)
-- rather than queue behind a long transaction.

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS event_client_ids (
  id              uuid        PRIMARY KEY,
  "associationId" uuid        NOT NULL,
  "userId"        varchar,
  "createdAt"     timestamptz NOT NULL DEFAULT now(),
  "deletedAt"     timestamptz
);

-- The erasure of an account finds its rows by `userId`, an association's delete by `associationId`.
CREATE INDEX IF NOT EXISTS event_client_ids_user_idx ON event_client_ids ("userId");
CREATE INDEX IF NOT EXISTS event_client_ids_association_idx ON event_client_ids ("associationId");

CREATE OR REPLACE FUNCTION tombstone_event_client_id() RETURNS trigger AS $$
BEGIN
  UPDATE event_client_ids SET "deletedAt" = COALESCE("deletedAt", now()) WHERE id = OLD.id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS association_calendar_events_tombstone_client_id ON association_calendar_events;
CREATE TRIGGER association_calendar_events_tombstone_client_id
  AFTER DELETE ON association_calendar_events
  FOR EACH ROW EXECUTE FUNCTION tombstone_event_client_id();

CREATE OR REPLACE FUNCTION forget_event_client_ids() RETURNS trigger AS $$
BEGIN
  DELETE FROM event_client_ids WHERE "associationId" = OLD.id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS associations_forget_event_client_ids ON associations;
CREATE TRIGGER associations_forget_event_client_ids
  AFTER DELETE ON associations
  FOR EACH ROW EXECUTE FUNCTION forget_event_client_ids();

COMMIT;
