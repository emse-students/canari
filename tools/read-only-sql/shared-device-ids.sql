-- READ-ONLY. How many device ids are held by MORE THAN ONE account in `key_package`: the count that
-- must read 0 before the unique index on "deviceId" is written, because one duplicate makes the
-- index fail to build (docs/wiki/backlog.d/mls-key-package-pool-and-device-admission.md). Counts
-- only: no user and no device leaves the database.
--
-- Run on production (the lead, read-only), in a read-only transaction so a slip cannot write:
--   BEGIN TRANSACTION READ ONLY; \i shared-device-ids.sql; ROLLBACK;
SELECT count(*) AS shared_device_ids, COALESCE(sum(accounts), 0) AS accounts_holding_them
FROM (
  SELECT count(DISTINCT "userId") AS accounts
  FROM key_package
  GROUP BY "deviceId"
  HAVING count(DISTINCT "userId") > 1
) AS shared;
