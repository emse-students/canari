## P2 - Media service: reclaim, retention, re-upload and the legacy volumes

target: 1.10.3

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - a media reopened after its retention expiry is re-uploaded from the device


**Decided by the owner, 2026-12-10** ([decision](../decisions/2026-12-10/media-cache-follows-the-cap.md#the-second-half-a-reopened-media-that-expired-is-re-uploaded-owner-2026-12-10-planned-for-1102)): the local cache follows the cap (shipped in #4713), and a copy the device still holds is sent back when the member reads it after the server purged it. Charter principle 2 is restored for any media that is reopened. Facts: [media-service](../services/media-service.md#the-local-copy-follows-the-cap-owner-2026-12-10).

#### Design

- Trigger: the member opens a media from the local ciphertext cache and the media route answers HTTP 410 with a tombstone reason `retention_expired` or `reel_expired`. The touch-on-read half exists (`mediaTouch.ts`).
- The device re-uploads the SAME ciphertext under the SAME media id: the original message heals, its 90-day idle clock restarts.
- Never for `manual_delete`, `reel_deleted`, `reel_moderated`: a deliberate deletion never comes back, and the reason is read from the tombstone, never from a message string.
- Only a member of the conversation (or the reel's audience) holding the copy may do it; it is idempotent when two devices race; it is only possible while the tombstone exists (90 days after the purge).

#### Server work

A re-upload-under-same-id route gated on (1) a retention tombstone for that id, (2) conversation membership of the caller, (3) idempotence: a second upload for an id already restored answers success without a second write. A size and content-hash check against the tombstone if it keeps one. Logs at entry, each refusal and the restore.

#### Client work

On a 410 with a local copy: classify the tombstone reason as a type at the throw, call the route, then render from the copy. A refusal (deliberate deletion, not a member, tombstone gone) is logged and shown as the existing "media unavailable" state; the copy is not re-sent. One log line per restore.

#### Tests

Server: restore after retention purge succeeds; each deliberate-deletion reason is refused; a non-member is refused; a double upload is idempotent; no tombstone is refused. Client: 410 plus copy triggers one upload under the same id; the other reasons do not; a failed upload still renders nothing silently (logged). Prove each refusal with a mutation.

#### Readings owed

On dev: purge a test media by retention, reopen it from a device that still has the copy, and read that the original message shows it again; reopen a manually deleted one and read that it stays gone.

### P2 - Media deletes: the pre-flip checklist, all of it before ANY media switch is flipped


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

From the deep review of #4658. Every item lands BEFORE `MEDIA_DELETE_OUTBOX_APPLY` or any sibling media switch is flipped; the flip itself lands within `1.10.x` ([the dev run](media-retention-reclaim-and-legacy.md#p2---media-reclaim-read-the-dry-runs-on-dev-then-flip-the-four-switches-and-run-the-reclassification)). Until it, vault document deletes go dark (the outbox records, nothing applies).

- **(a) The unclassified-media pass** (`unclassified-media-pass.service.ts` ~272-275): drop the `data_type` filter, cast every non-bytea column `::text`, and name the excluded media tables explicitly instead of `NOT LIKE 'media\_%'`. Spec: an id found in an unknown column, in a nested jsonb, and in a text array is cited.
- **(b) chat-delivery**: a generic scan, or a test listing its text columns (`internal.controller.ts` ~1259), so a new column cannot hide a citation.
- **(c) `groups.controller.ts` ~588-616**: cite, write, re-cite, revert is a designed heal; reserve through media-service BEFORE the write.
- **(d) `media-delete-outbox.ts` ~350-352**: a per-chunk `try`, and store `lastError` on the failing row.
- **(e) Per-table scan cost**: measure it on production's first dry run, or scan once per batch.
- **(f) `ownedBy` clears reservations as a side effect**: add a non-citing variant for pure checks.
- **(g) The reconciler re-registers an ownerless object**: erasure reach (an erased owner's object must not come back).
- **(h) Stale docs**: "now deleted" is false until `MEDIA_DELETE_OUTBOX_APPLY=1`; the migration is 205, not 204 (also `account-erasure.coverage.spec.ts:56`); the wiki `media-service.md` ~2095 says "four switches"; add that an ended group's `imageMediaId` is never reclaimed.

### P2 - media reclaim: read the dry-runs on dev, then flip the four switches and run the reclassification


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

The mechanisms shipped dark (owner, 2026-12-09, [media-service](../services/media-service.md#reclaiming-stored-media-reliable-deletes-and-two-reconcilers-owner-2026-12-09)).
Left, all the lead's to take the day the pre-release is on dev:

- Read one outbox drain on dev (a delete that fails, then recovers) and the `[MEDIA_RECLAIM]` and orphan report lines: the counts must look like garbage, never like the index.
- Read one dry-run drain page on dev: the queue is paged by a cursor, so repeated runs cover every queued row.
- Flip `MEDIA_RECLAIM_APPLY`, `MEDIA_DELETE_OUTBOX_APPLY` and `MEDIA_ORPHAN_RECLAIM_APPLY` on dev, then on production once a stable carries them.
- Run the classification pass with `scope: "all"` and `apply:false`, read the per-class bytes, then apply as a separate step (the apply is honoured only once `MEDIA_CLASSIFY_APPLY=1`).

### P2 - the retention durations a sweep applies are not yet admin settings


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

The owner decided on 2026-11-14 that every retention duration becomes a platform admin setting, the
privacy policy rendering the values in force, a lowered duration applying to new content only. Four
are built ([retention-settings](../retention-settings.md)): feed CanaReels, live replays, CanaReels
sent in a conversation, and files sent in a conversation - each STAMPED on the item at creation.

What is left is every duration a SWEEP applies ("now minus N", read at each run): salon messages
(365 d) and their traces (30 d), in-app notifications (90 d), handled reports (90 d), queued MLS
messages and the group history stream (90 d), push tokens (90 d), the MLS commit log (365 d), and the
rest of the inventory on [retention-settings](../retention-settings.md#every-retention-duration-in-the-code-inventory-of-2026-11-14).
A setting read by such a sweep would apply a lowered value to everything already stored, so each
needs its expiry stamped at creation first (a column per table, or a field per entry), then a column
in `platform_config`, a row in the admin section and its rendering in the privacy policy.

**Confirmed by the owner on 2026-11-19 to stay constants** ([decisions](../decisions/owner-decisions-of-2026-11-19.md)): the TTLs of seconds to hours (presence, call
state, upload sessions, pending uploads, restore challenges), the per-form and per-space durations
already chosen by their organiser (form files, booking answers), and the backups (an infrastructure
script, not a service).

### P3 - media-service drops its legacy index import, the `media_meta` mount and the orphan volumes


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-07: moved to 1.9.1 - it can only start once the 1.9.0 stable carrying slice 5 has run on production._

Slice 5 stopped every write to `media_meta/media_metadata.json` but kept a READ-ONLY import of it,
because production had never run slice 1 and its first boot after the stable must still import the
pre-Postgres file once ([slice 5](../services/media-service.md#slice-5-the-flip-built-2026-12-07)).
Once the stable carrying slice 5 has run on production, delete: the import and merge code in
`media-index.ts`, the `media_meta:/app/media_meta:ro` mount in the three compose files, the `snapshot`
mark read, and the backup scripts' `media_meta` archive (with `backup-sources.test.sh`).

Also owed: the orphan named volumes `live_segments` and `media_upload_sessions` that slice 5 stopped
mounting. **The owner said yes to removing them (2026-12-07)**: on dev once an alpha carrying slice 5
has deployed there, on production once the 1.9.0 stable has. Remove ONLY those two names (an
allowlist), after `docker volume inspect` shows no container using them.
