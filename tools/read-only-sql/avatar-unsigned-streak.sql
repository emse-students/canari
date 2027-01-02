-- READ-ONLY. The gate of phase 2 of the signed avatar URL: the last 14 UTC days of avatar requests
-- by who asked, the unsigned-via-nginx ratio, and the current streak of consecutive days under 1 %
-- (docs/wiki/backlog.d/avatars-and-media-credentials.md, "The measurement that lifts the gate").
--
-- Source: `avatar_access_daily` (core migration 052), each core-service process adding its in-memory
-- tally every minute and at shutdown. A crash loses at most one minute of one replica: the counts
-- are a floor by that much, never a ratio's worth. It only sees requests that reach core (the apps
-- domain's edge answers a cached entry without asking), so it is a floor on that side too.
--
-- THE STREAK counts COMPLETED UTC days, newest first (today is shown, partial, and never counted).
-- A day passes when it has requests, ratio < 1 % AND zero via=direct; a day with no row is NO DATA
-- and breaks the streak (an unmeasured day is not a clean one). Gate: streak >= 7.
--
-- With AVATAR_REFUSE_UNSIGNED=1 a refused unsigned request is still counted `unsigned`, so these
-- numbers then read the residue being refused.
--
-- `via=direct` must be ZERO: a service calling core without `x-internal-secret`, which no client
-- upgrade fixes. A non-zero day is flagged DIRECT and fails the day.
--
-- Run on production (the lead, read-only), inside a read-only transaction so a slip cannot write:
--   BEGIN TRANSACTION READ ONLY; \i avatar-unsigned-streak.sql; ROLLBACK;

WITH days AS (
  SELECT d::date AS day
  FROM generate_series(
    (now() AT TIME ZONE 'UTC')::date - 13,
    (now() AT TIME ZONE 'UTC')::date,
    interval '1 day'
  ) AS d
),
per_day AS (
  SELECT
    days.day,
    COALESCE(SUM(a.count), 0)::bigint AS total,
    COALESCE(SUM(a.count) FILTER (WHERE a.access = 'unsigned' AND a.via = 'nginx'), 0)::bigint
      AS unsigned_nginx,
    COALESCE(SUM(a.count) FILTER (WHERE a.access = 'unsigned' AND a.via = 'direct'), 0)::bigint
      AS unsigned_direct,
    COALESCE(SUM(a.count) FILTER (WHERE a.access = 'unsigned' AND a.via = 'nginx'
                                   AND a.origin = 'native'), 0)::bigint AS nginx_native,
    COALESCE(SUM(a.count) FILTER (WHERE a.access = 'unsigned' AND a.via = 'nginx'
                                   AND a.origin = 'web'), 0)::bigint AS nginx_web,
    COALESCE(SUM(a.count) FILTER (WHERE a.access = 'unsigned' AND a.via = 'nginx'
                                   AND a.origin = 'none'), 0)::bigint AS nginx_none
  FROM days
  LEFT JOIN avatar_access_daily a ON a.day = days.day
  GROUP BY days.day
),
judged AS (
  SELECT
    *,
    day < (now() AT TIME ZONE 'UTC')::date AS completed,
    CASE WHEN total = 0 THEN NULL
         ELSE round(100.0 * unsigned_nginx / total, 3) END AS unsigned_nginx_pct,
    CASE
      WHEN total = 0 THEN 'NO DATA'
      WHEN unsigned_direct > 0 THEN 'DIRECT'
      WHEN unsigned_nginx * 100 >= total THEN 'OVER 1%'
      ELSE 'ok'
    END AS verdict
  FROM per_day
),
streak AS (
  -- Completed days newest first; the streak ends at the first day that is not 'ok'.
  SELECT COUNT(*) AS days_in_a_row
  FROM (
    SELECT verdict,
           COUNT(*) FILTER (WHERE verdict <> 'ok') OVER (ORDER BY day DESC) AS broken
    FROM judged
    WHERE completed
  ) c
  WHERE verdict = 'ok' AND broken = 0
)
SELECT
  j.day,
  CASE WHEN j.completed THEN '' ELSE 'partial' END AS note,
  j.total,
  j.unsigned_nginx,
  j.unsigned_nginx_pct,
  j.nginx_native,
  j.nginx_web,
  j.nginx_none,
  j.unsigned_direct,
  j.verdict,
  s.days_in_a_row AS streak_days,
  (s.days_in_a_row >= 7) AS gate_open
FROM judged j
CROSS JOIN streak s
ORDER BY j.day DESC;
