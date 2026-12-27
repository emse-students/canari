## P2 - Media service: reclaim, retention, re-upload and the legacy volumes

target: 1.12.6

### P2 - read the media re-upload on dev

Built ([re-upload](../services/media-retention.md#re-upload-after-a-retention-purge)); the lead reads it the day its pre-release is on dev: purge a test media by retention, reopen it from a device holding the copy (the original message shows it again), then reopen a manually deleted one (it stays gone). Left unbuilt there: a restore of a copy over one request (8 MiB), by a session route.

### P2 - Media deletes: the pre-flip checklist, what is left before `MEDIA_DELETE_OUTBOX_APPLY`

Runbook: [Switching on the reconciler and the classification pass](../runbooks/media-reclaim-switch-on.md). `MEDIA_ORPHAN_RECLAIM_APPLY` and `MEDIA_CLASSIFY_APPLY` are unblocked. Two items still gate ONLY `MEDIA_DELETE_OUTBOX_APPLY` and `MEDIA_RECLAIM_APPLY`:

- **(c) `setGroupImage` in `apps/chat-delivery-service/src/controllers/groups.controller.ts`**: cite, write, re-cite, revert is a designed heal; reserve through media-service BEFORE the write. NOT built: it needs a new pin protocol between media-service and the delete drain (a design question, not a code slice), parked for the lead.
- **(e) Per-table scan cost**: the generic reference scan casts every non-`bytea` column to text and runs one query per table (sequential scan, unmeasured, can run minutes). Measure on production's first dry run (the pass logs per-table timings) or scan once per batch.

Documented residual of (g): the reconciler registers an object no entry names as ownerless, unclassified and private; an account erasure cannot reach it, only the idle sweep once a class is decided.

### P2 - media reclaim: read the dry-runs on dev, then flip the four switches and run the reclassification

The mechanisms shipped dark ([media-service](../services/media-reclaim-and-erasure.md#reclaiming-public-images-and-vault-documents-deletes-are-reliable)). Left, all the lead's to take the day the pre-release is on dev:

- Read one outbox drain on dev (a delete that fails, then recovers) and the `[MEDIA_RECLAIM]` and orphan report lines: the counts must look like garbage, never like the index.
- Read one dry-run drain page: the queue is paged by a cursor, so repeated runs cover every queued row.
- Flip `MEDIA_RECLAIM_APPLY`, `MEDIA_DELETE_OUTBOX_APPLY` and `MEDIA_ORPHAN_RECLAIM_APPLY` on dev, then on production once a stable carries them.
- Run the classification pass with `scope: "all"` and `apply:false`, read the per-class bytes, then apply as a separate step (honoured once `MEDIA_CLASSIFY_APPLY=1`).

### P2 - the retention durations a sweep applies are not yet admin settings

Owner, 2026-11-14: every retention duration becomes a platform admin setting, the privacy policy rendering the values in force, a lowered duration applying to new content only. Four are built ([retention-settings](../retention-settings.md)): feed CanaReels, live replays, CanaReels sent in a conversation, files sent in a conversation, each STAMPED on the item at creation.

Left: every duration a SWEEP applies ("now minus N"): salon messages (365 d) and traces (30 d), in-app notifications (90 d), handled reports (90 d), queued MLS messages and the group history stream (90 d), push tokens (90 d), the MLS commit log (365 d), and the rest of [the inventory](../retention-settings.md#every-retention-duration-in-the-code-inventory-of-2026-11-14). Each needs its expiry stamped at creation first (a column per table or a field per entry), then a `platform_config` column, an admin row and its rendering in the privacy policy. Constants by decision ([decisions](../decisions/owner-decisions-of-2026-11-19.md)): TTLs of seconds to hours, organiser-chosen per-form and per-space durations, backups.

### P3 - after the legacy index import was dropped (2026-12-26): the orphan volumes and the non-root data volume

Built: the import code, the `media_meta` mounts (three compose files) and the backup scripts' `media_meta` archive are gone; the boot refuses a database with no `import` mark; restore tolerates old archives ([media state](../services/media-state-postgres.md#moving-the-state-to-postgres-owner-2026-12-05)). Left, the lead's, on dev then production once a release carries this and its backup ran once without the member:

- Remove the orphan named volumes `media_meta`, `live_segments` and `media_upload_sessions` (owner said yes for the last two, 2026-12-07; `media_meta` is NOT yet approved: the lead asks the owner first, the legacy index being the only copy of pre-Postgres rows if the import ever needs redoing from a backup): ONLY those three names (an allowlist), each after `docker volume inspect` shows no container using it. Never a data volume.
- The media-service image can now run non-root with no legacy volume; the one open ownership step is the data volume the service WRITES to (see the root-images entry), a one-time re-own by the deploy, not by the service.
