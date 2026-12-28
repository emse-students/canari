-- canari:hold-for-owner - a new table and a BACKFILL of every existing validation decision (WP-E, reform section 4).
-- Migration 261: EVENTS ARE VALIDATED PER SPACE SLICE (docs/wiki/spaces-and-audiences-reform.md section 4, owner D3/D4/B6).
--
-- WHAT CHANGES. An event used to carry ONE status (`association_calendar_events.status`), decided as a whole by
-- any validator of any space its organiser reaches. It now carries one DECISION per space governor that its
-- spaces fall under: a SLICE is the set of the event's spaces under one governor (`spaces."bdeAssociationId"`;
-- NULL = the platform admin's slice). Only the decisions are stored here; the slices themselves are DERIVED at
-- read time from the event's spaces, so a partner accepting, an audience edit or a space changing governor
-- produces a PENDING slice by construction (a governor with no decision row is pending).
--
-- THE EVENT'S SPACES (its ceiling, read exactly as `eventVisibleToUserSql` reads its doors): the spaces its
-- ORGANISER's audience rules reach, narrowed to the ticked pairs when an institution gave it a reach
-- ("reachSpaces"), UNION the spaces each ACCEPTED co-organiser's rules reach.
--
-- THE BACKFILL (owner's yes, reform 4.3 "Existing events"): for every event whose status is `validated` or
-- `rejected`, ONE decision row per governor its current ceiling reaches, copying that status, its author, its date
-- and (for a rejection) its reason; a `pending` event gets none. So every reader sees exactly what they see today:
-- a reader reaches an event through a space of its ceiling, whose governor now carries the very decision the
-- whole event carried. An event whose ceiling reaches NO space at all (a members-only association's event) has
-- no governor, so it gets ONE row with a NULL governor - the platform admin's slice, which is who decided it
-- before - and its members (D21) keep reading it through the summary status.
-- `association_calendar_events.status` is KEPT as the summary ("validated if any decision is, rejected if every
-- slice is rejected, pending otherwise"), recomputed by the service in the transaction of every decision; no
-- migration touches it, and no reader path trusts it for more than a coarse pre-filter.
--
-- ADDITIVE + ONE INSERT ... SELECT. No existing row is read for anything but the copy, none is changed or deleted.
-- Idempotent for CD: the table and indexes are IF NOT EXISTS, and a row is inserted only where its
-- (event, governor) pair has none (so a decision taken since is never overwritten by the backfill itself; the whole file runs once, the
-- `schema_migrations` ledger being what stops a second run, not this guard).
--
-- ROLLBACK. An older image never reads the tables and keeps its own status column, which this file never touches:
--   DROP TABLE IF EXISTS association_calendar_exception_decisions;
--   DROP TABLE IF EXISTS association_calendar_event_decisions;
--   DROP INDEX IF EXISTS "IDX_calendar_events_status_starts";
-- THE LEAK A ROLLBACK LEAVES, stated plainly: the older image reads the event's WHOLE-EVENT summary status, so an
-- event that was only PARTLY validated (summary 'validated' because one governor said yes) shows to the readers of
-- the slices that rejected it or never decided it, and a moved session decided by one governor shows to all. The
-- decisions themselves are lost with the table. Roll back only knowing that; roll forward is the repair.
-- THE WINDOW BEFORE IT: while this migration runs the older image still serves. A date move, a validation or a
-- rejection it writes in that window changes the summary status and no decision, so the two disagree. The new
-- service recomputes the summary on EVERY decision write, even a no-op, and logs the disagreement it finds at ERROR
-- ([EVENT_SLICE_SUMMARY_ANOMALY]); until such an event is written once more its readers follow the decisions.
--
-- LOCKS. CREATE TABLE and the decisions indexes take locks only on the NEW tables; the foreign keys take a SHARE ROW
-- EXCLUSIVE lock on `association_calendar_events`, `association_calendar_event_exceptions` and `associations` for
-- the moment they are added (small tables); `IDX_calendar_events_status_starts` is a plain CREATE INDEX on
-- `association_calendar_events` (blocks its writes for the build); the migration gives
-- up after 5 s on any lock all the same.

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS association_calendar_event_decisions (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id    uuid NOT NULL REFERENCES association_calendar_events (id) ON DELETE CASCADE,
    -- The governor of the slice: an association (a BDE, or an institution governing a space), NULL for the
    -- platform admin's slice. A governor deleted takes its decisions with it: they would otherwise read as the
    -- admin's.
    governor_id uuid NULL REFERENCES associations (id) ON DELETE CASCADE,
    verdict     varchar(16) NOT NULL CHECK (verdict IN ('validated', 'rejected')),
    decided_by  varchar(255) NULL,
    decided_at  timestamptz NOT NULL DEFAULT now(),
    reason      text NULL
);

-- ONE decision per (event, governor), NULL governors included (two partial indexes: a NULL is never equal to
-- another in a plain unique index, and NULLS NOT DISTINCT needs PostgreSQL 15).
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_event_decisions_event_governor"
    ON association_calendar_event_decisions (event_id, governor_id) WHERE governor_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_event_decisions_event_admin"
    ON association_calendar_event_decisions (event_id) WHERE governor_id IS NULL;
-- A MOVED SESSION of a validated series is decided per slice too (the table keys the exception row, so it goes with
-- the event): the move is applied once EVERY slice of the event validated it, and refused as soon as one refuses.
-- No backfill: a move already validated or rejected keeps its own `move_status`, a pending one has no decision yet.
CREATE TABLE IF NOT EXISTS association_calendar_exception_decisions (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    exception_id uuid NOT NULL REFERENCES association_calendar_event_exceptions (id) ON DELETE CASCADE,
    governor_id  uuid NULL REFERENCES associations (id) ON DELETE CASCADE,
    verdict      varchar(16) NOT NULL CHECK (verdict IN ('validated', 'rejected')),
    decided_by   varchar(255) NULL,
    decided_at   timestamptz NOT NULL DEFAULT now(),
    reason       text NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_exception_decisions_governor"
    ON association_calendar_exception_decisions (exception_id, governor_id) WHERE governor_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_exception_decisions_admin"
    ON association_calendar_exception_decisions (exception_id) WHERE governor_id IS NULL;
-- The validators' queue and badge filter by summary status and window (the live-events bound, 4.4).
CREATE INDEX IF NOT EXISTS "IDX_calendar_events_status_starts"
    ON association_calendar_events (status, "startsAt");
-- "Which events has governor G decided" (the queue's anti-join runs the other way, by event_id).
CREATE INDEX IF NOT EXISTS "IDX_event_decisions_governor"
    ON association_calendar_event_decisions (governor_id) WHERE governor_id IS NOT NULL;

INSERT INTO association_calendar_event_decisions
    (event_id, governor_id, verdict, decided_by, decided_at, reason)
SELECT g.event_id, g.governor_id, e.status,
       CASE WHEN e.status = 'validated' THEN e."validatedBy" ELSE e."rejectedBy" END,
       COALESCE(CASE WHEN e.status = 'validated' THEN e."validatedAt" ELSE e."rejectedAt" END, e."createdAt", now()),
       CASE WHEN e.status = 'rejected' THEN e."rejectionReason" END
  FROM (
        -- One row per governor of a space the event's ceiling reaches.
        SELECT ev.id AS event_id, sp."bdeAssociationId" AS governor_id
          FROM association_calendar_events ev
          JOIN spaces sp ON (
                EXISTS (SELECT 1 FROM association_audiences r
                         WHERE r."associationId" = ev."associationId"
                           AND (r.formation IS NULL OR r.formation = sp.formation)
                           AND (r.campus IS NULL OR r.campus = sp.campus)
                           AND (ev."reachSpaces" IS NULL OR ev."reachSpaces" @> jsonb_build_array(
                                  jsonb_build_object('formation', sp.formation, 'campus', sp.campus))))
             OR EXISTS (SELECT 1 FROM association_calendar_event_co_owners co
                          JOIN association_audiences cr ON cr."associationId" = co.association_id
                         WHERE co.event_id = ev.id
                           AND (cr.formation IS NULL OR cr.formation = sp.formation)
                           AND (cr.campus IS NULL OR cr.campus = sp.campus)))
         WHERE ev.status IN ('validated', 'rejected')
         GROUP BY ev.id, sp."bdeAssociationId"
        UNION
        -- An event whose ceiling reaches no space at all: the platform admin's slice alone.
        SELECT ev.id AS event_id, NULL::uuid AS governor_id
          FROM association_calendar_events ev
         WHERE ev.status IN ('validated', 'rejected')
           AND NOT EXISTS (
                SELECT 1 FROM spaces sp
                 WHERE EXISTS (SELECT 1 FROM association_audiences r
                                WHERE r."associationId" = ev."associationId"
                                  AND (r.formation IS NULL OR r.formation = sp.formation)
                                  AND (r.campus IS NULL OR r.campus = sp.campus)
                                  AND (ev."reachSpaces" IS NULL OR ev."reachSpaces" @> jsonb_build_array(
                                         jsonb_build_object('formation', sp.formation, 'campus', sp.campus))))
                    OR EXISTS (SELECT 1 FROM association_calendar_event_co_owners co
                                 JOIN association_audiences cr ON cr."associationId" = co.association_id
                                WHERE co.event_id = ev.id
                                  AND (cr.formation IS NULL OR cr.formation = sp.formation)
                                  AND (cr.campus IS NULL OR cr.campus = sp.campus)))
       ) g
  JOIN association_calendar_events e ON e.id = g.event_id
 WHERE NOT EXISTS (
        SELECT 1 FROM association_calendar_event_decisions d
         WHERE d.event_id = g.event_id AND d.governor_id IS NOT DISTINCT FROM g.governor_id);

COMMIT;
