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

### P3 - media-service drops its legacy index import, the `media_meta` mount and the orphan volumes

The stable carrying slice 5 has run on production, so this can start. NOT built in the media-reclaim PR: it spans the index core (`media-index*.ts`, ~90 references in two backends and their rollback specs), the backup, restore and rolling scripts with their monitoring tests, and the tolerance of old archives that still hold `media_meta.tar.gz`, so it is one focused pull request with its own deep review. Delete: the import and merge code in `apps/media-service/src/media/media-index.ts`, the `media_meta:/app/media_meta:ro` mount in the three compose files, the `snapshot` mark read, and the backup scripts' `media_meta` archive (with `backup-sources.test.sh`). Then the media-service image can run non-root with no volume to re-own (see the root-images entry).

**Measured 2026-12-17 on both estates (coordinator): `/app/media_meta` is root:root, directory 755, files 644** - readable by any user, writable by none but root. So a non-root media-service can READ the legacy index today, which is all the `:ro` mount asks of it: the image change needs no ownership step while the mount stays read-only, and a `chown` of the volume would be wrong (it would write to a volume the service must never modify). The one real blocker is not the volume: the image must own `/app/media` or the data volume the service WRITES to, and that is a different ownership step on an existing volume (an init `chown -R` at start needs root). It is left until this entry removes the mount, then the only volume is the data one and a one-time re-own by the deploy, not the service, is clean.

Also owed: remove the orphan named volumes `live_segments` and `media_upload_sessions` (owner said yes, 2026-12-07) on dev and production: ONLY those two names (an allowlist), after `docker volume inspect` shows no container using them.
