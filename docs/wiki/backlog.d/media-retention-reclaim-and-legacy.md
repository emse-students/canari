## P2 - Media service: reclaim, retention, re-upload and the legacy volumes

target: 1.11.1

### P2 - a media reopened after its retention expiry is re-uploaded from the device

**Decided by the owner, 2026-12-10** ([decision](../decisions/2026-12-10/media-cache-follows-the-cap.md#the-second-half-a-reopened-media-that-expired-is-re-uploaded-owner-2026-12-10-planned-for-1102)); charter principle 2. The local cache follows the cap (#4713) and the touch-on-read half exists (`mediaTouch.ts`); nothing re-uploads yet (no client code reads the `retention_expired` / `reel_expired` tombstone reasons, defined in `apps/media-service/src/media/media.service.ts`). Facts: [media-service](../services/media-service.md#the-local-copy-follows-the-cap-owner-2026-12-10).

- **Trigger:** the member opens a media from the local ciphertext cache and the media route answers 410 with reason `retention_expired` or `reel_expired`. Never for `manual_delete`, `reel_deleted`, `reel_moderated`; the reason is read from the tombstone, never from a message string.
- **Server:** a re-upload-under-same-id route gated on a retention tombstone for that id (exists 90 days after the purge), conversation membership (or the reel's audience), and idempotence (a second upload for a restored id answers success with no second write). Size and hash check against the tombstone if it keeps one. Logs at entry, each refusal and the restore.
- **Client:** on a 410 with a local copy, classify the reason as a type at the throw, call the route, render from the copy. A refusal is logged and shown as the existing "media unavailable" state; one log line per restore.
- **Tests:** server: restore after purge succeeds; each deliberate-deletion reason, a non-member and a missing tombstone are refused; a double upload is idempotent. Client: 410 plus copy triggers one upload under the same id, the other reasons do not, a failed upload is logged. Prove each refusal with a mutation.
- **Reading on dev:** purge a test media by retention, reopen it from a device holding the copy (the original message shows it again); reopen a manually deleted one (it stays gone).

### P2 - Media deletes: the pre-flip checklist, what is left before `MEDIA_DELETE_OUTBOX_APPLY`

Runbook: [Switching on the reconciler and the classification pass](../runbooks/media-reclaim-switch-on.md). `MEDIA_ORPHAN_RECLAIM_APPLY` and `MEDIA_CLASSIFY_APPLY` are unblocked. Three items still gate ONLY `MEDIA_DELETE_OUTBOX_APPLY` and `MEDIA_RECLAIM_APPLY`:

- **(c) `groups.controller.ts` ~588-616**: cite, write, re-cite, revert is a designed heal; reserve through media-service BEFORE the write.
- **(e) Per-table scan cost**: the generic reference scan casts every non-`bytea` column to text and runs one query per table (sequential scan, unmeasured, can run minutes). Measure on production's first dry run (the pass logs per-table timings) or scan once per batch.
- **(f) A pure check that keeps the delete reservation**: `internal/owned` and `internal/owned-public` clear a delete reservation on every owned id, so an asking-only caller would cancel a drain's delete. Close it by listing the consumers in a spec (today only writers that store the id call them) or add a separate read route with its first consumer.

Documented residual of (g): the reconciler registers an object no entry names as ownerless, unclassified and private; an account erasure cannot reach it, only the idle sweep once a class is decided.

### P2 - media reclaim: read the dry-runs on dev, then flip the four switches and run the reclassification

The mechanisms shipped dark ([media-service](../services/media-service.md#reclaiming-stored-media-reliable-deletes-and-two-reconcilers-owner-2026-12-09)). Left, all the lead's to take the day the pre-release is on dev:

- Read one outbox drain on dev (a delete that fails, then recovers) and the `[MEDIA_RECLAIM]` and orphan report lines: the counts must look like garbage, never like the index.
- Read one dry-run drain page: the queue is paged by a cursor, so repeated runs cover every queued row.
- Flip `MEDIA_RECLAIM_APPLY`, `MEDIA_DELETE_OUTBOX_APPLY` and `MEDIA_ORPHAN_RECLAIM_APPLY` on dev, then on production once a stable carries them.
- Run the classification pass with `scope: "all"` and `apply:false`, read the per-class bytes, then apply as a separate step (honoured once `MEDIA_CLASSIFY_APPLY=1`).

### P2 - the retention durations a sweep applies are not yet admin settings

Owner, 2026-11-14: every retention duration becomes a platform admin setting, the privacy policy rendering the values in force, a lowered duration applying to new content only. Four are built ([retention-settings](../retention-settings.md)): feed CanaReels, live replays, CanaReels sent in a conversation, files sent in a conversation, each STAMPED on the item at creation.

Left: every duration a SWEEP applies ("now minus N"): salon messages (365 d) and traces (30 d), in-app notifications (90 d), handled reports (90 d), queued MLS messages and the group history stream (90 d), push tokens (90 d), the MLS commit log (365 d), and the rest of [the inventory](../retention-settings.md#every-retention-duration-in-the-code-inventory-of-2026-11-14). Each needs its expiry stamped at creation first (a column per table or a field per entry), then a `platform_config` column, an admin row and its rendering in the privacy policy. Constants by decision ([decisions](../decisions/owner-decisions-of-2026-11-19.md)): TTLs of seconds to hours, organiser-chosen per-form and per-space durations, backups.

### P3 - media-service drops its legacy index import, the `media_meta` mount and the orphan volumes

The stable carrying slice 5 has run on production, so this can start. Delete: the import and merge code in `apps/media-service/src/media/media-index.ts`, the `media_meta:/app/media_meta:ro` mount in the three compose files, the `snapshot` mark read, and the backup scripts' `media_meta` archive (with `backup-sources.test.sh`). Then the media-service image can run non-root with no volume to re-own (see the root-images entry).

**Measured 2026-12-17 on both estates (coordinator): `/app/media_meta` is root:root, directory 755, files 644** - readable by any user, writable by none but root. So a non-root media-service can READ the legacy index today, which is all the `:ro` mount asks of it: the image change needs no ownership step while the mount stays read-only, and a `chown` of the volume would be wrong (it would write to a volume the service must never modify). The one real blocker is not the volume: the image must own `/app/media` or the data volume the service WRITES to, and that is a different ownership step on an existing volume (an init `chown -R` at start needs root). It is left until this entry removes the mount, then the only volume is the data one and a one-time re-own by the deploy, not the service, is clean.

Also owed: remove the orphan named volumes `live_segments` and `media_upload_sessions` (owner said yes, 2026-12-07) on dev and production: ONLY those two names (an allowlist), after `docker volume inspect` shows no container using them.
