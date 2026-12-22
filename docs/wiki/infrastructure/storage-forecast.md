# Storage forecast

**Purpose.** What storage Canari needs at several hundred daily users, which structural facts drive
it, and how the admin storage panel reads it. It is a capacity model plus the rules that keep the
disk bounded; the backup scheme itself is on [backup](backup.md), retention policy on
[storage-and-retention](storage-and-retention.md).

**Where it lives**: `apps/chat-delivery-service/src/controllers/admin-storage.controller.ts`
(`GET /api/mls/admin/storage`, global admin only, page `/admin/storage`), `MediaService.getStorageStats`,
`MediaService.purgeExpiredMedia`, `infrastructure/backup/backup-objects.sh`.

## The four storage classes

1. **Chat history is not on the server.** Canari is E2E; plaintext lives in the client
   (IndexedDB / `mls.bin`). `queued_message` is a transit buffer: a row is deleted when its device
   ACKs, and an hourly job deletes anything older than `RETENTION_WINDOW_MS` (90 days).
2. **A DM is stored once per recipient DEVICE.** `MessagingService.sendMessage` creates one
   `queued_message` row per `(userId, deviceId)`, each with a full copy of the base64 MLS `proto`;
   DM and group DM are the same path. That fan-out is the multiplier a cohort of dead devices abuses.
3. **Community channels do not fan out.** A channel message is one `channel_messages` row whatever the
   audience; online clients get it by Redis pub/sub, offline ones a direct push. Channels are not MLS
   (`HKDF(masterSecret, channelId, keyVersion)`), so a community message costs about a fiftieth of a DM
   one (~960 B per row, content ~137 B). A message expires after 365 days
   (`ChannelRetentionScheduler`, daily 03:45), pinned exempt; account deletion anonymises the author,
   deleting a community drops its rows.
4. **Media are stored once and shared by every recipient and device**: the client encrypts with one
   CEK and uploads once, so blob storage scales with uploads, never audience. Encrypted blobs are
   incompressible (gzip gains nothing on AES-GCM output) and, being immutable, deduplicate perfectly.

## The model

Scale: 400 DAU, about 500 accounts, 2.5 devices per user (1 250 devices; `MAX_DEVICES_PER_USER = 15`
counts live devices), about 5 000 DM groups, 170 group DMs, 160 channels, 30 MLS messages per user per
day, 500 community messages per day.

- **Fan-out**: a DM reaches about 4 rows, a 12-member group DM about 27.5; at 70/30 that is about 11
  rows per message, so 12 000 messages a day is about 132 000 rows and 295 MB of inserts and deletes.
- **Media are the free parameter** (mean upload 1.65 MB, p90 4.25 MB): 0.3, 1.0 and 3.0 uploads per
  user per day give a steady state (30-day window plus the tail) of 7.9, 26 and 79 GB.

| Class at steady state | Low | Central | High |
| --- | ---: | ---: | ---: |
| Media | 7.9 GB | 26 GB | 79 GB |
| `queued_message` (5 % of devices dormant over 90 d) | 1.3 GB | 1.3 GB | 1.3 GB |
| MLS group state, key material, `channel_messages` + posts + commit log per year | 0.6 GB | 0.6 GB | 0.6 GB |
| Redis history streams (worst case, all groups at cap) | 2.3 GB | 2.3 GB | 2.3 GB |
| **Total** | **~12 GB** | **~30 GB** | **~83 GB** |

Media are about 87 % of the central total, so there is no point optimising Postgres. Retention was
later lengthened to 90 days (below), which triples the media line (central 26 GB to about 78 GB): the
number to re-read if the estate ever reaches that scale. Redis history streams are
`history:<groupId>` capped `MAXLEN ~8000` and trimmed by age at the 90-day window, about 431 B per entry.

## Rules in force

### Backup and disk

- **Media blobs are backed up by a deduplicating repository (restic), never by a nightly tar of the
  volume**, because the objects are immutable and incompressible: a tar made every byte cost 16 bytes
  of disk (live data plus 15 identical archives). `backup-objects.sh` keeps `garage_data`,
  `garage_meta` and `media_meta` in a restic repository (14d/8w/0m, `restic check` after every run,
  rsync mirror of the repository offsite). A night costs what changed.
- **Before deleting a container to reclaim what one member costs, enumerate the other members**: an
  archive held the database dump as well as the media, so "purge the old tars" would have destroyed the
  only database backup.
- **`restore.sh` restores the objects from restic and STOPS if it finds them in neither place**, because
  a silent absent branch announces a complete restore missing most of the data. The manifest inside each
  archive says where the media are, because the instructions must travel with the artefact.
- **The repository password lives in the deploy account's config directory, not in `.env`**, because the
  CD rewrites `.env` on every deploy and a repository whose password changes is unreadable for ever. It
  must be copied off the machine: the offsite mirror is a copy of an encrypted repository, not a second
  chance ([MIGRATION.md](../../../infrastructure/MIGRATION.md)).
- **Do not `docker system prune` casually**: the CD deploys by tag, so previous images are untagged and a
  prune deletes the fastest rollback path (the registry still has them, at the cost of a pull).
- **Redis is bounded**: compose starts it with `--maxmemory 1gb --maxmemory-policy volatile-lru`, in dev
  as in production, because `noeviction` would refuse writes at the worst case; `volatile-lru` evicts
  only keys that carry a TTL and degrades to the old behaviour once those are exhausted.
- **`queued_message` has per-table autovacuum settings** (`013`, and `017` for its TOAST relation,
  which inherits none of the parent's settings and is spelled `toast.autovacuum_*` on the parent),
  because every row is inserted, delivered and deleted and the default scale factor waits longest when
  the table is largest. Autovacuum was never the cause of table bloat.

### Media retention

- **Media have a 90-day IDLE retention**: `MediaService.purgeExpiredMedia` sweeps hourly and deletes
  any object whose `lastAccessAt` is older than `RETENTION_MS`, leaving a tombstone trimmed at 90 days;
  public assets (association logos, event images, form banners) are exempt. Reopened on production
  data: the bucket was tens of MB, the purge rate about 1.5 objects a day, so the cost of the longer
  window is negligible at today's scale.
- **The feed is not on the clock**: media referenced by a post have `retentionClass: 'archive'` and are
  never swept, because no idle window can answer "nobody scrolled back, so nobody wants the photo". It
  has its own line in `/admin/storage` (`archiveCount`/`archiveBytes`) and deleting the post releases
  the object back to the idle window ([media-retention](../services/media-retention.md#the-classes)).
- **A server-side clock only measures the requests that reach the server**, so any cache in front of it
  changes what the clock means: the client caches ciphertext indefinitely (`canari-media-ciphertext-v1`),
  so `lastAccessAt` alone measured "since the last device that did not have it fetched it".
  `POST /api/media/touch` closes it: the client reports a cache hit and the object counts as used.
  **One report per object per calendar day**, remembered durably and merged into one request (a second
  report on the same day is worth nothing against a 90-day clock); **the day marker is written only
  after the server acknowledges**, so the failure mode is always "expires as before", never "expires
  sooner". A tombstone is never revived and an unknown id never creates an entry
  (`utils/mediaTouch.ts`, `media.service.touch.spec.ts`).
- **No message-linked deletion**: forwarding copies the `MediaRef` and the server (holding ciphertext)
  can count no references, so deleting a blob with its message would break other people's messages; the
  blob goes idle and the sweep takes it. A refcount cannot be added for the same reason.
- **Account deletion is wired**: `ownerId` is recorded at upload and `deleteUser` calls
  `DELETE /api/media/internal/users/:userId`, best-effort with its own catch because the user row must go
  even if a service is down; `removeAllOwnedBy` skips public assets (a logo outlives its uploader).
  Objects stored before `ownerId` have none and are reachable only by the sweep.
- **Expiry is never silent**: the server answers `410 Gone` with `purgeReason = 'retention_expired'` and
  every surface (bubble, post media, shared-media grid and lightbox, download) shows an explicit expired
  state. Labels never name a window (`msg_media_expired_label`, `msg_video_expired_label`,
  `post_media_expired_label`), because media that died under an earlier rule would show a wrong number.
- **Classify at the throw**: the transport throws `MediaPurgedError` and `isMediaPurgedError` is the one
  predicate; nothing branches on the message (`mediaErrors.test.ts` pins that a look-alike message is not
  accepted).
- **Client-side re-encoding already runs on every upload path** (`compressImage`, WebP, in
  `frontend/src/lib/media.ts`; the server sees only ciphertext). An image averages about 245 KB at the
  shipped preset, so the multi-megabyte objects are VIDEO (never re-encoded) and the passthrough
  branches of `compressImage` (`decode-failed`, notably HEIC; GIF and SVG are deliberate), each of which
  logs its reason and size (`PassthroughReason`). Lowering the preset would halve the class that is not
  the problem; if ever revisited, 2048/0.85 is the point. The per-attachment cap is
  admin-configurable (`mediaMaxSizeBytes`).

### Orphans

- **An object with no metadata entry is unreachable for ever**: `purgeExpiredMedia` and
  `removeAllOwnedBy` both iterate the index. Ways in: a `storage.delete` failure after the entry was
  marked purged (now logged) followed by the tombstone trim, and an upload that wrote the object and died
  before persisting metadata. The panel counts them ("untracked"); reaping needs a pass driven by the
  BUCKET, which does not exist, and an object nothing can enumerate is one no deletion request can reach.
- **Deleting an MLS group does not purge `mls_group_info` or `mls_commit_log`** (no FK to `dm_groups`;
  `DELETE /api/mls/groups/:groupId` removes members, device memberships, `queued_message` and two Redis
  keys). The volume is small, the leak unbounded in principle, so the ratio of orphans is the quantity to
  re-measure; add two `DELETE`s to the tombstone cron when it becomes visible.

## The admin storage panel

The panel is for a quick check of disk, `auth_db`, the object bucket and Redis; each section fails on
its own so one bad dependency never blanks the others (`measureMls`). **It is a panel with no alert**
(owner): a single number needs a threshold, and a threshold nobody measured against the population is
the line its reader learns to skip; the slope is what is readable.

| Shows | Distinguishes |
| --- | --- |
| Bytes last written in each of the last four 7-day windows | growth (people uploading more) from retention not removing; asking twice a month apart makes the buckets the slope |
| Overdue objects and the age of the oldest | a retention verdict; under one sweep interval it is the ordinary gap, over it a pass ran and did not take them. The predicate is the SAME expression `purgeExpiredMedia` uses, which makes it a verdict and not an estimate |
| Untracked objects (bucket, no metadata); tombstoned objects (purged but still present) | objects no sweep can reach; a failed delete |
| Public assets | exempt by design, never counted overdue |
| The eight MLS tables by `pg_total_relation_size`, with the live data inside each and `n_live_tup` | what it costs, what is in it, more rows or bigger rows. The table list is explicit, because `auth_db` is shared and a discovered list would return unrelated tables |
| Queue total, device count, **deepest single device queue**; age of the oldest row; rows per 7-day window | forty devices with twenty messages from one with eight hundred: only the second is a defect, the total cannot tell. Deep and old is a leak |
| Devices holding memberships with **no** `key_package`; orphan membership count | the ghost-device shape, asked continuously. A zero is displayed, not hidden |
| Redis keys by prefix | the total is exact (`INFO keyspace`); the breakdown is a bounded SCAN sample of 5000 and reports `sampled` |

- **Disk occupancy is not data volume**: Postgres keeps the high-water mark of a table (no `VACUUM`
  short of `FULL` returns space), so a queue table can occupy 70x what it holds after a burst. The panel
  shows both, a long pale bar for occupancy with a short solid bar for the data inside. `liveBytes` is
  `SUM(pg_stats.avg_width) * n_live_tup`: free, no scan, an estimate (`~` in the UI, about 17 % low
  against an exact sum, noise next to a 70x difference). Reclaiming needs `VACUUM (FULL, ANALYZE)` under
  `PGOPTIONS='-c lock_timeout=20s'` (failing to get the lock beats queueing behind it and blocking every
  writer on a delivery queue); the mark is reset, not defeated, which is why the queue-depth report, not
  vacuum, is the mechanism.
- **`n_live_tup` is the planner's estimate**, because an exact count would sequentially scan the largest
  table on every render.
- **Weekly buckets are placed BY INDEX**, because Postgres returns them unordered and `GROUP BY` emits no
  row for a week with none; reading by arrival would draw a slope that is not there. Both shapes are
  pinned in `admin-storage.controller.mls.spec.ts`.
- **The deepest-queue predicate is left unarmed** until a `GROUP BY` over the real population says what
  normal is, because a threshold naming the last incident does not name the next one.

## How to verify

Open `/admin/storage`: overdue objects stay under one sweep interval, the untracked count stays near
zero, the deepest single queue stays far below the number that defined the last incident, and devices
with memberships and no `key_package` read 0. Backups: `restic check` runs after every
`backup-objects.sh` run ([backup](backup.md)).

## See also

[backup](backup.md), [databases](databases.md), [docker](docker.md),
[chat-delivery](../services/chat-delivery.md), [social-service](../services/social-service.md),
[media-service](../services/media-service.md), [media-retention](../services/media-retention.md).
