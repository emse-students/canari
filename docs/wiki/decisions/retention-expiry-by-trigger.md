# Decision (lead, 2026-12-29, reversible): a sweep's expiry is stamped by a database trigger

Charter principles 1 (your messages are yours), 2 (the essential is never lost) and 7 (simplicity),
[principes](../../principes.md). Follows the owner's rule of 2026-11-14 that every retention duration is an
admin setting, rendered by the privacy policy, and that **a lowered duration applies to new content only**
([retention-settings](../retention-settings.md)).

## The question

Four durations were already settings because each is STAMPED on the item at creation. The rest are
SWEEPS ("now minus N"), so a setting read by the sweep would move every stored row. Stamping at every
insert site was the obvious fix and the wrong one: `post_notifications` alone is written from more than a
dozen places, and one forgotten site is a row that never expires.

## The decision

- **One `"expiresAt"` column per swept table**, filled by a `BEFORE INSERT` trigger that reads the
  matching `platform_config` column. The stamp is made where every writer passes, so no application code
  names it (`insert: false` on the entity).
- **The sweep reads `"expiresAt"` only**: no duration, no `"createdAt"`. A changed setting therefore
  moves no row already stored, structurally, not by promise.
- **A row with no usable setting fails the insert.** The `platform_config` row absent, the column NULL or
  below 1: the trigger RAISES, naming the setting. A row that never expires is the defect, so the loud
  answer is a failed insert (the write is atomic, a retry is safe). The column is then NOT NULL as the
  second line of defence.
- **Old rows are backfilled with the OLD constant**, never the current setting
  (`createdAt + 365 / 30 / 90 days`), so no row changes the day it would have been deleted.
- **Two migrations, so the trigger is replayable locally.** Social 262 is schema-only (nullable column,
  index, functions, triggers) and replays on a developer's database (`migration-class.mjs` learned
  `CREATE OR REPLACE FUNCTION ... RETURNS trigger`, `DROP TRIGGER IF EXISTS`, `CREATE TRIGGER ... BEFORE
  INSERT`); social 263 is the backfill plus `SET NOT NULL`, held for the owner. The trigger bodies
  hold no dynamic `EXECUTE`, which the hold judge would hold.
- **Core 057** adds the three `platform_config` columns (default = the old constant, CHECK = bounds).

## First slice (this change): social-service, three tables

| Setting (admin key) | Default | Bounds | Table, clock |
| --- | --- | --- | --- |
| `retentionChannelMessageDays` | 365 | 365-3650 | `channel_messages`, from `createdAt` (pinned still exempt) |
| `retentionChannelTombstoneDays` | 30 | 1-365 | `channel_message_client_tombstones`, from `deletedAt` |
| `retentionNotificationDays` | 90 | 1-3650 | `post_notifications`, from `createdAt` |

**The salon window is raise-only (minimum 365), on purpose.** The device's seed sweep keeps a floor of
`GRAINE_RETENTION_FLOOR_DAYS` = 365 and `/graine/live-sessions` still answers the constant;
`retentionSettingsAgree.test.ts` pins the setting's minimum to that floor, so lowering the window below a
year needs the floor lowered in the same change. A raised window is safe: seed liveness is derived from the
rows the table still holds.

The privacy policy renders all three from `/api/version` (`retention.channelMessageDays`,
`channelTombstoneDays`, `notificationDays`), through the same `durationLabel` as the other four.

## Two consequences, stated

- **Under the stamp model, raising a window no longer extends rows already stored.** A raised duration is
  for new rows only (the owner's rule, now structural): a message stamped at 365 days still goes at 365 even
  if the setting is later raised to 730.
- **A missing `platform_config` row 1 rolls back the PARENT write, not just the stamped row.** The trigger
  raises inside the statement's transaction, so a moderation act, a post or a comment that also writes a
  notification fails whole and stores nothing (a retry is safe). Core creates the row at boot, so this is the
  loud answer for an estate where it did not.
- **Time zones.** The two `"createdAt"` columns are `timestamp without time zone` (UTC wall clock), the
  `expiresAt` column is `timestamptz`; the triggers and the backfill add the days on the UTC wall clock and
  convert with `AT TIME ZONE 'UTC'`, so no session `TimeZone` (the deploy's psql included) shifts an expiry.

## What is proven, and where

`apps/social-service/src/migrations/262_retention_expires_at.integration.spec.ts` (real PostgreSQL, run and
counted by `test-social-integration`, never skipped there): an insert gets the stamp of the CURRENT setting;
changing the setting moves no stored row; a missing row, NULL or zero setting fails the insert and stores
nothing; the backfill uses the old constants and is a replay no-op; each sweep deletes by `"expiresAt"`
only (an old `createdAt` with a future expiry stays; a fresh row past its expiry goes). Mutations: a sweep
reading `"createdAt"`, and a trigger that does not raise, each fail the spec.

## Left, one pull request each

chat-delivery (queued MLS messages 90 d, stale devices, commit log 365 d, push tokens 90 d) and the media
tombstones; then the remaining social sweeps (handled reports and opening reminders need a stamp at the
HANDLING, an `UPDATE` trigger, which is a separate question) - see the backlog entry.

## Reversing it

Drop the triggers and functions (the rollback is in migration 262's header), `ALTER ... DROP NOT NULL`
(263's), and point the sweeps back at `"createdAt"`. The columns are inert without the triggers.
