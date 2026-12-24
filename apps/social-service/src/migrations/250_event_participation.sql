-- Migration 250: PARTICIPATION IN AN AGENDA EVENT (docs/wiki/event-participation.md; owner decisions of 2026-12-24,
-- docs/wiki/decisions/2026-12-24/event-participation-and-reminders.md; charter principle 3, a reminder is opt-in).
--
-- `association_calendar_events."participationMode"`: the ORGANISER's choice, one setting "Inscription":
--   'none'   - no button (the default, and what every existing event keeps);
--   'simple' - the "Je participe" button, with an optional seat limit (`participantLimit`);
--   'form'   - the button opens the linked form; the FORM decides who is registered (its seat predicate, never a
--              second count here).
-- `association_calendar_events."participantLimit"`: the seat limit of 'simple' mode, per session for a series. NULL =
--   no limit. A CHECK keeps it out of the other two modes (the form's own limit is the event's there).
--
-- `event_participants`: one row per (event, session, person). `occurrenceKey` is '' for a single event and `t<ms>`, the
--   ORIGINAL instant, for a session of a series. In 'simple' mode the row IS the participation; in 'form' mode it holds
--   only the person's reminder choice (membership is the form's). The reminder lives in the row, as the bookings' does
--   (migration 115): `reminderMinutes` (NULL = none; 60, 1440 or 1500), `reminderSetAt` (when the delay was chosen: an
--   event joined inside its delay gets none), `reminderSentAt` (the claim, written before the send). The row goes
--   with the event (ON DELETE CASCADE) and, by the erasure, with the account.
--
-- THE SEAT LIMIT IS THE DATABASE'S: a BEFORE INSERT trigger takes the event's row lock, counts the session's rows and
--   refuses with SQLSTATE 23514 and the message `event_participant_limit_reached`, so two concurrent joins cannot both
--   take the last seat whatever the client or the service checked.
--
-- `user_event_reminder_default`: the delay a person's new participations start with, set in their settings. NO ROW is
--   no default, i.e. no reminder (principle 3: opt-in).
--
-- ADDITIVE: new columns with defaults, two new tables, one function and one trigger; no existing row read or changed.
-- Idempotent for CD.
--
-- ROLLBACK. An older image never reads any of it:
--   DROP TRIGGER IF EXISTS event_participants_limit ON event_participants;
--   DROP FUNCTION IF EXISTS event_participants_enforce_limit();
--   DROP TABLE IF EXISTS user_event_reminder_default;
--   DROP TABLE IF EXISTS event_participants;
--   ALTER TABLE association_calendar_events DROP COLUMN IF EXISTS "participantLimit", DROP COLUMN IF EXISTS "participationMode";

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE association_calendar_events
  ADD COLUMN IF NOT EXISTS "participationMode" varchar(8) NOT NULL DEFAULT 'none';
ALTER TABLE association_calendar_events
  ADD COLUMN IF NOT EXISTS "participantLimit" integer;

ALTER TABLE association_calendar_events DROP CONSTRAINT IF EXISTS association_calendar_events_participation_chk;
ALTER TABLE association_calendar_events ADD CONSTRAINT association_calendar_events_participation_chk CHECK (
  "participationMode" IN ('none', 'simple', 'form')
  AND ("participantLimit" IS NULL OR ("participationMode" = 'simple' AND "participantLimit" >= 1))
);

CREATE TABLE IF NOT EXISTS event_participants (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "eventId" uuid NOT NULL REFERENCES association_calendar_events ("id") ON DELETE CASCADE,
  "occurrenceKey" varchar(24) NOT NULL DEFAULT '' CHECK ("occurrenceKey" = '' OR "occurrenceKey" ~ '^t[0-9]{1,16}$'),
  "userId" varchar(255) NOT NULL,
  "reminderMinutes" integer CHECK ("reminderMinutes" IS NULL OR "reminderMinutes" IN (60, 1440, 1500)),
  "reminderSetAt" timestamptz NOT NULL DEFAULT now(),
  "reminderSentAt" timestamptz,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("eventId", "occurrenceKey", "userId")
);

CREATE INDEX IF NOT EXISTS event_participants_user_idx ON event_participants ("userId");
CREATE INDEX IF NOT EXISTS event_participants_due_idx ON event_participants ("eventId")
  WHERE "reminderMinutes" IS NOT NULL AND "reminderSentAt" IS NULL;

CREATE OR REPLACE FUNCTION event_participants_enforce_limit() RETURNS trigger AS $$
DECLARE
  seats integer;
  taken integer;
BEGIN
  -- The event's row lock orders every join of the event (all its sessions): the count below is then exact.
  SELECT "participantLimit" INTO seats FROM association_calendar_events
    WHERE "id" = NEW."eventId" AND "participationMode" = 'simple' FOR NO KEY UPDATE;
  IF seats IS NULL THEN
    RETURN NEW;
  END IF;
  -- A person already in the session takes no seat: an INSERT ... ON CONFLICT (a double tap, a reminder
  -- upsert) fires this BEFORE INSERT trigger ahead of the conflict check, and must not be refused as full.
  -- Read AFTER the lock, so a racing twin's committed row is seen.
  IF EXISTS (SELECT 1 FROM event_participants
              WHERE "eventId" = NEW."eventId" AND "occurrenceKey" = NEW."occurrenceKey" AND "userId" = NEW."userId") THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO taken FROM event_participants
    WHERE "eventId" = NEW."eventId" AND "occurrenceKey" = NEW."occurrenceKey";
  IF taken >= seats THEN
    RAISE EXCEPTION 'event_participant_limit_reached' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS event_participants_limit ON event_participants;
CREATE TRIGGER event_participants_limit BEFORE INSERT ON event_participants
  FOR EACH ROW EXECUTE FUNCTION event_participants_enforce_limit();

CREATE TABLE IF NOT EXISTS user_event_reminder_default (
  "userId" varchar(255) PRIMARY KEY,
  "reminderMinutes" integer NOT NULL CHECK ("reminderMinutes" IN (60, 1440, 1500)),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

COMMIT;
