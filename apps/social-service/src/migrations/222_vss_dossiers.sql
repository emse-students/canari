-- Migration 222 : the VSS reporting scheme, slice 1 (docs/wiki/vss-reporting.md,
-- docs/wiki/protocols/vss-dossiers.md).
--
-- `vss_dispositifs`: one reporting scheme (Saint-Etienne is the only one planned). Public facts.
-- `vss_chain_entries`: its signed list of referents, one row per entry, in order.
-- `vss_documents`: the form, the emergency resources and the acknowledgement, by the hash the chain signs.
-- `vss_dossiers`: one report. `id` is a hash of the depositor's public key; `locator` and `tokenHash`
-- are what their follow-up code gives. Nothing here opens a dossier.
-- `vss_dossier_entries`: its signed, encrypted log, one row per entry, in order.
-- `vss_dossier_readers`: which referent devices hold its current key, derived from the log. A dossier
-- is listed to those, and to nobody else does it exist.
--
-- NO TIME FINER THAN A WEEK AND NO SERIAL ID on a dossier or its entries: a timestamp beside a report
-- is what would pair it with a person's other traffic. `week` is a Monday, written by the service.
--
-- ADDITIVE and plain (not held): new tables, no existing row read or changed. The routes stay closed (404)
-- behind `VSS_ENABLED`, which is off. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the tables:
--   DROP TABLE IF EXISTS vss_dossier_readers;
--   DROP TABLE IF EXISTS vss_dossier_entries;
--   DROP TABLE IF EXISTS vss_dossiers;
--   DROP TABLE IF EXISTS vss_documents;
--   DROP TABLE IF EXISTS vss_chain_entries;
--   DROP TABLE IF EXISTS vss_dispositifs;

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS vss_dispositifs (
  "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  "name" varchar(100) NOT NULL,
  "rootUserId" varchar(255) NOT NULL,
  "createdBy" varchar(255) NOT NULL,
  "demonstration" boolean NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vss_chain_entries (
  "dispositifId" uuid NOT NULL REFERENCES vss_dispositifs ("id") ON DELETE RESTRICT,
  "seq" integer NOT NULL,
  "entry" bytea NOT NULL,
  PRIMARY KEY ("dispositifId", "seq")
);

CREATE TABLE IF NOT EXISTS vss_documents (
  "dispositifId" uuid NOT NULL REFERENCES vss_dispositifs ("id") ON DELETE RESTRICT,
  "hash" bytea NOT NULL,
  "content" text NOT NULL,
  PRIMARY KEY ("dispositifId", "hash")
);

CREATE TABLE IF NOT EXISTS vss_dossiers (
  "id" bytea PRIMARY KEY,
  "dispositifId" uuid NOT NULL REFERENCES vss_dispositifs ("id") ON DELETE RESTRICT,
  "locator" bytea NOT NULL,
  "tokenHash" bytea NOT NULL,
  "week" date NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS vss_dossiers_locator ON vss_dossiers ("locator");

CREATE TABLE IF NOT EXISTS vss_dossier_entries (
  "dossierId" bytea NOT NULL REFERENCES vss_dossiers ("id") ON DELETE CASCADE,
  "seq" integer NOT NULL,
  "entry" bytea NOT NULL,
  "week" date NOT NULL,
  PRIMARY KEY ("dossierId", "seq")
);

CREATE TABLE IF NOT EXISTS vss_dossier_readers (
  "dossierId" bytea NOT NULL REFERENCES vss_dossiers ("id") ON DELETE CASCADE,
  "device" bytea NOT NULL,
  PRIMARY KEY ("dossierId", "device")
);

CREATE INDEX IF NOT EXISTS vss_dossier_readers_device ON vss_dossier_readers ("device");

COMMIT;
