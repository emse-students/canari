-- canari:hold-for-owner - DROPs: `association_categories`, `associations."categoryId"`, `association_logo_url_rewrites`.
--
-- Migration 264: three objects of the final schema that no code reads or writes any more (found by
-- `bun tools/migration-baseline/churn.mjs`, backlog `held-migrations-and-dead-schema`).
--
-- 1. `associations."categoryId"` and `association_categories` (migration 021). Migration 147 (2026-11-08)
--    replaced the platform's one global category by each map's own zones (docs/wiki/carte-vie-asso.md);
--    the entity, the services and the DTOs stopped naming both, and the GET shim for builds older than
--    147 (`GET /api/associations/categories`) was REMOVED on 2026-12-23. `prod-released` (`v1.12.4`) maps
--    neither, so no statement of the serving image names them. WHAT IS DESTROYED: five seeded category
--    rows (label, slug, order - already copied into every map's `poster_zones` by 147) and one loose uuid
--    per association (no foreign key, 021); the index on each goes with its column or table.
-- 2. `association_logo_url_rewrites` (migration 106, 2026-10-23): the audit copy of ONE repair (a logo URL
--    outside the allowlist rewritten or cleared once, with its old value). Nothing reads it; the repair is
--    two months old and replays nothing. WHAT IS DESTROYED: that evidence. READ IT FIRST if it matters:
--      SELECT count(*) FROM association_logo_url_rewrites;
--    and keep a copy aside when it is not zero and anyone may still ask what a cleared logo was.
--
-- ROLLBACK FLOOR, FOR GOOD. No image older than migration 147's release (`v1.12.4` is the floor in
-- practice) may serve after this has run: it INSERTs and SELECTs `categoryId`. ROLLBACK NOTE, the shapes
-- come back with migration 021's two statements (the category rows do not: 147 holds their copy in
-- `poster_zones`) and migration 106's CREATE TABLE; the deploy takes a backup right before a held migration.
--
-- LOCKS. ACCESS EXCLUSIVE on `associations` for a catalogue change alone (a dropped column is only marked
-- dropped - no scan, no rewrite), released at COMMIT; the migration gives up after 5 s rather than queue
-- every association read behind it. The two tables are not read by anything. IDEMPOTENT: `IF EXISTS` on
-- every statement. No CASCADE: a view, constraint or dependent that appeared should stop this file loudly.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE associations DROP COLUMN IF EXISTS "categoryId";

DROP TABLE IF EXISTS association_categories;

DROP TABLE IF EXISTS association_logo_url_rewrites;

COMMIT;
