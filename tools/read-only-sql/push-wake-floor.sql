-- READ-ONLY. The three production readings that gate the retirement of the FULL push path
-- (docs/wiki/protocols/content-free-push.md section 8.1; backlog entries "WP-W7" and "G6").
-- Counts only: no account, no device, no content.
--
-- 1. TOKENS: the installs alive in the last 30 days that cannot take an envelope wake
--    (`wakeVersion < 2`), per platform. FEW = under 2 % of the rows, or under 10 rows, whichever is
--    larger, on EACH platform. An android install below the 1.12.0 floor is stored at 0 since
--    WP-W3c step 1, so this one count covers both the old "1" and the "0" rows.
-- 2. SENDS: per UTC day and platform, the share of provider-accepted pushes that left in FULL
--    (accepted minus woken, over the three kinds a wake can replace: MLS frames, `sendPushToUser`
--    pushes, the welcome nudge; rings, ring ends and mail checks never wake and are left out).
--    Needs under 2 % on each of 7 consecutive COMPLETED days (today is partial, not counted).
--    This replaces the log grep of `mode=full`: the counters survive a deploy, the logs do not.
-- 3. G6: the unfetched share of visible MLS wakes on android, `foreground` taken out of the
--    unfetched (the app was in front, the frame came over the socket, nothing was fetched).
--
-- Run on production (the lead, read-only), inside a read-only transaction so a slip cannot write:
--   BEGIN TRANSACTION READ ONLY; \i push-wake-floor.sql; ROLLBACK;

-- 1. TOKENS
SELECT platform,
       COUNT(*)                                          AS alive_30d,
       COUNT(*) FILTER (WHERE "wakeVersion" < 2)         AS below_version_2,
       ROUND(100.0 * COUNT(*) FILTER (WHERE "wakeVersion" < 2) / NULLIF(COUNT(*), 0), 2) AS below_pct,
       (COUNT(*) FILTER (WHERE "wakeVersion" < 2)
          <= GREATEST(10, CEIL(0.02 * COUNT(*))))        AS few
  FROM push_token
 WHERE "updatedAt" >= now() - interval '30 days'
   AND platform IN ('android', 'ios')
 GROUP BY platform
 ORDER BY platform;

-- 2. SENDS
SELECT day, platform,
       SUM(count) FILTER (WHERE outcome = 'accepted')                                  AS accepted,
       SUM(count) FILTER (WHERE outcome = 'woken')                                     AS woken,
       SUM(count) FILTER (WHERE outcome = 'accepted')
         - COALESCE(SUM(count) FILTER (WHERE outcome = 'woken'), 0)                    AS full_sends,
       ROUND(100.0 * (SUM(count) FILTER (WHERE outcome = 'accepted')
         - COALESCE(SUM(count) FILTER (WHERE outcome = 'woken'), 0))
         / NULLIF(SUM(count) FILTER (WHERE outcome = 'accepted'), 0), 2)               AS full_pct
  FROM push_delivery_daily
 WHERE kind IN ('message', 'social', 'welcome_request')
   AND platform IN ('android', 'ios')
   AND day >= (now() AT TIME ZONE 'UTC')::date - 8
 GROUP BY day, platform
 ORDER BY day DESC, platform;

-- 3. G6 (android; read iOS apart, by notification state, in push_wake_daily)
SELECT day,
       SUM(count) FILTER (WHERE kind = 'message' AND outcome = 'woken')      AS woken,
       SUM(count) FILTER (WHERE kind = 'wake_fetch' AND outcome = 'served')  AS served,
       SUM(count) FILTER (WHERE kind = 'wake_device' AND outcome = 'foreground') AS foreground,
       ROUND(100.0 * (SUM(count) FILTER (WHERE kind = 'message' AND outcome = 'woken')
         - COALESCE(SUM(count) FILTER (WHERE kind = 'wake_fetch' AND outcome = 'served'), 0)
         - COALESCE(SUM(count) FILTER (WHERE kind = 'wake_device' AND outcome = 'foreground'), 0))
         / NULLIF(SUM(count) FILTER (WHERE kind = 'message' AND outcome = 'woken'), 0), 2) AS unfetched_pct
  FROM push_delivery_daily
 WHERE platform = 'android' AND code = 'message/visible'
   AND day >= (now() AT TIME ZONE 'UTC')::date - 8
 GROUP BY day
 ORDER BY day DESC;
