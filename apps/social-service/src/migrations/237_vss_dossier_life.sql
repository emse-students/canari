-- Migration 237 : the life of a VSS dossier, slice 4 (docs/wiki/vss-reporting.md, "Life of a dossier").
--
-- `vss_dossiers` gains only what the server must ACT on, derived from the signed log by the service in
-- the same transaction as each entry (the server reads no ciphertext):
--   "state"          received | taken | closed | withdrawn.
--   "closedWeek"     the Monday of the week a closure was kept in; NULL unless closed.
--   "retentionYears" the years that closure (or the last extension) named; NULL unless closed.
--   "destroyWeek"    the Monday from which a CLOSED dossier is destroyed; NULL unless closed.
--   "eraseDueWeek"   the Monday from which an erase asked for by the depositor is carried out; NULL when
--                    none is pending (a cancel clears it).
--   "filedRetentionYears", "filedEraseDelayDays"  the numbers of the form the dossier was FILED under, read
--                    ONCE at deposit: the depositor's gestures (erase, withdraw, close) must never depend on a
--                    document the referents publish and a backup may lose.
--   "held"           set when a restore handed back a depositor's erase-request or erase-cancel (the erase
--                    state may then be stale); the sweep keeps a held dossier's ERASE (never its
--                    retention) until the depositor's next entry clears it. Durable state, no clock.
--   "reminded"       whether the one reminder for a dossier left "received" was already sent. Durable,
--                    so it never repeats.
-- WEEKS ONLY, as everything VSS: no timestamp beside a report would pair it with a person's traffic.
--
-- ADDITIVE and plain (not held): new nullable or defaulted columns, no row read or changed. Every existing
-- dossier is "received" and not reminded (a dossier filed before this version, still unread, gets its
-- one reminder at the next sweep). Idempotent for CD.
--
-- ROLLBACK. An older image never reads the columns:
--   ALTER TABLE vss_dossiers DROP COLUMN IF EXISTS "held";
--   ALTER TABLE vss_dossiers DROP COLUMN IF EXISTS "filedEraseDelayDays";
--   ALTER TABLE vss_dossiers DROP COLUMN IF EXISTS "filedRetentionYears";
--   DROP TABLE IF EXISTS vss_dossier_revocations;
--   DROP SEQUENCE IF EXISTS vss_forget_generation;
--   DROP TABLE IF EXISTS vss_dossier_tombstone_devices;
--   DROP TABLE IF EXISTS vss_dossier_tombstones;
--   ALTER TABLE vss_dossiers DROP COLUMN IF EXISTS "reminded";
--   ALTER TABLE vss_dossiers DROP COLUMN IF EXISTS "eraseDueWeek";
--   ALTER TABLE vss_dossiers DROP COLUMN IF EXISTS "destroyWeek";
--   ALTER TABLE vss_dossiers DROP COLUMN IF EXISTS "retentionYears";
--   ALTER TABLE vss_dossiers DROP COLUMN IF EXISTS "closedWeek";
--   ALTER TABLE vss_dossiers DROP COLUMN IF EXISTS "state";

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE vss_dossiers ADD COLUMN IF NOT EXISTS "state" varchar(12) NOT NULL DEFAULT 'received';
ALTER TABLE vss_dossiers ADD COLUMN IF NOT EXISTS "closedWeek" date;
ALTER TABLE vss_dossiers ADD COLUMN IF NOT EXISTS "retentionYears" integer;
ALTER TABLE vss_dossiers ADD COLUMN IF NOT EXISTS "destroyWeek" date;
ALTER TABLE vss_dossiers ADD COLUMN IF NOT EXISTS "eraseDueWeek" date;
ALTER TABLE vss_dossiers ADD COLUMN IF NOT EXISTS "reminded" boolean NOT NULL DEFAULT false;
-- NOT NULL with the defaults: every dossier filed before this migration was filed under a form that
-- carried no numbers, so the defaults ARE its numbers (the owner's 5 years and 14 days).
ALTER TABLE vss_dossiers ADD COLUMN IF NOT EXISTS "filedRetentionYears" integer NOT NULL DEFAULT 5;
ALTER TABLE vss_dossiers ADD COLUMN IF NOT EXISTS "filedEraseDelayDays" integer NOT NULL DEFAULT 14;
ALTER TABLE vss_dossiers ADD COLUMN IF NOT EXISTS "held" boolean NOT NULL DEFAULT false;

-- The tombstones: the sweep writes one, in the SAME statement as the delete, so a phone is told by an
-- ANSWER that a dossier was destroyed (and never concludes it from an absence: a restored server loses
-- rows too). A tombstone is an opaque id and a week, NO content; one row per reader device says who has
-- not yet confirmed. The tombstone goes when the last device confirmed, or left the chain.
CREATE TABLE IF NOT EXISTS vss_dossier_tombstones (
  "dossierId" bytea PRIMARY KEY,
  "dispositifId" uuid NOT NULL REFERENCES vss_dispositifs ("id") ON DELETE CASCADE,
  "week" date NOT NULL
);
CREATE TABLE IF NOT EXISTS vss_dossier_tombstone_devices (
  "dossierId" bytea NOT NULL REFERENCES vss_dossier_tombstones ("dossierId") ON DELETE CASCADE,
  "device" bytea NOT NULL,
  "generation" bigint NOT NULL,
  PRIMARY KEY ("dossierId", "device")
);
CREATE INDEX IF NOT EXISTS vss_dossier_tombstone_devices_device
  ON vss_dossier_tombstone_devices ("device");

-- The revocations: a device the depositor removed from a dossier's readers is told, by an ANSWER, to forget
-- the copy it holds (nothing else would: a read of it answers a plain 404). One row per (dossier, device),
-- written in the transaction that shrank the readers, and deleted when the device confirms, or is
-- re-added as a reader, or leaves the scheme's chain. NO foreign key to vss_dossiers: the notice must
-- survive a later destruction of the dossier. An opaque id and a device, no content.
-- "generation" (here and on the pending rows above) comes from this sequence at every insert, a logical
-- counter and never a clock: a row written after another was deleted carries a larger one, so a
-- confirmation naming the generation it was told can never delete a newer row. A SEQUENCE, not a
-- transaction id (a dump carries its value; a transaction counter restarts in a fresh cluster). Restoring
-- an OLDER dump rewinds it: a notice written after that dump could meet a stale confirmation under a
-- reused value, and the result is a drop the newer notice asked for as well (same dossier, same device).
CREATE SEQUENCE IF NOT EXISTS vss_forget_generation;
CREATE TABLE IF NOT EXISTS vss_dossier_revocations (
  "dossierId" bytea NOT NULL,
  "dispositifId" uuid NOT NULL REFERENCES vss_dispositifs ("id") ON DELETE CASCADE,
  "device" bytea NOT NULL,
  "generation" bigint NOT NULL,
  PRIMARY KEY ("dossierId", "device")
);
CREATE INDEX IF NOT EXISTS vss_dossier_revocations_device ON vss_dossier_revocations ("device");

-- What the sweep reads: only the dossiers with something pending, never the whole table.
CREATE INDEX IF NOT EXISTS vss_dossiers_due
  ON vss_dossiers ("eraseDueWeek", "destroyWeek")
  WHERE "eraseDueWeek" IS NOT NULL OR "destroyWeek" IS NOT NULL;
CREATE INDEX IF NOT EXISTS vss_dossiers_unreminded
  ON vss_dossiers ("week")
  WHERE "state" = 'received' AND NOT "reminded";

COMMIT;
