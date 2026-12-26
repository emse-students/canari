-- READ-ONLY. The KeyPackages the delivery service would SERVE right now, one per line as
-- `<kind><TAB><base64>`, each kind followed by a TRAILER `#count<TAB><kind><TAB><N>` computed by the
-- database itself, piped into census.mjs (counts only). The trailer is what proves the stream was
-- complete: census.mjs requires one per kind and matches it against the rows it parsed, so a
-- statement that failed half way can never read as a zero. See README.md for the exact command.
-- A package is served while its own date has not elapsed: the same predicate as the claim
-- (`usableOneTimePackage`, one-time rows) and `lastResortDeadline` (fallbacks), 84-day lifetime.
-- The output holds public key packages (their credentials name a user): keep it in the pipe, never
-- in a file, a log or a chat.

BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT 'one_time', "keyPackage"
  FROM one_time_key_package
 WHERE COALESCE("notAfter", ("createdAt" AT TIME ZONE 'UTC') + interval '84 days') > now();
SELECT '#count', 'one_time', count(*)
  FROM one_time_key_package
 WHERE COALESCE("notAfter", ("createdAt" AT TIME ZONE 'UTC') + interval '84 days') > now();

SELECT 'fallback', "keyPackage"
  FROM key_package
 WHERE COALESCE("notAfter", ("createdAt" AT TIME ZONE 'UTC') + interval '84 days') > now();
SELECT '#count', 'fallback', count(*)
  FROM key_package
 WHERE COALESCE("notAfter", ("createdAt" AT TIME ZONE 'UTC') + interval '84 days') > now();

ROLLBACK;
