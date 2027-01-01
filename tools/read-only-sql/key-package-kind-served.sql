-- READ-ONLY. How many of the KeyPackages the delivery service would SERVE right now list the
-- conversation-kind type 0xF1CA in their leaf capabilities (NEW format) and how many do not (OLD
-- format), per table: the reading taken BEFORE and AFTER any change to the conversation-kind filter
-- (KEY_PACKAGE_KIND_FILTER; docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md, "The flip
-- sequence"). Counts only: no user, no device, no package leaves the database.
--
--   one_time : `one_time_key_package`, the claimable pool
--   fallback : `key_package`, the static last-resort row
--   verdict  : `new` lists the type, `old` lacks it, `unreadable` could not be walked or decoded
--              (the server serves it as is; the census's zero counts it as NOT zero)
--   device   : registered devices under the filter, `kept`, `kept_by_one_time_only` or `old_only`
--              (no id leaves the database)
--
-- "Served" APPROXIMATES the claim: the package's own date has not elapsed (`notAfter`, or the
-- 84-day lifetime when it is null), its device is not actively revoked (a revoked device is filtered
-- out of the device list), and a fallback row is at most 90 days old (`RETENTION_WINDOW_MS`, the
-- window `getUserDevices` applies to the registered device). The real claim also judges a device's
-- one-time rows AFTER its static row, and the filter passes a one-time row over only when the static
-- one is not servable, so these counts bound what is served, they do not replay the claim.
-- The walk is RFC 9420 sections 10 and 7.2, the twin of `readLeafExtensionTypes`
-- (apps/chat-delivery-service/src/utils/key-package-kind.ts):
--   version u16 || cipher_suite u16 || init_key<V> || encryption_key<V> || signature_key<V> ||
--   credential (type u16 = basic, identity<V>) || versions<V> || cipher_suites<V> || extensions<V>
-- and `<V>` is a 1-, 2- or 4-byte size prefix like `readMlsVarint` (prefix 11 reads as unreadable).
-- A row that is not valid base64 is counted `unreadable` instead of aborting the query.
-- The per-row census (`tools/key-package-kind-census`) reads the same fact in bun; the two should
-- agree up to the approximation above.
--
-- Run on production (the lead, read-only), in a read-only transaction so a slip cannot write:
--   BEGIN TRANSACTION READ ONLY; \i key-package-kind-served.sql; ROLLBACK;

WITH RECURSIVE served AS (
  SELECT 'one_time' AS kind, o.id::text AS rid, o."userId" AS uid, o."deviceId" AS did,
         CASE WHEN o."keyPackage" ~ '^[A-Za-z0-9+/]*={0,2}$' AND length(o."keyPackage") % 4 = 0
              THEN decode(o."keyPackage", 'base64') END AS b
    FROM one_time_key_package o
   WHERE COALESCE(o."notAfter", (o."createdAt" AT TIME ZONE 'UTC') + interval '84 days') > now()
     AND NOT EXISTS (SELECT 1 FROM revoked_device r
                      WHERE r."userId" = o."userId" AND r."deviceId" = o."deviceId"
                        AND r."revokedAt" > now() - interval '10 years')
  UNION ALL
  SELECT 'fallback', k.id::text, k."userId", k."deviceId",
         CASE WHEN k."keyPackage" ~ '^[A-Za-z0-9+/]*={0,2}$' AND length(k."keyPackage") % 4 = 0
              THEN decode(k."keyPackage", 'base64') END
    FROM key_package k
   WHERE COALESCE(k."notAfter", (k."createdAt" AT TIME ZONE 'UTC') + interval '84 days') > now()
     AND k."createdAt" >= now() - interval '90 days'
     AND NOT EXISTS (SELECT 1 FROM revoked_device r
                      WHERE r."userId" = k."userId" AND r."deviceId" = k."deviceId"
                        AND r."revokedAt" > now() - interval '10 years')
),
-- One row per opaque<V> field: k = 0 init_key, 1 encryption_key, 2 signature_key, 3 identity,
-- 4 versions, 5 cipher_suites, 6 extensions. s = first content byte, e = end (NULL = cannot walk).
walk(kind, rid, b, k, s, e) AS (
  SELECT kind, rid, b, 0, h.s, CASE WHEN h.l IS NOT NULL AND h.s + h.l <= length(b) THEN h.s + h.l END
    FROM served
   CROSS JOIN LATERAL (SELECT 4 AS p) np
   CROSS JOIN LATERAL (SELECT CASE WHEN np.p < length(b) THEN get_byte(b, np.p) END AS fb,
                              CASE WHEN np.p + 1 < length(b) THEN get_byte(b, np.p + 1) END AS b1,
                              CASE WHEN np.p + 2 < length(b) THEN get_byte(b, np.p + 2) END AS b2,
                              CASE WHEN np.p + 3 < length(b) THEN get_byte(b, np.p + 3) END AS b3) bb
   CROSS JOIN LATERAL (SELECT CASE bb.fb >> 6 WHEN 0 THEN np.p + 1 WHEN 1 THEN np.p + 2 WHEN 2 THEN np.p + 4 END AS s,
                              CASE bb.fb >> 6 WHEN 0 THEN bb.fb & 63
                                              WHEN 1 THEN ((bb.fb & 63) << 8) | bb.b1
                                              WHEN 2 THEN ((bb.fb & 63) << 24) | (bb.b1 << 16) | (bb.b2 << 8) | bb.b3 END AS l) h
  UNION ALL
  SELECT w.kind, w.rid, w.b, w.k + 1, h.s,
         CASE WHEN h.l IS NOT NULL AND h.s + h.l <= length(w.b) THEN h.s + h.l END
    FROM walk w
   CROSS JOIN LATERAL (SELECT w.e + CASE WHEN w.k = 2 THEN 2 ELSE 0 END AS p) np   -- skip the credential type
   CROSS JOIN LATERAL (SELECT CASE WHEN np.p < length(w.b) THEN get_byte(w.b, np.p) END AS fb,
                              CASE WHEN np.p + 1 < length(w.b) THEN get_byte(w.b, np.p + 1) END AS b1,
                              CASE WHEN np.p + 2 < length(w.b) THEN get_byte(w.b, np.p + 2) END AS b2,
                              CASE WHEN np.p + 3 < length(w.b) THEN get_byte(w.b, np.p + 3) END AS b3) bb
   CROSS JOIN LATERAL (SELECT CASE bb.fb >> 6 WHEN 0 THEN np.p + 1 WHEN 1 THEN np.p + 2 WHEN 2 THEN np.p + 4 END AS s,
                              CASE bb.fb >> 6 WHEN 0 THEN bb.fb & 63
                                              WHEN 1 THEN ((bb.fb & 63) << 8) | bb.b1
                                              WHEN 2 THEN ((bb.fb & 63) << 24) | (bb.b1 << 16) | (bb.b2 << 8) | bb.b3 END AS l) h
   WHERE w.k < 6 AND w.e IS NOT NULL
),
verdicts AS (
  SELECT x.kind, x.rid, x.uid, x.did,
         CASE
           WHEN x.b IS NULL OR ext.e IS NULL OR sig.e IS NULL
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
),
-- One row per registered device the bulk claim lists (a fallback row of the last 90 days, not
-- revoked), by what KEY_PACKAGE_KIND_FILTER=1 leaves it:
--   kept                  : its static row is served and not `old`, so it stays listed
--   kept_by_one_time_only : only a one-time row is not `old`; it drops once that pool is claimed out
--   old_only              : served packages, all `old`; dropped from every DM and group creation
-- `old_only` IS A LOWER BOUND of what the switch drops, until the device reconnects: add the
-- `kept_by_one_time_only` devices as their pools drain. The claim also gives up after 50 `old`
-- one-time rows (MAX_LEGACY_PACKAGES_PASSED_OVER, devices.controller.ts), so a device whose first
-- usable new package sits behind 50 old ones is counted here as kept by one-time rows and is dropped
-- already.
devices AS (
  SELECT k."userId" AS uid, k."deviceId" AS did,
         bool_or(v.kind = 'fallback' AND v.verdict <> 'old') AS static_keeps,
         bool_or(v.kind = 'one_time' AND v.verdict <> 'old') AS one_time_keeps,
         COUNT(v.verdict) AS rows
    FROM key_package k
    LEFT JOIN verdicts v ON v.uid = k."userId" AND v.did = k."deviceId"
   WHERE k."createdAt" >= now() - interval '90 days'
     AND NOT EXISTS (SELECT 1 FROM revoked_device r
                      WHERE r."userId" = k."userId" AND r."deviceId" = k."deviceId"
                        AND r."revokedAt" > now() - interval '10 years')
   GROUP BY k."userId", k."deviceId"
)
SELECT kind, verdict, COUNT(*) AS served
  FROM verdicts
 GROUP BY kind, verdict
UNION ALL
SELECT 'device',
       CASE WHEN static_keeps THEN 'kept'
            WHEN one_time_keeps THEN 'kept_by_one_time_only'
            ELSE 'old_only' END,
       COUNT(*)
  FROM devices
 WHERE rows > 0
 GROUP BY 1, 2
 ORDER BY kind, verdict;
