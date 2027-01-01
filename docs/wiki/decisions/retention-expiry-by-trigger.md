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

## Second slice (2026-12-31): reminders, handled reports, live cuts, bookings

Same mechanism, core 058 (settings) + social 268 (schema, replayable locally) + 269 (backfill, held).

| Setting | Default | Bounds | Table, clock |
| --- | --- | --- | --- |
| `retentionOpeningReminderDays` | 30 | 1-365 | `opening_reminders`, from `"opensAt"` (re-stamped when it moves) |
| `retentionHandledReportDays` | 90 | 90-3650 | `content_reports`, from the handling (`"reviewedAt"`, else the change) |
| `retentionLiveCutDays` | 90 | 90-3650 | `live_cuts`, from `"cutAt"` |
| `retentionBookingDays` | 365 | 30-3650 | `bookings` and `booking_blocks`, from `"endsAt"` (re-stamped when it moves) |

- **Handled reports (lead, reversible, 2026-12-29, built here):** the first status change out of `pending` stamps
  the row (insert of an already handled report too); the column stays NULL while pending. **A changed decision
  restarts the clock** (deep review, 2026-12-31): `reviewReport` allows a new decision and sets `"reviewedAt"`, and
  the old sweep counted from it, so two triggers (`BEFORE UPDATE OF status`, `BEFORE UPDATE OF "reviewedAt"`, each
  with a plain `WHEN`) re-stamp from the new `"reviewedAt"`. The sweep keeps `status IN ('reviewed','dismissed')`.
- **A re-stamp never shortens a row (deep review, 2026-12-31):** every re-stamp is `GREATEST(OLD."expiresAt", computed)`,
  so lowering a setting and then moving a clock cannot delete content earlier than it was promised.
- **The booking backfill adds a calendar year** (`interval '1 year'`, 366 days across a 29 February), as the old sweep did.
- **A sweep reads the DELETE count as TypeORM returns it** (`[rows, count]`, `deletedCount()`), so its log line is true.
- **Raise-only floors, on purpose (lead, reversible, 2026-12-31).** The handled-report window is never below 90 because
  the moderation journal keeps its acts `HANDLED_MODERATION_RECORD_DAYS` = 90 days and a report should not vanish
  before the act that answers it; the cut window is never below 90 because the strike ladder reads 90 days of cuts
  (`LIVE_STRIKE_WINDOW_MS`, which stays the constant: a cut still counted is always still kept).
  `retentionSettingsAgree.test.ts` pins both minimums. The journal itself stays a constant (90) for now. Confirmed 2026-12-31 (lead, owner away, reversible): the journal stays a constant 90 days and the report window raise-only.
- **A moved clock re-stamps with the setting in force then** (lead, reversible): a "Me prevenir" ask rewrites
  `"opensAt"` and a reschedule rewrites `"endsAt"`; both are a new opening and a new slot. The `WHEN` clause makes the
  trigger fire only on a real change, so the ask upsert that repeats the same instant keeps its stamp.
- **WHEN clauses, not branches**, so the functions hold no data-changing word and the file stays replayable locally
  (`migration-class.mjs` learned `BEFORE UPDATE OF <column> ... WHEN (plain comparison)`).
- **Proof:** `268_retention_expires_at_2.integration.spec.ts` (real PostgreSQL): stamps under a DST session zone, no stored
  row moved by a setting change, re-stamp on a moved clock only, the pending/handled lifecycle, loud failure without a
  setting (a report handling fails whole), the backfill with the old constants (pending stays NULL, a replay is a
  no-op), and the five sweeps by `"expiresAt"` only. Mutations: a report trigger that restamps on every change, a re-stamp without GREATEST, and a
  booking sweep reading `"endsAt"`, each fail the spec.

## Chat-delivery keeps its constant windows (lead, owner away, reversible, 2026-12-31)

A first build stamped chat-delivery's queued frames and MLS commit log by a trigger reading `platform_config`, and was withdrawn after the deep review. Why it stays out: (1) the trigger made EVERY send and EVERY commit, the hottest insert path of the platform, depend on a cross-service read of `platform_config` (a fresh database refuses sends until core has booted, and any core DDL on that table stalls messaging); (2) migrations sort by path, so chat-delivery 248 would run before core 058 and every send and commit would fail in between; (3) raising the queued-frame window above 90 days breaks the constant 90-day receipts and last-message windows that stand for those frames. So the queued frames (90 d), the commit log (365 d), and the liveness windows (stale-device reset, push tokens, key packages, the Redis history stream that follows them: 90 d, like the 84-day key-package lifetime, a protocol timeout and not a duration stamped at creation) all stay constants. To revisit: a read held in memory by the service (the media-service pattern) rather than a trigger.

## The media tombstone, the last slice (2026-12-31)

`retentionMediaTombstoneDays` (default 90, bounds 1-3650, core migration 059, additive). **Not a trigger**: the
tombstone lives in media-service's index (a JSON entry in its own Postgres tables), so the media-service pattern
applies, the one this page's chat-delivery section names as the alternative to a cross-service trigger.

- **Held, handed and relayed like the two other media windows**: `MediaRetentionDays.mediaTombstoneDays`, read from
  social-service's relay (`GET /api/internal/retention`) and handed by its boot notice; core's "pas encore
  appliqué" comparison and `/api/version` carry it; the privacy policy renders it where it says how long the trace
  of an expired CanaReel upload stays.
- **Stamped at the purge, read by the sweep alone.** `tombstoneOf` (the one builder) writes
  `tombstoneExpiresAt = purgedAt + window`; the sweep trims when `now > tombstoneExpiry(entry)`, which is the stamp,
  else `purgedAt` + 90 days. So a changed setting moves no stored tombstone (owner, 2026-11-14), and every tombstone
  written before this slice keeps the 90 days it had, with no backfill and no migration in media-service.
- **A purge never fails for want of the setting.** It reads the snapshot (`tombstoneDays()`), never `require()`
  (which is a 503 for an upload): nothing held writes an unstamped tombstone and a WARN, and the tombstone keeps the
  legacy 90 days. It is a signal, not a path: the retention read at boot has failed, and the admin page already says so.
- **A rolling deploy (lead, reversible).** A relay answer or a notice body with NO `mediaTombstoneDays` (a social-service
  that predates it) is read as 90 at WARN, never refused: refusing it would 503 every conversation upload until
  social-service rolls. A present but unusable value is an error like the others. Core's reading of what media holds
  requires the field (an older media-service reads as malformed, shown, for the deploy window only). **An old media-service replica beside a new one** ignores the stamp and trims a stamped tombstone at 90 days from its purge until it rolls: only a shorter re-upload window, for the deploy.
- **Bounds 1-3650, no floor** (lead, reversible): nothing else counts on the tombstone. A tombstone trimmed while its
  delete is still owed is never trimmed (`deletePending`), and an object left without an index entry is the orphan
  reconciler's. A shorter window only shortens how long a device may re-upload an expired media
  ([re-upload](../services/media-retention.md#re-upload-after-a-retention-purge)).
- **Proof**: `media.service.retention-settings.spec.ts` (a stamp at the purge; no stamp and a WARN with nothing held;
  the sweep keeps a stamped tombstone past 90 days, trims an expired stamp, keeps the legacy 90 for an unstamped one;
  a setting changed after the purge moves nothing) and `retention-settings.rolling-deploy.spec.ts`. Mutation: a
  sweep that ignores the stamp (`purgedAt` + 90 only) fails two of them.

## Reversing it

The media tombstone (core 059): drop the column, the stamp is inert and the sweep falls back to 90 days.
Drop the triggers and functions (the rollback is in migration 262's header), `ALTER ... DROP NOT NULL`
(263's, 269's), and point the sweeps back at their old clocks. The columns are inert without the triggers.
