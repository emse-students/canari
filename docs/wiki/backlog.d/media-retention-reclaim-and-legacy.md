## P2 - Media service: reclaim, retention, re-upload and the legacy volumes

target: 1.12.6

### P2 - read the media re-upload on dev

Built ([re-upload](../services/media-retention.md#re-upload-after-a-retention-purge)); the lead reads it the day its pre-release is on dev: purge a test media by retention, reopen it from a device holding the copy (the original message shows it again), then reopen a manually deleted one (it stays gone). Left unbuilt there: a restore of a copy over one request (8 MiB), by a session route.

### P2 - Media deletes: the pre-flip checklist, what is left before `MEDIA_DELETE_OUTBOX_APPLY`

Runbook: [Switching on the reconciler and the classification pass](../runbooks/media-reclaim-switch-on.md). `MEDIA_ORPHAN_RECLAIM_APPLY` and `MEDIA_CLASSIFY_APPLY` are unblocked. One item still gates ONLY `MEDIA_DELETE_OUTBOX_APPLY` and `MEDIA_RECLAIM_APPLY`:

- (c) `setGroupImage` is built (2026-12-29): a citation pin BEFORE the write, reaped from the group rows ([protocol](../services/media-reclaim-and-erasure.md#reclaiming-public-images-and-vault-documents-deletes-are-reliable)); its dev reading is the outbox drain read below.
  From 2026-12-30 a NEW group picture is sealed ([protocol](../protocols/sealed-group-pictures.md)): no public pin, class `archive` kept before the row is written, released to `ephemeral` on replace, removal and tombstone; the pin path above remains for pictures older clients set. Read on dev: a picture set, replaced and removed leaves its object `ephemeral` and swept by the pass.
- **(e) Per-table scan cost**: the generic reference scan casts every non-`bytea` column to text and runs one query per table (sequential scan, unmeasured, can run minutes). Measure on production's first dry run (the pass logs per-table timings) or scan once per batch.

Documented residual of (g): the reconciler registers an object no entry names as ownerless, unclassified and private; an account erasure cannot reach it, only the idle sweep once a class is decided.

### P2 - media reclaim: read the dry-runs on dev, then flip the four switches and run the reclassification

The mechanisms shipped dark ([media-service](../services/media-reclaim-and-erasure.md#reclaiming-public-images-and-vault-documents-deletes-are-reliable)). Left, all the lead's to take the day the pre-release is on dev:

- Read one outbox drain on dev (a delete that fails, then recovers; a group picture set while a drain runs: the row logs `pinned by a writer, retried`) and the `[MEDIA_RECLAIM]` and orphan report lines: the counts must look like garbage, never like the index.
- Read one dry-run drain page: the queue is paged by a cursor, so repeated runs cover every queued row.
- Flip `MEDIA_RECLAIM_APPLY`, `MEDIA_DELETE_OUTBOX_APPLY` and `MEDIA_ORPHAN_RECLAIM_APPLY` on dev, then on production once a stable carries them.
- Run the classification pass with `scope: "all"` and `apply:false`, read the per-class bytes, then apply as a separate step (honoured once `MEDIA_CLASSIFY_APPLY=1`).

### P2 - the retention durations a sweep applies are not yet admin settings

Owner, 2026-11-14: every retention duration becomes a platform admin setting, the privacy policy rendering the values in force, a lowered duration applying to new content only. Seven are built ([retention-settings](../retention-settings.md)): four stamped by their service at creation, and three of social-service (salon messages, salon message traces, in-app notifications) stamped by a database trigger ([decision](../decisions/retention-expiry-by-trigger.md), lead, 2026-12-29; held migration 263 awaits its approval line and a deep review).

Left, one pull request each, the same mechanism (an `expiresAt` column, a `BEFORE INSERT` trigger reading a `platform_config` column, a backfill with the old constant, the sweep reading only `expiresAt`):

- **chat-delivery**: queued MLS messages and the group history stream (90 d), the MLS commit log (365 d), stale devices and push tokens (90 d), and the rest of its rows of [the inventory](../retention-settings.md#every-retention-duration-in-the-code-inventory-of-2026-11-14).
- **The media tombstones** (media-service index, 90 d after purge).
- **The remaining social sweeps**: opening reminders (30 d), handled reports (90 d), live moderation cuts (90 d), booking rows (1 y). Handled reports and cuts are measured from the HANDLING, not the insert: an `UPDATE` trigger on the status change, **decided (lead, reversible, 2026-12-29): an `UPDATE` trigger on the FIRST status change out of `pending`, reusing the same stamping function** (`BEFORE UPDATE OF status`, only when `OLD.status = 'pending'` and `NEW.status` differs, stamping `expiresAt` from the handling instant plus the setting; the column stays NULL while pending, so the sweep never takes a pending row). The next worker builds it AFTER #5522's deep review and records the decision in [the decision page](../decisions/retention-expiry-by-trigger.md) as "lead, reversible" in that same PR.

Constants by decision ([decisions](../decisions/owner-decisions-of-2026-11-19.md)): TTLs of seconds to hours, organiser-chosen per-form and per-space durations, backups.

### P3 - after the legacy index import was dropped (2026-12-26): the orphan volumes and the non-root data volume

Built: the import code, the `media_meta` mounts (three compose files) and the backup scripts' `media_meta` archive are gone; the boot refuses a database with no `import` mark; restore tolerates old archives ([media state](../services/media-state-postgres.md#moving-the-state-to-postgres-owner-2026-12-05)). Left, the lead's, on dev then production once a release carries this and its backup ran once without the member:

- Remove the orphan named volumes `media_meta`, `live_segments` and `media_upload_sessions` (owner said yes for the last two, 2026-12-07; `media_meta` is NOT yet approved: the lead asks the owner first, the legacy index being the only copy of pre-Postgres rows if the import ever needs redoing from a backup): ONLY those three names (an allowlist), each after `docker volume inspect` shows no container using it. Never a data volume.
- The media-service image can now run non-root with no legacy volume; the one open ownership step is the data volume the service WRITES to (see the root-images entry), a one-time re-own by the deploy, not by the service.
