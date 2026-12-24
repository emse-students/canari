-- Migration 249: RECURRING CALENDAR EVENTS (owner, 2026-12-24; docs/wiki/frontend/modules/calendar-recurrence.md).
--
-- A series is ONE row of `association_calendar_events`: its first session is startsAt/endsAt as ever, and
-- `recurrence` holds the rule {weekdays:[1..7 ISO], intervalWeeks:1..12, until:'YYYY-MM-DD' Paris date}. Sessions are
-- computed on read inside a window, never stored. `recurrenceUntil` repeats `until` as a date so the window query can
-- keep a series that started long ago (a CHECK says the two columns are set together).
--
-- `association_calendar_event_exceptions`: what the association changed in the series, keyed by the session's
-- ORIGINAL instant (the `t<ms>` identity of the personal layer, so a member's note on a session survives a move).
--   scope 'one'        - this session only (cancel it, move it, reword it).
--   scope 'following'  - this session and every later one (a patch: shift, duration, title, description).
-- `move_status` is the BDE's word on the MOVE half of a row (shift/duration), set exactly when the row moves something:
-- a moved session of a validated series is 'pending' until a validator answers, alone (owner, 2026-12-24); a refused
-- move keeps its reason and is never applied.
-- No user id and no personal data: it goes with the event (ON DELETE CASCADE).
--
-- ADDITIVE and plain (not held): two ADD COLUMN, one table, one CHECK on a new column, no existing row read or changed.
-- Idempotent for CD.
--
-- ROLLBACK. An older image never reads the columns or the table (it serves a series as its first session):
--   DROP TABLE IF EXISTS association_calendar_event_exceptions;
--   ALTER TABLE association_calendar_events DROP COLUMN IF EXISTS "recurrenceUntil";
--   ALTER TABLE association_calendar_events DROP COLUMN IF EXISTS recurrence;

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE association_calendar_events ADD COLUMN IF NOT EXISTS recurrence jsonb;
ALTER TABLE association_calendar_events ADD COLUMN IF NOT EXISTS "recurrenceUntil" date;

ALTER TABLE association_calendar_events DROP CONSTRAINT IF EXISTS association_calendar_events_recurrence_pair_check;
ALTER TABLE association_calendar_events
  ADD CONSTRAINT association_calendar_events_recurrence_pair_check
  CHECK ((recurrence IS NULL) = ("recurrenceUntil" IS NULL));

CREATE TABLE IF NOT EXISTS association_calendar_event_exceptions (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  event_id uuid NOT NULL REFERENCES association_calendar_events (id) ON DELETE CASCADE,
  original_start timestamptz NOT NULL,
  scope varchar(16) NOT NULL,
  cancelled boolean NOT NULL DEFAULT false,
  title varchar(200),
  description text,
  shift_minutes integer,
  duration_minutes integer,
  move_status varchar(16),
  move_rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT association_calendar_event_exceptions_scope_check CHECK (scope IN ('one', 'following')),
  CONSTRAINT association_calendar_event_exceptions_move_check CHECK (
    (move_status IS NULL) = (shift_minutes IS NULL AND duration_minutes IS NULL)
    AND (move_status IS NULL OR move_status IN ('pending', 'validated', 'rejected'))
  ),
  CONSTRAINT association_calendar_event_exceptions_unique UNIQUE (event_id, original_start, scope)
);

COMMIT;
