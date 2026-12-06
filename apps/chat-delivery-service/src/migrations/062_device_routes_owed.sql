-- Migration 062: the Redis routes a device purge still owes (2026-12-06, review of #4486).
--
-- A device purge (a PIN reset, a ban, the stale-device GC, the owner's device delete) deletes the
-- device's rows in one transaction; its routes in `group:members:<g>`, the Redis sets the gateway
-- delivers on, can only go after that commit. A Redis failure in between left them for good: the
-- client of a PIN reset settles a 5xx by the attempt's fate and never asks again, and the rows that
-- named the groups are gone. Each purge now writes one row here IN ITS OWN TRANSACTION, and the row
-- is deleted only once the routes are really dropped - by the caller right after the commit, by the
-- PIN reset's fence, or by the hourly stale-device GC (`DeviceRoutesOwed`,
-- docs/wiki/frontend/modules/auth.md). Durable state, never a clock.
--
-- Additive: a new table and its index, nothing else touched. Idempotent: IF NOT EXISTS. Reversible:
-- `DROP TABLE device_routes_owed` (a failed drop is then lost again, as before).
SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS device_routes_owed (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId" varchar(255) NOT NULL,
  -- NULL: every route of the account.
  "deviceId" varchar(255),
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

-- The PIN reset's fence drains the account's rows.
CREATE INDEX IF NOT EXISTS "IDX_device_routes_owed_user" ON device_routes_owed ("userId");

COMMIT;
