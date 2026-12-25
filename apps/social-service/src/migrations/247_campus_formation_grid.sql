-- Migration 247: campuses and formations become DATA (WP-D1b, docs/wiki/spaces-and-audiences-reform.md
-- "WP-D1b as designed", owner decisions of 2026-12-24).
--
-- WHAT IT DOES. Creates the grid - `campuses`, `formations`, `formation_campuses` (the couples) - and
-- `grid_journal` (every change an admin makes, who and what), seeds it with the TEN pairs that exist today
-- (five formations x two campuses, so every stored row keeps a valid key), and replaces the CHECK constraints
-- of migrations 071, 078 and 187 by foreign keys into it:
--   - `spaces (formation, campus)` -> `formation_campuses`;
--   - `association_audiences` and `read_grants`: formation -> `formations`, campus -> `campuses`, and the
--     PAIR -> `formation_campuses`. The pair key is MATCH SIMPLE, so it is skipped when either side is NULL:
--     a rule "any formation on this campus" or "this formation on any campus" is NOT an exact couple and
--     survives the removal of one (owner, 2026-12-24).
-- Deleting a couple while a row still names it is refused by the database (ON DELETE RESTRICT); the cleanup
-- the owner chose ("Autoriser et nettoyer") is done by `GridService.detach`, in one transaction, before it.
--
-- WHAT IT DOES NOT DO. It removes no couple and rewrites no stored value: the removal of the four couples
-- the owner declared non-existent is migration 248 (HELD). Additive only, idempotent (the deploy ledger
-- replays a file whose predecessor failed).
-- LOCKS: each ADD CONSTRAINT scans a small table (`spaces` 10 rows) while holding a lock; gives up after 5 s.
--
-- DOWN (a note, never run by the deploy): forward-only like every file here. To go back to the closed lists,
-- on a database where migration 248 has NOT run (or after restoring its pre-deploy backup), in one transaction:
--   ALTER TABLE spaces DROP CONSTRAINT "FK_spaces_couple";
--   ALTER TABLE association_audiences DROP CONSTRAINT "FK_association_audiences_couple",
--     DROP CONSTRAINT "FK_association_audiences_campus", DROP CONSTRAINT "FK_association_audiences_formation";
--   ALTER TABLE read_grants DROP CONSTRAINT "FK_read_grants_couple",
--     DROP CONSTRAINT "FK_read_grants_campus", DROP CONSTRAINT "FK_read_grants_formation";
--   -- then re-add the CHECKs of 071/078 on the five formations and two campuses (a value outside them
--   -- must be deleted or rewritten first, or the ADD CONSTRAINT fails), and drop grid_journal,
--   -- formation_campuses, formations, campuses (in that order). The code of this release no longer reads
--   -- the constants, so the rollback of the SCHEMA only makes sense with the rollback of the release.

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS campuses (
    slug     VARCHAR(32) PRIMARY KEY,
    label    VARCHAR(64) NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS formations (
    slug     VARCHAR(16) PRIMARY KEY,
    label    VARCHAR(64) NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS formation_campuses (
    formation VARCHAR(16) NOT NULL REFERENCES formations (slug) ON DELETE RESTRICT,
    campus    VARCHAR(32) NOT NULL REFERENCES campuses (slug) ON DELETE RESTRICT,
    PRIMARY KEY (formation, campus)
);

-- One line per change of the grid: a platform admin's edit, or the held migration 248. `actor` is the user
-- id of the admin (anonymised by the account erasure like `dependency_journal`), NULL for a migration.
CREATE TABLE IF NOT EXISTS grid_journal (
    id        BIGSERIAL PRIMARY KEY,
    at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor     VARCHAR(255) NULL,
    source    VARCHAR(24) NOT NULL,
    action    VARCHAR(40) NOT NULL,
    formation VARCHAR(16) NULL,
    campus    VARCHAR(32) NULL,
    detail    JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS "IDX_grid_journal_at" ON grid_journal (at DESC);

INSERT INTO campuses (slug, label, position) VALUES
    ('saint-etienne', 'Saint-Étienne', 0),
    ('gardanne', 'Gardanne', 1)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO formations (slug, label, position) VALUES
    ('ICM', 'ICM', 0),
    ('ISMIN', 'ISMIN', 1),
    ('FISA', 'FISA', 2),
    ('PDIS', 'PDIS', 3),
    ('Autre', 'Autre', 4)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO formation_campuses (formation, campus)
    SELECT f.slug, c.slug FROM formations f CROSS JOIN campuses c
ON CONFLICT (formation, campus) DO NOTHING;

-- spaces: the pair must be a couple of the grid.
ALTER TABLE spaces DROP CONSTRAINT IF EXISTS "CHK_spaces_formation";
ALTER TABLE spaces DROP CONSTRAINT IF EXISTS "CHK_spaces_campus";
ALTER TABLE spaces DROP CONSTRAINT IF EXISTS "FK_spaces_couple";
ALTER TABLE spaces ADD CONSTRAINT "FK_spaces_couple"
    FOREIGN KEY (formation, campus) REFERENCES formation_campuses (formation, campus) ON DELETE RESTRICT;

-- association_audiences: each side on its own, and the pair when both are set.
ALTER TABLE association_audiences DROP CONSTRAINT IF EXISTS "CHK_association_audiences_formation";
ALTER TABLE association_audiences DROP CONSTRAINT IF EXISTS "CHK_association_audiences_campus";
ALTER TABLE association_audiences DROP CONSTRAINT IF EXISTS "FK_association_audiences_formation";
ALTER TABLE association_audiences ADD CONSTRAINT "FK_association_audiences_formation"
    FOREIGN KEY (formation) REFERENCES formations (slug) ON DELETE RESTRICT;
ALTER TABLE association_audiences DROP CONSTRAINT IF EXISTS "FK_association_audiences_campus";
ALTER TABLE association_audiences ADD CONSTRAINT "FK_association_audiences_campus"
    FOREIGN KEY (campus) REFERENCES campuses (slug) ON DELETE RESTRICT;
ALTER TABLE association_audiences DROP CONSTRAINT IF EXISTS "FK_association_audiences_couple";
ALTER TABLE association_audiences ADD CONSTRAINT "FK_association_audiences_couple"
    FOREIGN KEY (formation, campus) REFERENCES formation_campuses (formation, campus) ON DELETE RESTRICT;

-- read_grants: 078 declared its two CHECKs inline and unnamed, PostgreSQL named them `<table>_<column>_check`.
ALTER TABLE read_grants DROP CONSTRAINT IF EXISTS read_grants_formation_check;
ALTER TABLE read_grants DROP CONSTRAINT IF EXISTS read_grants_campus_check;
ALTER TABLE read_grants DROP CONSTRAINT IF EXISTS "FK_read_grants_formation";
ALTER TABLE read_grants ADD CONSTRAINT "FK_read_grants_formation"
    FOREIGN KEY (formation) REFERENCES formations (slug) ON DELETE RESTRICT;
ALTER TABLE read_grants DROP CONSTRAINT IF EXISTS "FK_read_grants_campus";
ALTER TABLE read_grants ADD CONSTRAINT "FK_read_grants_campus"
    FOREIGN KEY (campus) REFERENCES campuses (slug) ON DELETE RESTRICT;
ALTER TABLE read_grants DROP CONSTRAINT IF EXISTS "FK_read_grants_couple";
ALTER TABLE read_grants ADD CONSTRAINT "FK_read_grants_couple"
    FOREIGN KEY (formation, campus) REFERENCES formation_campuses (formation, campus) ON DELETE RESTRICT;

COMMIT;
