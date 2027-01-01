## P2 - Media storage: read the clean-up on dev, then switch the delete and reclaim jobs on

target: 1.12.6

### P2 - read the media re-upload on dev

Built ([re-upload](../services/media-retention.md#re-upload-after-a-retention-purge)); the lead reads it the day its pre-release is on dev: purge a test media by retention, reopen it from a device holding the copy (the original message shows it again), then reopen a manually deleted one (it stays gone). A restore of a copy over one request (8 MiB) is dropped, lead, 2027-01-01 ([decisions](../decisions/2027-01-01/the-leads-decisions-of-2027-01-01.md)).

### P2 - Media deletes: the pre-flip checklist, what is left before `MEDIA_DELETE_OUTBOX_APPLY`

Runbook: [Switching on the reconciler and the classification pass](../runbooks/media-reclaim-switch-on.md). `MEDIA_ORPHAN_RECLAIM_APPLY` and `MEDIA_CLASSIFY_APPLY` are unblocked. One item still gates ONLY `MEDIA_DELETE_OUTBOX_APPLY` and `MEDIA_RECLAIM_APPLY`:

- (c) `setGroupImage` is built (2026-12-29): a citation pin BEFORE the write, reaped from the group rows ([protocol](../services/media-reclaim-and-erasure.md#reclaiming-public-images-and-vault-documents-deletes-are-reliable)); its dev reading is the outbox drain read below.
  From 2026-12-30 a NEW group picture is sealed ([protocol](../protocols/sealed-group-pictures.md)): no public pin, class `archive` kept before the row is written, released to `ephemeral` on replace, removal and tombstone; the pin path above remains for pictures older clients set. Read on dev: a picture set, replaced and removed leaves its object `ephemeral` and swept by the pass.
- **(e) Per-table scan cost**: the generic reference scan casts every non-`bytea` column to text and runs one query per table (sequential scan, unmeasured, can run minutes). Measure on production's first dry run (the pass logs per-table timings) or scan once per batch.

Documented residual of (g): the reconciler registers an object no entry names as ownerless, unclassified and private; an account erasure cannot reach it, only the idle sweep once a class is decided.

### P2 - media reclaim: read the dry-runs on dev, then flip the four switches and run the reclassification

The mechanisms shipped dark ([media-service](../services/media-reclaim-and-erasure.md#reclaiming-public-images-and-vault-documents-deletes-are-reliable)). Left, all the lead's to take the day the pre-release is on dev (the three `*_APPLY` switches are flipped on dev on `1.12.6-alpha.1` or later, lead decision 2027-01-01; backups and Lydia have nothing buildable):

- Read one outbox drain on dev (a delete that fails, then recovers; a group picture set while a drain runs: the row logs `pinned by a writer, retried`) and the `[MEDIA_RECLAIM]` and orphan report lines: the counts must look like garbage, never like the index.
- Read one dry-run drain page: the queue is paged by a cursor, so repeated runs cover every queued row.
- Flip `MEDIA_RECLAIM_APPLY`, `MEDIA_DELETE_OUTBOX_APPLY` and `MEDIA_ORPHAN_RECLAIM_APPLY` on dev, then on production once a stable carries them.
- Run the classification pass with `scope: "all"` and `apply:false`, read the per-class bytes, then apply as a separate step (honoured once `MEDIA_CLASSIFY_APPLY=1`).

### P2 - read the media tombstone setting on dev

Built, the last of the retention durations ([retention-settings](../retention-settings.md#the-media-tombstone-the-last-one-2026-12-31), core migration 059): every duration is now an admin setting. The lead reads it the day its pre-release is on dev: set `retentionMediaTombstoneDays` to 1 at `/admin/platform` (the page shows "pas encore appliqué" until media-service re-reads, then not), purge a test media by retention, and read its index entry (`tombstoneExpiresAt` one day after `purgedAt`); an older tombstone keeps its 90 days. Then put the value back to 90. Constants by decision ([decisions](../decisions/owner-decisions-of-2026-11-19.md)): TTLs of seconds to hours, organiser-chosen per-form and per-space durations, backups, and ([lead, 2026-12-31](../decisions/retention-expiry-by-trigger.md#chat-delivery-keeps-its-constant-windows-lead-owner-away-reversible-2026-12-31)) chat-delivery's windows.

### P3 - after the legacy index import was dropped (2026-12-26): the orphan volumes and the non-root data volume

Built: the import code, the `media_meta` mounts (three compose files) and the backup scripts' `media_meta` archive are gone; the boot refuses a database with no `import` mark; restore tolerates old archives ([media state](../services/media-state-postgres.md#moving-the-state-to-postgres-owner-2026-12-05)). Left, the lead's, on dev then production once a release carries this and its backup ran once without the member:

- Remove the orphan named volumes `media_meta`, `live_segments` and `media_upload_sessions` (owner said yes for the last two, 2026-12-07; `media_meta` is NOT approved and is parked as a question in [open-questions](../open-questions.md#decision-owed---remove-the-orphan-media_meta-volume-parked-2027-01-01), the legacy index being the only copy of pre-Postgres rows if the import ever needs redoing from a backup): ONLY those three names (an allowlist), each after `docker volume inspect` shows no container using it. Never a data volume.
- The media-service image can now run non-root with no legacy volume; the one open ownership step is the data volume the service WRITES to (see the root-images entry), a one-time re-own by the deploy, not by the service.
