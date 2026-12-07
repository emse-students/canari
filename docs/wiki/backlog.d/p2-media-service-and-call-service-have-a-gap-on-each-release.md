## P2 - media-service and call-service still have a gap on each release (seen 2026-10-09, re-read 2026-11-11)

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

Every other service is started beside its old replica and drained ([cicd](../cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to)); these two are still `canari.deploy.replace: exclusive` in both compose files, recreated in place, so an upload or a call started in those few seconds fails. The deploy's resolver report names the gap (`gap - media-service x2 "Host not found": an exclusive service`, `infrastructure/lib/resolver-report.sh`).

- **media-service** keeps its metadata index as one JSON file, `media_meta/media_metadata.json`, which two replicas would both write ([media-service](../services/media-service.md)). Closing it means moving the index into Postgres.
- **call-service** keeps its rooms in memory. Closing it means either accepting that a release ends a call, written down as the contract, or handing rooms over from the old replica to the new one.

Production 1:1 calls go peer to peer through TURN ([calls](../frontend/modules/calls.md)), so what a release cuts is the signalling seat; the call's own resume path is what would carry it.

**2026-12-02 - call-service is built, media-service stays open.** call-service is now `overlap`
([call-service](../services/call-service.md#a-release-replaces-this-service-beside-the-old-one-2026-12-02)):
the contract option, a release ends the calls it carries (a ringing call straddling the take-out is handed to the new replica since 2026-12-06, [its reading](reading-owed-a-ringing-call-is-handed-to-the-next-replica.md)), was taken because a room holds live peer
connections that cannot move; what closed is the failure of a call SET UP during a release. Reading owed
on the first release carrying it: the old replica's `Draining` / `Drained` lines and a call placed during
the deploy.

What is left is media-service alone, and it is larger than one index file: `overlap` needs no writable
volume, and the service writes THREE stores - `media_meta` (the index, 55 synchronous reads and writes of
one in-memory map in `media.service.ts`), `media_upload_sessions` (per-session files plus an in-memory
ledger of open sessions and staged bytes per owner) and `live_segments`. Moving the index to Postgres is
not a storage swap: two replicas each holding the map in memory would read each other's writes stale, so
every site becomes a row-level read or write. It is not planned as one slice; the order is its own
decision, to be taken with the owner before any code.

**2026-12-05 - the order is decided** ([decisions](../decisions/owner-decisions-of-2026-12-05.md)): the
index, the upload sessions and the live segments move to Postgres so that two versions run at once
(several pull requests), not a single-writer handover.

**2026-12-05 - the owner's decision, and slice 1 built.** The gap is closed architecturally: the
state moves into Postgres so the old and the new container can serve at once, with no handover, no
downtime window and no timer ([the design and the slices](../services/media-service.md#moving-the-state-to-postgres-owner-2026-12-05)).
**Slice 1, the index**, is built: two tables (migration `001_media_index.sql`, additive), every read
and write in a section that one advisory lock orders, so two replicas behave as one process; the JSON
file stays as the rollback snapshot, imported at boot only when a build without Postgres wrote it,
ONCE (an `import` mark in Postgres), and over rows it never saw MERGED against the base file beside
it (only what that build changed is applied) - no refusal left for a human, short of a lost base.
The service stays `exclusive` until the last slice. **Left, in order:** (3) the upload sessions and the
legacy chunk route, staged parts to the object store; (4) the live segments, to the object store under a prefix the backup
excludes ([decided 2026-12-05](../decisions/owner-decisions-of-2026-12-05.md), item 11: Postgres would
put replays in the backup D2 forbids); (5) the flip: drop the JSON snapshot and
the per-replica mounts, turn the label to `overlap` - which also closes the one erasure window the
roll-forward merge leaves (an upload a pre-Postgres rollback accepted on a pre-erasure token,
[named](../services/media-service.md#moving-the-state-to-postgres-owner-2026-12-05)). Reading owed on the first release carrying slice
1, on dev before the stable: the boot's `[INDEX] ... imported as the truth` WARN once on each estate,
then `loaded from Postgres` with `the one already imported` or a stamped file and no import at the next
deploy, no `[INDEX]` ERROR, and the p95 of `GET /api/media/:id` on dev against the release before (the
lock serialises every read's section: the one number this design has not measured).

**2026-12-06 - slice 2, the process-local ledgers, built.** The two daily budgets' reservations and the
uploads in flight are rows of `media_upload_ledger` (migration `002_media_upload_ledger.sql`, additive),
written in the SAME section as the check, so two replicas can never both pass one budget. A row of a
process that died is released by a FACT: each replica holds a session advisory lock on its boot id, a
section deletes the rows of a boot whose lock is free, and a replica that loses its lock (a Postgres
restart, a dropped connection) exits, so a free lock always means a gone process
([the decision and why](../services/media-service.md#slice-2-the-upload-ledger-built-2026-12-06): direct
connection, no pooler; a reconnect under the same boot id was refused as a race). Left: slices 3, 4, 5.
Reading owed on the first release carrying it, on dev: the boot's `[LEDGER] boot N holds its liveness
lock`, no `[LEDGER] ... released` WARN across an ordinary deploy (the old replica's orderly stop deletes
its own rows), and the same `GET /api/media/:id` p95 reading (a download's section reads neither the
ledger nor `pg_locks`: only the sections that judge a budget or an upload in flight do).

**2026-12-06 - slice 3, the upload sessions, built.** A resumable session and its received parts are
rows (`media_upload_sessions`, `media_upload_session_parts`, migration `003_media_upload_sessions.sql`,
additive) and each staged part an object of its own under `upload-staging/` (one per attempt, not S3
multipart: S3 refuses parts under 5 MiB and a reel's are 1 MiB), so any replica takes the next part or
runs the `complete`. A `complete` claims the session with its boot, and the claim binds exactly while
that boot's liveness lock is held; the session's budget is a ledger row owned by the SESSION
(`session_id`), deleted by the next ledger section once the session ends
([the design](../services/media-service.md#slice-3-the-upload-sessions-built-2026-12-06)). The
`media_upload_sessions` volume is no longer written (emptied at boot; its mount goes with slice 5).
**Left, in order:** (4) the live segments - whose "prefix
the object backup excludes" this slice found the backup cannot honour (a restic copy of Garage's raw
data volume excludes no key prefix), a mechanism to decide with that slice; (5) the flip. Reading owed
on the first release carrying it, on dev: a resumable upload (a chat reel, and a post photo, the
single-block kind) completing with its parts sent across a deploy; no `[SESSIONS]` ERROR and no
`Upload staging ... not removed` WARN; the boot's `removed N file(s) of upload sessions` line once,
then never again; the admin panel's `uploadStagingCount` back to 0 once the uploads settle; and the
concatenation against Garage itself, the one call the specs stub.

**2026-12-07 - slice 3b, the legacy chunk route, built.** `upload/chunk/init`, `:id`, `:id/complete` and `DELETE :id` keep their wire contract and run on the session rows: a chunk session is a `media_upload_sessions` row with `part_bytes = 0` and its chunks are rows of `media_chunk_upload_parts` (migration `004_media_chunk_uploads.sql`, additive), each chunk an object under `upload-staging/`, so any replica takes a chunk or runs the `complete` and a restart forgets nothing; `chunks_temp`, `chunkOwners` and the `.done` memos are gone from the code; open chunk sessions are capped per member (`MEDIA_CHUNK_SESSION_MAX_OPEN`, default 8) from durable state, the other resumable caps (staged-bytes ceilings, per-IP) are not applied to them, a gap of about 800 MB of staging per member left because the current client never opens more than one ([the design](../services/media-service.md#slice-3b-the-legacy-chunk-route-built-2026-12-07)). Reading owed: [an upload over 8 MiB crosses a release](reading-owed-an-upload-over-8-mib-on-dev-crosses-a-release.md).

**2026-12-07 - slice 4, the live segments, built.** `LiveSegmentStore` is an S3 client; the segments
(`live/<liveId>/<name>`) live in bucket `canari-live` on a SECOND Garage node, `garage-live`, with its
own volumes `garage_live_meta` and `garage_live_data`, which the backup allowlist never names (the
decided "prefix the backup excludes" cannot exist: the backup copies Garage's raw data volume, so the
exclusion is a node, asserted by `backup-sources.test.sh`). No new secret: it reuses the media node's
`GARAGE_*` values. The boot moves any old `live_segments` file into the node (the mount stays for it
until slice 5) and logs `legacy volume moved into the live node: imported=N skipped=N failed=N`
([the design](../services/media-service.md#slice-4-the-live-segments-in-their-own-object-store-built-2026-12-07)).
**Left:** (5) the flip, which must also revisit the legacy import's boot `rm -rf .staging` (two booting replicas share that directory). Reading owed on the first release carrying it, on dev: `garage-live` healthy;
the boot's `[LIVE_STORE] created bucket` and `imported=N skipped=0 failed=0`, then `imported=0` at the
next deploy; no `[LIVE_STORE]` ERROR; a real live served and trimmed, the replay purge's `remaining=0`,
and `live/` absent from the main Garage; the restic snapshot holding no `garage_live_*` volume. Garage
itself is the one thing the specs stub.

**Read on dev 2026-12-06, `1.9.0-alpha.5`, slice 3: PASS** ([sitting](../device-verification.md#the-readings-of-2026-12-06-190-alpha5-100900005-native-sqlite-354-the-boot-pull-the-mention-list-a-swipe-from-recents-the-media-sessions)). A post photo went archive, single-block; a 10.7 MB chat video went ephemeral, segmented-v1, 11 parts, handed over, completed; no `[SESSIONS]` ERROR, no staging WARN. **Still owed:** the CanaReels chat-reel path, and the parts sent across a deploy.
