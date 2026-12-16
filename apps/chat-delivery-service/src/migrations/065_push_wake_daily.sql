-- Migration 065: the wake counters, split by the device's app version band and notification state
-- (owner, 2026-12-16: "on est sur que ce ne sont pas de vieux appareils ?";
-- docs/wiki/backlog.d/push-payloads-content-free-push.md, G6; docs/wiki/services/chat-delivery.md).
--
-- WHY A SECOND TABLE and not two more columns of `push_delivery_daily`: that table's primary key is
-- the conflict target of every release's upsert, so widening it would make a release that predates
-- this one fail every count during a deploy or a rollback. A new table is additive and rollback-safe.
--
-- `push_wake_daily`: per UTC day, the `kind` that counted (`message`, `social`, ... for a `woken`
-- send; `wake_fetch` for the answer of `GET /mls/push/wake`), `platform`, `outcome` (`woken`,
-- `served`, `served_again`, `gone`), the wake's `code`, the device's `app_version` band
-- (major.minor of `key_package."deviceAppVersion"`, `unknown` when none) and `notification_state`
-- (`key_package."notificationState"`, `unknown` when none), a COUNT. Both sides read the same two
-- dimensions from the same device's key_package row, so they join on identical keys. Aggregate
-- only: no account, no device, no content (a handful of rows a day), so not personal data.
--
-- The bigint default is the string '0' because that is what TypeORM emits for the entity's `default: 0`
-- (a dump shows `'0'::bigint`); `DEFAULT 0` dumps differently and the baseline check refuses it.
-- ADDITIVE ONLY: a new table. DOWN (manual, loses only counters): DROP TABLE IF EXISTS "push_wake_daily";
SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "push_wake_daily" (
    "day"                date NOT NULL,
    "kind"               varchar(16) NOT NULL,
    "platform"           varchar(16) NOT NULL,
    "outcome"            varchar(16) NOT NULL,
    "code"               varchar(96) NOT NULL DEFAULT '',
    "app_version"        varchar(16) NOT NULL DEFAULT 'unknown',
    "notification_state" varchar(16) NOT NULL DEFAULT 'unknown',
    "count"              bigint NOT NULL DEFAULT '0',
    -- The name TypeORM derives for this composite key (the entity carries no explicit name), so a
    -- baseline built from the entities and one built from this file agree.
    CONSTRAINT "PK_5126d301c8013dffeb10c3f6093" PRIMARY KEY
        ("day", "kind", "platform", "outcome", "code", "app_version", "notification_state")
);
