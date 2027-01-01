-- READ-ONLY. How many of the KeyPackages the delivery service would SERVE right now list the
-- conversation-kind type 0xF1CA in their leaf capabilities (NEW format) and how many do not (OLD
-- format), per table: the reading taken BEFORE and AFTER `KEY_PACKAGE_KIND_FILTER_OPEN` flips
-- (docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md, "The flip sequence"). Counts only:
-- no user, no device, no package leaves the database.
--
--   one_time : `one_time_key_package`, the claimable pool (the filter passes over an `old` row)
--   fallback : `key_package`, the static last-resort row (an `old` one with nothing else is a typed 404)
--   verdict  : `new` lists the type, `old` lacks it, `unreadable` could not be walked (the server
--              serves it as is, and the zero of the census counts it as NOT zero)
--
-- "Served" is the claim's own predicate (`notAfter`, or the 84-day lifetime when it is null).
-- The walk is RFC 9420 sections 10 and 7.2, the twin of `readLeafExtensionTypes`
-- (apps/chat-delivery-service/src/utils/key-package-kind.ts):
--   version u16 || cipher_suite u16 || init_key<V> || encryption_key<V> || signature_key<V> ||
--   credential (type u16 = basic, identity<V>) || versions<V> || cipher_suites<V> || extensions<V>
-- and `<V>` is a 1- or 2-byte size prefix (a longer one reads as unreadable). The exact, per-row
-- census (`tools/key-package-kind-census`) reads the same fact in bun; the two must agree.
--
-- Run on production (the lead, read-only), in a read-only transaction so a slip cannot write:
--   BEGIN TRANSACTION READ ONLY; \i key-package-kind-served.sql; ROLLBACK;

WITH RECURSIVE served AS (
  SELECT 'one_time' AS kind, id::text AS rid, decode("keyPackage", 'base64') AS b
    FROM one_time_key_package
   WHERE COALESCE("notAfter", ("createdAt" AT TIME ZONE 'UTC') + interval '84 days') > now()
  UNION ALL
  SELECT 'fallback', id::text, decode("keyPackage", 'base64')
    FROM key_package
   WHERE COALESCE("notAfter", ("createdAt" AT TIME ZONE 'UTC') + interval '84 days') > now()
),
-- One row per opaque<V> field: k = 0 init_key, 1 encryption_key, 2 signature_key, 3 identity,
-- 4 versions, 5 cipher_suites, 6 extensions. s = first content byte, e = end (NULL = cannot walk).
walk(kind, rid, b, k, s, e) AS (
  SELECT kind, rid, b, 0, h.s, CASE WHEN h.l IS NOT NULL AND h.s + h.l <= length(b) THEN h.s + h.l END
    FROM served
   CROSS JOIN LATERAL (SELECT CASE WHEN 4 < length(b) THEN get_byte(b, 4) END AS fb,
                              CASE WHEN 5 < length(b) THEN get_byte(b, 5) END AS sb) bb
   CROSS JOIN LATERAL (SELECT CASE bb.fb >> 6 WHEN 0 THEN 5 WHEN 1 THEN 6 END AS s,
                              CASE bb.fb >> 6 WHEN 0 THEN bb.fb & 63 WHEN 1 THEN ((bb.fb & 63) << 8) | bb.sb END AS l) h
  UNION ALL
  SELECT w.kind, w.rid, w.b, w.k + 1, h.s,
         CASE WHEN h.l IS NOT NULL AND h.s + h.l <= length(w.b) THEN h.s + h.l END
    FROM walk w
   CROSS JOIN LATERAL (SELECT w.e + CASE WHEN w.k = 2 THEN 2 ELSE 0 END AS p) np   -- skip the credential type
   CROSS JOIN LATERAL (SELECT CASE WHEN np.p < length(w.b) THEN get_byte(w.b, np.p) END AS fb,
                              CASE WHEN np.p + 1 < length(w.b) THEN get_byte(w.b, np.p + 1) END AS sb) bb
   CROSS JOIN LATERAL (SELECT CASE bb.fb >> 6 WHEN 0 THEN np.p + 1 WHEN 1 THEN np.p + 2 END AS s,
                              CASE bb.fb >> 6 WHEN 0 THEN bb.fb & 63 WHEN 1 THEN ((bb.fb & 63) << 8) | bb.sb END AS l) h
   WHERE w.k < 6 AND w.e IS NOT NULL
),
verdicts AS (
  SELECT x.kind, x.rid,
         CASE
           WHEN ext.e IS NULL OR sig.e IS NULL
             OR sig.e + 1 >= length(x.b)
             OR get_byte(x.b, sig.e) <> 0 OR get_byte(x.b, sig.e + 1) <> 1      -- not a basic credential
             OR (ext.e - ext.s) % 2 <> 0 THEN 'unreadable'
           WHEN EXISTS (
                  SELECT 1 FROM generate_series(0, (ext.e - ext.s) / 2 - 1) i
                   WHERE get_byte(x.b, ext.s + 2 * i) = 241 AND get_byte(x.b, ext.s + 2 * i + 1) = 202
                ) THEN 'new'
           ELSE 'old'
         END AS verdict
    FROM served x
    LEFT JOIN walk sig ON sig.kind = x.kind AND sig.rid = x.rid AND sig.k = 2
    LEFT JOIN walk ext ON ext.kind = x.kind AND ext.rid = x.rid AND ext.k = 6
)
SELECT kind, verdict, COUNT(*) AS served
  FROM verdicts
 GROUP BY kind, verdict
 ORDER BY kind, verdict;
