-- READ-ONLY. The indexes no query has scanned since the statistics were last reset.
--
-- The churn tool of the migration baseline does not look at indexes
-- (docs/wiki/backlog.d/held-migrations-and-dead-schema.md). An index on this list is a CANDIDATE,
-- never a verdict: the counters mean nothing unless they span a whole release cycle (see
-- counting_since; NULL means never reset), and a rare job (a monthly sweep, an erasure) may be its
-- only reader. Indexes that enforce a constraint (primary key, unique, exclusion) are left out:
-- they work without ever being scanned. A replica has its own counters.
--
-- Run inside a read-only transaction so a slip cannot write:
--   BEGIN TRANSACTION READ ONLY; \i unused-indexes.sql; ROLLBACK;

SELECT stats_reset AS counting_since FROM pg_stat_database WHERE datname = current_database();

SELECT
  s.relname AS table_name,
  s.indexrelname AS index_name,
  pg_size_pretty(pg_relation_size(s.indexrelid)) AS size
FROM pg_stat_user_indexes s
JOIN pg_index i ON i.indexrelid = s.indexrelid
WHERE s.schemaname = 'public'
  AND s.idx_scan = 0
  AND NOT i.indisunique
  AND NOT i.indisexclusion
ORDER BY pg_relation_size(s.indexrelid) DESC, s.relname, s.indexrelname;
