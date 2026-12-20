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
--                    document the referents publish and a backup may lose. NULL only for a dossier filed before
--                    this migration, which the service reads from the document as before.
--   "held"           set when a referent hands entries back after a restore; the sweep keeps a held dossier,
--                    and the depositor's next entry clears it. Durable state, no clock: a lost erase-cancel
--                    must never let the sweep delete a dossier somebody kept.
--   "reminded"       whether the one reminder for a dossier left "received" was already sent. Durable,
--                    so it never repeats.
-- WEEKS ONLY, as everything VSS: no timestamp beside a report would pair it with a person's traffic.
--
-- ADDITIVE and plain (not held): new nullable or defaulted columns, no row read or changed. Every existing
-- dossier is "received" and not reminded (a dossier filed before this version, still unread, gets its
-- one reminder at the next sweep). Idempotent for CD.
--
-- ROLLBACK. An older image never reads the columns:
--   ALTER TABLE vss_dossiers DROP CONSTRAINT IF EXISTS vss_dossiers_state_check;
--   ALTER TABLE vss_dossiers DROP COLUMN IF EXISTS "held";
--   ALTER TABLE vss_dossiers DROP COLUMN IF EXISTS "filedEraseDelayDays";
--   ALTER TABLE vss_dossiers DROP COLUMN IF EXISTS "filedRetentionYears";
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
ALTER TABLE vss_dossiers ADD COLUMN IF NOT EXISTS "filedRetentionYears" integer;
ALTER TABLE vss_dossiers ADD COLUMN IF NOT EXISTS "filedEraseDelayDays" integer;
ALTER TABLE vss_dossiers ADD COLUMN IF NOT EXISTS "held" boolean NOT NULL DEFAULT false;

-- The four states and no other, added only when absent so a second run is a no-op.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vss_dossiers_state_check' AND conrelid = 'vss_dossiers'::regclass) THEN
    ALTER TABLE vss_dossiers ADD CONSTRAINT vss_dossiers_state_check
      CHECK ("state" IN ('received', 'taken', 'closed', 'withdrawn'));
  END IF;
END
$$;

-- What the sweep reads: only the dossiers with something pending, never the whole table.
CREATE INDEX IF NOT EXISTS vss_dossiers_due
  ON vss_dossiers ("eraseDueWeek", "destroyWeek")
  WHERE "eraseDueWeek" IS NOT NULL OR "destroyWeek" IS NOT NULL;
CREATE INDEX IF NOT EXISTS vss_dossiers_unreminded
  ON vss_dossiers ("week")
  WHERE "state" = 'received' AND NOT "reminded";

COMMIT;
