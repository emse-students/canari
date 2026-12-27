-- canari:hold-for-owner - rewrites the `cursus` of every account that has one (owner, 2026-12-24).
-- Migration 053: every cursus entry carries its own campus (D6 amended, owner decisions of 2026-12-24).
--
-- A person may hold SEVERAL formation x campus couples (ISMIN Gardanne AND ICM Saint-Etienne: a change
-- of campus or formation mid-schooling), so a cursus entry is `{formation, promo, campus}` and a reader's
-- spaces are the set of those couples (`spaces/reader-spaces.ts`). Until now every entry implicitly took
-- `users.campus`; this file makes that explicit, once, for the rows already stored.
--
-- WHAT IT WRITES: for every account with a `campus` and a cursus list, each entry WITHOUT a `campus` key
-- gets the account's `users.campus`; entries already carrying one, the order of the list and every other
-- key are kept. `users.campus` itself is untouched: it stays the person's HOME campus (staff campus-wide
-- agenda, display). An account with no campus keeps entries without one (they open no space, and the
-- reader logs it). A sign-in re-copies the cursus from MiConnect and the parser fills a missing entry
-- campus from the claim's `campus`, so a stored row stays in this shape.
--
-- WHY HELD: it rewrites `users.cursus`, which every sign-in and every space reader reads. Read-only count:
--   SELECT count(*) FROM users WHERE campus IS NOT NULL
--     AND CASE WHEN jsonb_typeof(cursus) = 'array'
--              THEN EXISTS (SELECT 1 FROM jsonb_array_elements(cursus) e WHERE NOT (e ? 'campus'))
--              ELSE false END;
-- IDEMPOTENT: a re-run finds no entry lacking a campus. ROLLBACK: an older image ignores the extra key.

SET lock_timeout = '5s';

BEGIN;

UPDATE users u SET cursus = (
    SELECT jsonb_agg(
             CASE WHEN jsonb_typeof(t.e) = 'object' AND NOT (t.e ? 'campus')
                  THEN t.e || jsonb_build_object('campus', u.campus) ELSE t.e END
             ORDER BY t.i)
      FROM jsonb_array_elements(u.cursus) WITH ORDINALITY AS t(e, i))
  WHERE u.campus IS NOT NULL
    -- One CASE, not `AND`s: PostgreSQL does not promise the order of ANDed predicates, and
    -- jsonb_array_elements raises on a cursus that is not a list (an object, a scalar).
    AND CASE WHEN jsonb_typeof(u.cursus) = 'array'
             THEN EXISTS (SELECT 1 FROM jsonb_array_elements(u.cursus) AS x(e)
                           WHERE jsonb_typeof(x.e) = 'object' AND NOT (x.e ? 'campus'))
             ELSE false END;

COMMIT;
