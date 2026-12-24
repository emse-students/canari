-- canari:hold-for-owner - deletes audience rules and read grants, clears space governors and deletes four spaces (owner, 2026-12-24).
-- Migration 247: the four couples that do not exist are removed (WP-D1b, owner decisions of 2026-12-24).
--
-- The owner kept only the couples that have users in production: saint-etienne = ICM, FISA, PDIS, Autre;
-- gardanne = ISMIN, Autre. REMOVED here: ISMIN at saint-etienne, and ICM, FISA and PDIS at gardanne.
-- Measured 2026-12-24 in production: 0 users on each removed couple; 3 audience rules name ISMIN at
-- saint-etienne, 1 names ICM and 1 FISA at gardanne.
--
-- It does what `GridService.detach` does ("Autoriser et nettoyer", `grid/grid-cleanup.ts`), per couple, in
-- one transaction: delete the audience rules and the read grants that name EXACTLY the couple (a rule with
-- a NULL formation or campus is kept: it still reaches other couples), clear the space's governor, delete
-- the space, then the couple. Every deletion is a `grid_journal` line (source `migration-247`) and a NOTICE.
-- A poster map attached to one of the four spaces RAISES and writes nothing (the admin detaches it first).
--
-- WHY HELD: it deletes stored rows (rules, grants, spaces). Read-only counts before it runs, per couple:
--   SELECT count(*) FROM association_audiences WHERE formation = 'ISMIN' AND campus = 'saint-etienne';
--   SELECT count(*) FROM read_grants WHERE formation = 'ISMIN' AND campus = 'saint-etienne';
--   SELECT count(*) FROM users WHERE cursus @> '[{"formation": "ISMIN", "campus": "saint-etienne"}]';
-- ONE TRANSACTION, IDEMPOTENT: a re-run finds no couple and writes nothing. It needs 246 (the grid).
-- ROLLBACK: restore from the backup taken before the deploy; the four spaces come back as new rows.

SET lock_timeout = '5s';

BEGIN;

DO $$
DECLARE
  c record;
  s record;
  n_rules integer;
  n_grants integer;
BEGIN
  FOR c IN SELECT * FROM (VALUES
      ('ISMIN', 'saint-etienne'), ('ICM', 'gardanne'), ('FISA', 'gardanne'), ('PDIS', 'gardanne')
    ) AS t (formation, campus)
  LOOP
    CONTINUE WHEN NOT EXISTS (
      SELECT 1 FROM formation_campuses WHERE formation = c.formation AND campus = c.campus);

    SELECT id, "bdeAssociationId" AS governor INTO s
      FROM spaces WHERE formation = c.formation AND campus = c.campus FOR UPDATE;

    IF s.id IS NOT NULL AND EXISTS (SELECT 1 FROM poster_projects WHERE "spaceId" = s.id) THEN
      RAISE EXCEPTION 'a poster map is attached to the space %:%; detach it first', c.formation, c.campus;
    END IF;

    WITH d AS (
      DELETE FROM association_audiences WHERE formation = c.formation AND campus = c.campus
      RETURNING "associationId")
    INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
      SELECT NULL, 'migration-247', 'rule_deleted', c.formation, c.campus,
             jsonb_build_object('associationId', "associationId") FROM d;
    GET DIAGNOSTICS n_rules = ROW_COUNT;

    WITH d AS (
      DELETE FROM read_grants WHERE formation = c.formation AND campus = c.campus
      RETURNING user_id),
    j AS (
      INSERT INTO read_grant_journal (user_id, campus, formation, action, actor)
        SELECT user_id, c.campus, c.formation, 'revoke', 'migration-247' FROM d)
    INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
      SELECT NULL, 'migration-247', 'grant_revoked', c.formation, c.campus, '{}'::jsonb FROM d;
    GET DIAGNOSTICS n_grants = ROW_COUNT;

    IF s.governor IS NOT NULL THEN
      UPDATE spaces SET "bdeAssociationId" = NULL WHERE id = s.id;
      INSERT INTO dependency_journal (subject_kind, subject_id, from_id, to_id, actor, source)
        VALUES ('space', s.id, s.governor, NULL, NULL, 'grid');
      INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
        VALUES (NULL, 'migration-247', 'governor_cleared', c.formation, c.campus,
                jsonb_build_object('associationId', s.governor));
    END IF;
    IF s.id IS NOT NULL THEN DELETE FROM spaces WHERE id = s.id; END IF;

    DELETE FROM formation_campuses WHERE formation = c.formation AND campus = c.campus;
    INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
      VALUES (NULL, 'migration-247', 'couple_detached', c.formation, c.campus,
              jsonb_build_object('rules', n_rules, 'grants', n_grants, 'governor', s.governor));
    RAISE NOTICE 'couple %:% removed: % rule(s), % grant(s), governor %',
      c.formation, c.campus, n_rules, n_grants, COALESCE(s.governor::text, 'none');
  END LOOP;
END $$;

COMMIT;
