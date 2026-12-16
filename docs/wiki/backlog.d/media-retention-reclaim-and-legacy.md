## P2 - Media service: reclaim, retention, re-upload and the legacy volumes

target: 1.11.1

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

### P2 - Media deletes: the pre-flip checklist, what is left before `MEDIA_DELETE_OUTBOX_APPLY`


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-15: the owner asked for the 19 orphan objects and the 228 unclassified entries to be dealt with in the next days, so the items that gate the TWO switches that deal with them are done (this entry's first list) and the runbook [Switching on the reconciler and the classification pass](../runbooks/media-reclaim-switch-on.md) is written. The two items left gate ONLY the delete outbox._

From the deep review of #4658. **Which item gates which switch:**

| Switch | Gated by |
| --- | --- |
| `MEDIA_ORPHAN_RECLAIM_APPLY` (media-service) | (g) and the chain spec; both DONE |
| `MEDIA_CLASSIFY_APPLY` (social-service) | (a), (b), the unmeasured-size report; all DONE |
| `MEDIA_DELETE_OUTBOX_APPLY` and `MEDIA_RECLAIM_APPLY` (which only feeds the outbox) | (a), (b), (d) DONE; **(c), (e) and (f) OPEN** |

Done in the pull request that wrote the runbook (each with a spec proved by a mutation):

- **(a)** the reference scan reads every column of every table whose type is not `bytea`, cast to text; the excluded `media_*` tables are named, not matched by prefix.
- **(b)** `media-citation-columns.spec.ts` lists every string-like or json column of chat-delivery and fails on a new one until it is reviewed; `dm_groups.imageMediaId` is the only citation.
- **(d)** a chunk of the drain that throws is isolated, and each of its rows keeps a stored `lastError`.
- **(g)** PARTIAL, a documented residual: the reconciler cannot know the owner of an object no entry names, so it registers it ownerless, unclassified and private; an account erasure cannot reach it. It is released only by the ordinary idle sweep once a class is decided (the chain spec proves the clock starts at the registration). An erased-owner record lives hours, so no ownership can be recovered after the fact.
- **(h)** the 205 migration number, the "four switches" wording, "now deleted" (a queued delete is only recorded until `MEDIA_DELETE_OUTBOX_APPLY=1`) and the note that an ended group's `imageMediaId` is never reclaimed.
- The classification pass reports a size it never recorded as UNMEASURED (`unmeasured`, `ephemeralDueNowUnmeasured`), never as `bytes 0`.
- The four switches are persisted across deploys: [MIGRATION](../../../infrastructure/MIGRATION.md).

Left, gating only `MEDIA_DELETE_OUTBOX_APPLY`:

- **(c) `groups.controller.ts` ~588-616**: cite, write, re-cite, revert is a designed heal; reserve through media-service BEFORE the write.
- **(e) Per-table scan cost**: the generic scan casts every non-`bytea` column to text and runs one query per table. It holds no application lock, but on a large or slow table it can run for minutes, and the cast reads every row of the table (a sequential scan, no index helps): both are unmeasured, which is why (e) stays open. Measure on production's first dry run (the runbook records the per-table timings the pass logs), or scan once per batch.
- **(f) A pure check that keeps the delete reservation**: `internal/owned` and `internal/owned-public` clear a delete reservation on every owned id, so a caller that only ASKS (does not store the id) cancels a drain's delete. A `cite=false` flag was tried and removed: no consumer calls it, and the dangerous direction is the one a caller forgets. What remains open is the honest question of whether any asking-only caller exists; today both routes are only called by writers that store the id, so the reservation clearing is right for them. Close (f) by listing the consumers in a spec, or add a separate read route with its first consumer.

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
