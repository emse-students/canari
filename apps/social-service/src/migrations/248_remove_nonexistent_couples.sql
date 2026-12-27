-- canari:hold-for-owner - deletes audience rules and read grants, clears space governors and deletes four spaces (owner, 2026-12-24).
-- Migration 248: the four couples that do not exist are removed (WP-D1b, owner decisions of 2026-12-24).
--
-- The owner kept only the couples that have users in production: saint-etienne = ICM, FISA, PDIS, Autre;
-- gardanne = ISMIN, Autre. REMOVED here: ISMIN at saint-etienne, and ICM, FISA and PDIS at gardanne.
-- Counted in production 2026-12-24: 0 accounts on each removed couple EXCEPT one on ICM at gardanne (the
-- LEGACY rule: users.campus = 'gardanne' with a cursus entry ICM and no campus of its own - an earlier
-- count looked for the per-entry campus, which only exists after core-053, and read 0); 3 audience rules name
-- ISMIN at saint-etienne, 1 names ICM and 1 FISA at gardanne. The owner switches that one account to ICM at
-- saint-etienne by hand (the admin profile edit, journaled) before the stable ships this file: nothing here edits
-- a user. The order does not matter for safety, because of the gate below: run too early it RAISEs and writes
-- nothing, and it is simply applied by the next deploy once the account is switched.
--
-- IT REFUSES TO RUN WHILE ANY ACCOUNT STILL HOLDS A COUPLE IT REMOVES. "Holds" is the reader spaces' own
-- reading (`holdsCoupleSql`, reader-spaces.ts): a cursus entry naming the formation whose own `campus` is the
-- campus, or - for a legacy entry with NO `campus` key - the account's `users.campus`. RAISE EXCEPTION, nothing
-- written (a gate on knowing the state, not on a count taken last week). It also refuses while content would lose
-- its LAST space: a poster map, a month project (the hourly reconcile deletes one left with no space, its
-- published month and media included), a post pin, an institution event or post whose reach is only removed
-- spaces (the SET of the four counts, so content spread over two removed couples is refused too).
-- ALL FOUR couples are gated in a FIRST loop, before ANY write; a second loop does the writes. So a refusal on
-- the fourth couple names it truthfully and no earlier couple was touched, even inside the transaction.
--
-- It does what `GridService.detach` does ("Autoriser et nettoyer", `grid/grid-cleanup.ts`), per couple, in
-- one transaction: delete the audience rules and the read grants that name EXACTLY the couple (a rule with
-- a NULL formation or campus is kept: it still reaches other couples), delete the agenda subscriptions that
-- name exactly the couple, drop the couple from the reach of an institution event or post that has another
-- space, unlink the month projects and pins another space keeps, clear the space's governor, delete the
-- space, then the couple. What the SQL journals (`grid_journal`, source `migration-248`): one line PER ROW for
-- the rules (`rule_deleted`, associationId) and the grants (`grant_revoked`, plus `read_grant_journal`, user_id);
-- ONE SUMMARY line with a count for the subscriptions, the reach cleanups and the month links and pins; a
-- `governor_cleared` line; a `couple_detached` line carrying the counts; and one NOTICE per couple. A
-- subscription, a post or event reach, a link or a pin is NOT journaled row by row: anything that cannot be
-- rebuilt from the journals comes from the pre-migration dump the deploy takes right before applying this file.
--
-- WHY HELD: it deletes stored rows (rules, grants, subscriptions, spaces). Read-only counts before it runs:
--   SELECT count(*) FROM association_audiences WHERE formation = 'ISMIN' AND campus = 'saint-etienne';
--   SELECT count(*) FROM read_grants WHERE formation = 'ISMIN' AND campus = 'saint-etienne';
--   SELECT count(*) FROM users u WHERE jsonb_typeof(u.cursus) = 'array'
--     AND EXISTS (SELECT 1 FROM jsonb_array_elements(u.cursus) e(value)
--     WHERE e.value ->> 'formation' = 'ICM'
--       AND CASE WHEN e.value ? 'campus' THEN e.value ->> 'campus' ELSE u.campus END = 'gardanne');
--   (the `jsonb_typeof` guard is NOT optional: PostgreSQL does not order ANDed predicates, so only a CASE
--   protects jsonb_array_elements from a cursus that is not a list; the migration itself uses one.)
-- ONE TRANSACTION, IDEMPOTENT: a re-run finds no couple and writes nothing. It needs 247 (the grid).
-- ROLLBACK: restore from the backup taken before the deploy; the four spaces come back as new rows.

SET lock_timeout = '5s';

BEGIN;

DO $$
DECLARE
  c record;
  s record;
  n_users integer;
  n_poster integer;
  n_month_lost integer;
  n_pins_lost integer;
  n_reach_lost integer;
  n_rules integer;
  n_grants integer;
  n_subs integer;
  n_reach integer;
  n_links integer;
  n_pins integer;
  -- The four couples as one set: content is "lost" only when NO space outside this set keeps it.
  removed constant jsonb := '[{"formation":"ISMIN","campus":"saint-etienne"},{"formation":"ICM","campus":"gardanne"},{"formation":"FISA","campus":"gardanne"},{"formation":"PDIS","campus":"gardanne"}]';
BEGIN
  RAISE NOTICE 'migration 248: gating the four couples before any write';
  -- LOOP 1: every gate, no write. A couple already gone is skipped (idempotent).
  FOR c IN SELECT * FROM (VALUES
      ('ISMIN', 'saint-etienne'), ('ICM', 'gardanne'), ('FISA', 'gardanne'), ('PDIS', 'gardanne')
    ) AS t (formation, campus)
  LOOP
    CONTINUE WHEN NOT EXISTS (
      SELECT 1 FROM formation_campuses WHERE formation = c.formation AND campus = c.campus);

    SELECT id, "bdeAssociationId" AS governor INTO s
      FROM spaces WHERE formation = c.formation AND campus = c.campus FOR UPDATE;

    -- GATE 1: no account may still hold the couple (legacy rule OR the per-entry campus).
    SELECT count(*) INTO n_users FROM users u
      WHERE EXISTS (
        SELECT 1 FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(u.cursus) = 'array' THEN u.cursus ELSE '[]'::jsonb END) e(value)
         WHERE jsonb_typeof(e.value) = 'object'
           AND e.value ->> 'formation' = c.formation
           AND CASE WHEN e.value ? 'campus' THEN e.value ->> 'campus' ELSE u.campus END = c.campus);
    IF n_users > 0 THEN
      RAISE EXCEPTION '% account(s) still hold the couple %:%; switch them first (admin profile edit)',
        n_users, c.formation, c.campus;
    END IF;

    -- GATE 2: no content may lose its last space.
    SELECT count(*) INTO n_poster FROM poster_projects WHERE "spaceId" = s.id;
    SELECT count(*) INTO n_month_lost FROM calendar_month_project_spaces l
      WHERE l."spaceId" = s.id AND NOT EXISTS (
        SELECT 1 FROM calendar_month_project_spaces o JOIN spaces os ON os.id = o."spaceId"
         WHERE o."projectId" = l."projectId" AND o."spaceId" <> l."spaceId"
           AND NOT (removed @> jsonb_build_array(
                 jsonb_build_object('formation', os.formation, 'campus', os.campus))));
    SELECT count(*) INTO n_pins_lost FROM post_space_pins p
      WHERE p.space_id = s.id AND NOT EXISTS (
        SELECT 1 FROM post_space_pins o JOIN spaces os ON os.id = o.space_id
         WHERE o.post_id = p.post_id AND o.space_id <> p.space_id
           AND NOT (removed @> jsonb_build_array(
                 jsonb_build_object('formation', os.formation, 'campus', os.campus))));
    SELECT (SELECT count(*) FROM association_calendar_events
             WHERE CASE WHEN jsonb_typeof("reachSpaces") = 'array'
                        THEN "reachSpaces" @> jsonb_build_array(jsonb_build_object('formation', c.formation, 'campus', c.campus))
                         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements("reachSpaces") el
                              WHERE NOT (removed @> jsonb_build_array(
                                jsonb_build_object('formation', el ->> 'formation', 'campus', el ->> 'campus'))))
                        ELSE false END)
         + (SELECT count(*) FROM posts
             WHERE CASE WHEN jsonb_typeof("reachSpaces") = 'array'
                        THEN "reachSpaces" @> jsonb_build_array(jsonb_build_object('formation', c.formation, 'campus', c.campus))
                         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements("reachSpaces") el
                              WHERE NOT (removed @> jsonb_build_array(
                                jsonb_build_object('formation', el ->> 'formation', 'campus', el ->> 'campus'))))
                        ELSE false END)
      INTO n_reach_lost;
    IF n_poster + n_month_lost + n_pins_lost + n_reach_lost > 0 THEN
      RAISE EXCEPTION 'content would lose its last space on %:%: % poster map(s), % month project(s), % pin(s), % institution reach(es); move or delete it first',
        c.formation, c.campus, n_poster, n_month_lost, n_pins_lost, n_reach_lost;
    END IF;

  END LOOP;

  -- LOOP 2: the writes. Every gate above passed, so nothing below refuses for content or for an account.
  FOR c IN SELECT * FROM (VALUES
      ('ISMIN', 'saint-etienne'), ('ICM', 'gardanne'), ('FISA', 'gardanne'), ('PDIS', 'gardanne')
    ) AS t (formation, campus)
  LOOP
    CONTINUE WHEN NOT EXISTS (
      SELECT 1 FROM formation_campuses WHERE formation = c.formation AND campus = c.campus);
    RAISE NOTICE 'migration 248: removing couple %:%', c.formation, c.campus;

    SELECT id, "bdeAssociationId" AS governor INTO s
      FROM spaces WHERE formation = c.formation AND campus = c.campus FOR UPDATE;

    WITH d AS (
      DELETE FROM association_audiences WHERE formation = c.formation AND campus = c.campus
      RETURNING "associationId")
    INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
      SELECT NULL, 'migration-248', 'rule_deleted', c.formation, c.campus,
             jsonb_build_object('associationId', "associationId") FROM d;
    GET DIAGNOSTICS n_rules = ROW_COUNT;

    WITH d AS (
      DELETE FROM read_grants WHERE formation = c.formation AND campus = c.campus
      RETURNING user_id),
    j AS (
      INSERT INTO read_grant_journal (user_id, campus, formation, action, actor)
        SELECT user_id, c.campus, c.formation, 'revoke', 'migration-248' FROM d)
    INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
      SELECT NULL, 'migration-248', 'grant_revoked', c.formation, c.campus, '{}'::jsonb FROM d;
    GET DIAGNOSTICS n_grants = ROW_COUNT;

    WITH d AS (
      DELETE FROM agenda_subscriptions WHERE formation = c.formation AND campus = c.campus RETURNING id)
    SELECT count(*) INTO n_subs FROM d;
    IF n_subs > 0 THEN
      INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
        VALUES (NULL, 'migration-248', 'subscriptions_deleted', c.formation, c.campus,
                jsonb_build_object('count', n_subs));
    END IF;

    -- A reach that names this space AND another loses the entry (a reach made only of removed spaces was refused above).
    WITH u AS (
      UPDATE association_calendar_events SET "reachSpaces" = (
          SELECT jsonb_agg(el) FROM jsonb_array_elements("reachSpaces") el
           WHERE NOT (el ->> 'formation' = c.formation AND el ->> 'campus' = c.campus))
        WHERE CASE WHEN jsonb_typeof("reachSpaces") = 'array'
                   THEN "reachSpaces" @> jsonb_build_array(jsonb_build_object('formation', c.formation, 'campus', c.campus)) AND jsonb_array_length("reachSpaces") > 1
                   ELSE false END
        RETURNING id)
    SELECT count(*) INTO n_reach FROM u;
    IF n_reach > 0 THEN
      INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
        VALUES (NULL, 'migration-248', 'reach_cleaned', c.formation, c.campus,
                jsonb_build_object('table', 'association_calendar_events', 'count', n_reach));
    END IF;
    WITH u AS (
      UPDATE posts SET "reachSpaces" = (
          SELECT jsonb_agg(el) FROM jsonb_array_elements("reachSpaces") el
           WHERE NOT (el ->> 'formation' = c.formation AND el ->> 'campus' = c.campus))
        WHERE CASE WHEN jsonb_typeof("reachSpaces") = 'array'
                   THEN "reachSpaces" @> jsonb_build_array(jsonb_build_object('formation', c.formation, 'campus', c.campus)) AND jsonb_array_length("reachSpaces") > 1
                   ELSE false END
        RETURNING id)
    SELECT count(*) INTO n_reach FROM u;
    IF n_reach > 0 THEN
      INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
        VALUES (NULL, 'migration-248', 'reach_cleaned', c.formation, c.campus,
                jsonb_build_object('table', 'posts', 'count', n_reach));
    END IF;

    IF s.id IS NOT NULL THEN
      SELECT count(*) INTO n_links FROM calendar_month_project_spaces WHERE "spaceId" = s.id;
      SELECT count(*) INTO n_pins FROM post_space_pins WHERE space_id = s.id;
      IF n_links + n_pins > 0 THEN
        DELETE FROM calendar_month_project_spaces WHERE "spaceId" = s.id;
        DELETE FROM post_space_pins WHERE space_id = s.id;
        INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
          VALUES (NULL, 'migration-248', 'links_unlinked', c.formation, c.campus,
                  jsonb_build_object('monthLinks', n_links, 'pins', n_pins));
      END IF;
    ELSE
      n_links := 0;
      n_pins := 0;
    END IF;

    IF s.governor IS NOT NULL THEN
      UPDATE spaces SET "bdeAssociationId" = NULL WHERE id = s.id;
      INSERT INTO dependency_journal (subject_kind, subject_id, from_id, to_id, actor, source)
        VALUES ('space', s.id, s.governor, NULL, NULL, 'grid');
      INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
        VALUES (NULL, 'migration-248', 'governor_cleared', c.formation, c.campus,
                jsonb_build_object('associationId', s.governor));
    END IF;
    IF s.id IS NOT NULL THEN DELETE FROM spaces WHERE id = s.id; END IF;

    DELETE FROM formation_campuses WHERE formation = c.formation AND campus = c.campus;
    INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
      VALUES (NULL, 'migration-248', 'couple_detached', c.formation, c.campus,
              jsonb_build_object('rules', n_rules, 'grants', n_grants, 'governor', s.governor,
                                 'subscriptions', n_subs, 'monthLinks', n_links, 'pins', n_pins));
    RAISE NOTICE 'couple %:% removed: % rule(s), % grant(s), % subscription(s), % month link(s), % pin(s), governor %',
      c.formation, c.campus, n_rules, n_grants, n_subs, n_links, n_pins, COALESCE(s.governor::text, 'none');
  END LOOP;
END $$;

COMMIT;
