## P2 - Media service: reclaim, retention, re-upload and the legacy volumes

target: 1.12.6

### P2 - read the media re-upload on dev

Built ([re-upload](../services/media-retention.md#re-upload-after-a-retention-purge)); the lead reads it the day its pre-release is on dev: purge a test media by retention, reopen it from a device holding the copy (the original message shows it again), then reopen a manually deleted one (it stays gone). Left unbuilt there: a restore of a copy over one request (8 MiB), by a session route.

### P2 - Media deletes: the pre-flip checklist, what is left before `MEDIA_DELETE_OUTBOX_APPLY`

Runbook: [Switching on the reconciler and the classification pass](../runbooks/media-reclaim-switch-on.md). `MEDIA_ORPHAN_RECLAIM_APPLY` and `MEDIA_CLASSIFY_APPLY` are unblocked. One item still gates ONLY `MEDIA_DELETE_OUTBOX_APPLY` and `MEDIA_RECLAIM_APPLY`:

- (c) `setGroupImage` is built (2026-12-29): a citation pin BEFORE the write, reaped from the group rows ([protocol](../services/media-reclaim-and-erasure.md#reclaiming-public-images-and-vault-documents-deletes-are-reliable)); its dev reading is the outbox drain read below.
- **(e) Per-table scan cost**: the generic reference scan casts every non-`bytea` column to text and runs one query per table (sequential scan, unmeasured, can run minutes). Measure on production's first dry run (the pass logs per-table timings) or scan once per batch.

Documented residual of (g): the reconciler registers an object no entry names as ownerless, unclassified and private; an account erasure cannot reach it, only the idle sweep once a class is decided.

### P2 - media reclaim: read the dry-runs on dev, then flip the four switches and run the reclassification

The mechanisms shipped dark ([media-service](../services/media-reclaim-and-erasure.md#reclaiming-public-images-and-vault-documents-deletes-are-reliable)). Left, all the lead's to take the day the pre-release is on dev:

- Read one outbox drain on dev (a delete that fails, then recovers; a group picture set while a drain runs: the row logs `pinned by a writer, retried`) and the `[MEDIA_RECLAIM]` and orphan report lines: the counts must look like garbage, never like the index.
- Read one dry-run drain page: the queue is paged by a cursor, so repeated runs cover every queued row.
- Flip `MEDIA_RECLAIM_APPLY`, `MEDIA_DELETE_OUTBOX_APPLY` and `MEDIA_ORPHAN_RECLAIM_APPLY` on dev, then on production once a stable carries them.
- Run the classification pass with `scope: "all"` and `apply:false`, read the per-class bytes, then apply as a separate step (honoured once `MEDIA_CLASSIFY_APPLY=1`).

### P2 - the retention durations a sweep applies are not yet admin settings

Owner, 2026-11-14: every retention duration becomes a platform admin setting, the privacy policy rendering the values in force, a lowered duration applying to new content only. Thirteen are built ([retention-settings](../retention-settings.md)): four stamped by their service at creation, and nine of social-service and chat-delivery (salon messages, salon message traces, in-app notifications, then the four below, then queued frames and the commit log) stamped by a database trigger ([decision](../decisions/retention-expiry-by-trigger.md), lead, 2026-12-29; held migration 263 awaits its approval line and a deep review).

The four social sweeps are built (2026-12-31, held migration 269 awaits its approval line: opening reminders, handled reports from their handling, live cuts, bookings and blocks; [decision](../decisions/retention-expiry-by-trigger.md#second-slice-2026-12-31-reminders-handled-reports-live-cuts-bookings)). Left, one pull request each, the same mechanism (an `expiresAt` column, a `BEFORE INSERT` trigger reading a `platform_config` column, a backfill with the old constant, the sweep reading only `expiresAt`):

- **chat-delivery, the rest**: queued MLS messages and the commit log are built (2026-12-31, held migration 249 awaits its approval line). Left, and **blocked on a design question for the owner**: the stale-device reset, push tokens and key packages (90 d) are a LIVENESS window re-armed by each key-package publish, not a duration stamped at creation, and the Redis group history stream (90 d + 8000 entries) is trimmed per write with no row. *Question:* do these windows become settings at all, given that a shorter one resets live devices for a re-invite? *Recommended:* the liveness window stays a constant (it is a protocol timeout, like the 84-day key package lifetime, [decisions](../decisions/owner-decisions-of-2026-11-19.md) "TTLs"), and the history stream follows it; if the owner wants it adjustable, stamp `"expiresAt"` and re-stamp it in the key-package publish.
- **The media tombstones** (media-service index, 90 d after purge).

Constants by decision ([decisions](../decisions/owner-decisions-of-2026-11-19.md)): TTLs of seconds to hours, organiser-chosen per-form and per-space durations, backups.

### P3 - after the legacy index import was dropped (2026-12-26): the orphan volumes and the non-root data volume

Built: the import code, the `media_meta` mounts (three compose files) and the backup scripts' `media_meta` archive are gone; the boot refuses a database with no `import` mark; restore tolerates old archives ([media state](../services/media-state-postgres.md#moving-the-state-to-postgres-owner-2026-12-05)). Left, the lead's, on dev then production once a release carries this and its backup ran once without the member:

- Remove the orphan named volumes `media_meta`, `live_segments` and `media_upload_sessions` (owner said yes for the last two, 2026-12-07; `media_meta` is NOT yet approved: the lead asks the owner first, the legacy index being the only copy of pre-Postgres rows if the import ever needs redoing from a backup): ONLY those three names (an allowlist), each after `docker volume inspect` shows no container using it. Never a data volume.
- The media-service image can now run non-root with no legacy volume; the one open ownership step is the data volume the service WRITES to (see the root-images entry), a one-time re-own by the deploy, not by the service.
