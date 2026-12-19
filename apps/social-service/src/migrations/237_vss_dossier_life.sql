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
--   "reminded"       whether the one reminder for a dossier left "received" was already sent. Durable,
--                    so it never repeats.
-- WEEKS ONLY, as everything VSS: no timestamp beside a report would pair it with a person's traffic.
--
-- ADDITIVE and plain (not held): new nullable or defaulted columns, no row read or changed. Every existing
-- dossier is "received" and not reminded (a dossier filed before this version, still unread, gets its
-- one reminder at the next sweep). Idempotent for CD.
--
-- ROLLBACK. An older image never reads the columns:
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

-- What the sweep reads: only the dossiers with something pending, never the whole table.
CREATE INDEX IF NOT EXISTS vss_dossiers_due
  ON vss_dossiers ("eraseDueWeek", "destroyWeek")
  WHERE "eraseDueWeek" IS NOT NULL OR "destroyWeek" IS NOT NULL;
CREATE INDEX IF NOT EXISTS vss_dossiers_unreminded
  ON vss_dossiers ("week")
  WHERE "state" = 'received' AND NOT "reminded";

COMMIT;
