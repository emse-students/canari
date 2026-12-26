-- READ-ONLY. The KeyPackages the delivery service would SERVE right now, one per line as
-- `<kind><TAB><base64>`, to be piped into census.mjs, which counts and prints counts only.
-- A package is served while its own date has not elapsed: the same predicate as the claim
-- (`usableOneTimePackage`, one-time rows) and `lastResortDeadline` (fallbacks), 84-day lifetime.
--
-- Run it with the transaction below (read-only, so a slip cannot write), tuples only, unaligned,
-- tab-separated:
--   psql -At -F "$(printf '\t')" -f served-packages.sql | bun census.mjs
-- The output holds public key packages (their credentials name a user): keep it in the pipe, never
-- in a file, a log or a chat.

BEGIN TRANSACTION READ ONLY;

SELECT 'one_time', "keyPackage"
  FROM one_time_key_package
 WHERE COALESCE("notAfter", ("createdAt" AT TIME ZONE 'UTC') + interval '84 days') > now();

SELECT 'fallback', "keyPackage"
  FROM key_package
 WHERE COALESCE("notAfter", ("createdAt" AT TIME ZONE 'UTC') + interval '84 days') > now();

ROLLBACK;
