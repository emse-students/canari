# media-service state in Postgres, and the rolling deploy

## Purpose

Everything media-service must remember lives in the estate's Postgres or its object stores, never in a
process or on a volume, so the old and the new container serve at the same time during a deploy
(`canari.deploy.replace: overlap`). This page is the mechanism: the index section, the upload ledger, the
liveness lock, the session tables and the boot import of a pre-Postgres file.

## Where it lives

| What | Where |
| --- | --- |
| The section, the index, the ledger, the import verdict | `apps/media-service/src/media/media-index.ts`, `media-index-postgres.ts`, `media-index-memory.ts` (the in-memory twin every spec uses) |
| Tables | `src/migrations/001_media_index.sql` (`media_index_entries`, `media_erased_owners`, `media_index_marks`), `002_media_upload_ledger.sql` (`media_upload_ledger`, sequence `media_replica_boot_seq`), `003_media_upload_sessions.sql` (`media_upload_sessions`, `media_upload_session_parts`, ledger `session_id`), `004_media_chunk_uploads.sql` (`media_chunk_upload_parts`), `005_media_upload_ticket.sql` (`media_upload_sessions.ticket_hash`); `src/baseline/baseline.sql` |
| Session store | `upload-session-store.ts`, `upload-session-store-postgres.ts` |
| Live segment store | `live-segment-store.ts` (S3 client over the `garage-live` node) |
| Rolling deploy | `infrastructure/lib/rolling.sh` (`HANDOVER_SERVICES`, `ROTATION_SIDE_SERVICES`), compose labels `canari.deploy.replace: overlap`, `canari.deploy.rotation: frontend:3011,mesh:3011` |

## How it works today

### Moving the state to Postgres (owner, 2026-12-05)

| State | Where |
| --- | --- |
| Every object's class, owner, clocks, holds, tombstones | `media_index_entries` (one jsonb document per entry), read by every route |
| The erased-owner record | `media_erased_owners` |
| Daily-budget reservations and uploads in flight | `media_upload_ledger` |
| Upload sessions, received parts, open-session caps | `media_upload_sessions`, `media_upload_session_parts` |
| Staged bytes of sessions and chunks | the media object store under `upload-staging/<session>/` |
| Legacy chunk uploads | `media_upload_sessions` with `part_bytes = 0`, `media_chunk_upload_parts` |
| Live segments | second Garage node `garage-live`, bucket `canari-live` |
| Pre-Postgres JSON file `media_meta/media_metadata.json` | GONE (2026-12-26): no mount, no read, no backup; the `import` mark in `media_index_marks` is checked at boot instead (below) |

An entry stays ONE jsonb document because the service reads and writes whole entries and columns would turn every
new class into a migration. A NULL `entry` (or `erased_at`) is a REMOVAL, never a deleted row.

**The section is the whole design** (`meta.section(body)`): ONE transaction takes
`pg_advisory_xact_lock(MEDIA_INDEX_LOCK)`, applies every row whose `seq` is above this replica's watermark to the
replica's map, runs the synchronous `body`, and writes the rows the body changed with `seq = max + 1` before
COMMIT. `seq` order is commit order, so two replicas behave as one process serving both request streams and any
"in the same synchronous run" argument holds across processes. Consequences in the code:

- The map is a Proxy that throws `IndexOutsideSectionError` outside a section, and entries are deep-frozen: a
  change is copy-on-write `putItem`, an in-place edit is a TypeError. Writes go only through `putItem`,
  `removeItem`, `putErasedOwner`, `removeErasedOwner`, which check key shape (uuid, 64-hex) beside the write.
- A body that throws, returns a promise, or whose transaction fails restores every changed key (undo log) and
  commits nothing; the watermark moves only on commit.
- An `await` between two sections is a point where another replica may write, so every second section RE-JUDGES
  what the first read (the reel purges restore a tombstone only if it is still the one they placed, by value).
- A wait for the lock is bounded (`SET LOCAL lock_timeout = '5s'`: the request fails, logged, not retried); the pool
  sets `idle_in_transaction_session_timeout = 30s`; a session the server ends is logged at ERROR and destroyed.
- A read is ONE section (`judgeOwnEntry`); its access clock is a second section (`recordAccess`) whose failure is an
  ERROR line, never a 500 over bytes already served, and never re-creates or revives an entry.
- A registration that fails deletes its stored object at once (ERROR; a failed delete too is a second ERROR naming the
  object untracked), so no blob exists that no entry names.
- Removal rows are reaped after 7 days (`REMOVAL_ROW_KEPT_MS`); correctness rests on a `reaped` mark: a replica whose
  watermark is below it reloads every live row (one WARN). The highest-`seq` row is never reaped.

**The upload ledger** (`media_upload_ledger`): reservations of the two daily budgets (`member-upload`, `chat-reel`)
and `upload-in-flight` rows (with the credential's mint time) are rows keyed by the owner's PSEUDONYM and the writing
replica's BOOT, written in the same section as the budget check, so two replicas never both pass one budget. Only a
section that asks reads it (`section(body, { ledger: true })`); `ledgerRows`/`reserve` throw `LedgerNotLoadedError`
elsewhere. A release (`LedgerHandle.release()`) is idempotent and a one-way intent: inside a section it deletes the row,
outside one it joins the replica's pending releases written by the next section that commits.

**Liveness, not a clock, frees a dead process's rows.** At boot a replica takes the next `media_replica_boot_seq` value and
holds a session-level advisory lock (`MEDIA_LIVENESS_LOCK_NAMESPACE`, boot id) on a `pg.Client` of its own for its whole
life (`idle_session_timeout` and `statement_timeout` set to 0). Every ledger section first checks that its own lock is still
held (else `LivenessLostError` and the replica exits after one ERROR line), then ONE statement deletes ledger rows whose
boot's lock no session holds and reads the rest. A reclaimed row is one `[LEDGER] ... released` WARN; an orderly stop
(`releaseBoot`) deletes its own rows first, so that line means a process died uncleanly. A Postgres restart is a PAIR
of lines (the ERROR on the replica that lost its lock, then the reclaim WARN on the next reader). The liveness client takes
its credentials from the pool's resolved options (`livenessClientConfig`), because `pg-pool` keeps `password` and
`ssl.key` non-enumerable. A pooler in front of `auth_db` must route this one connection in session mode.

**Upload sessions** (state; routes are on [streaming upload](media-streaming-upload.md)). The session and each
received part are rows; each staged part is its own object `upload-staging/<session>/<index>-<uuid>` (chunks:
`c-<attempt>`), so a re-sent part switches a row to a new object and never rewrites bytes in place. The session's
budget reservation is owned by the SESSION (`media_upload_ledger.session_id`): the next ledger section deletes it once
the session is gone or completed. `init` judges the caps and inserts the row under `MEDIA_UPLOAD_SESSIONS_LOCK`, then
reserves the budget (`budget_pending` weighs only on the opener's caps until `settleBudget`). `complete` CLAIMS the
session (`completing_boot`): while that boot's lock is held a part or a disposal is `409`; a free lock means the process
is gone and the next caller takes the claim over. A second `complete` on the same replica awaits the first; on another it
is `409` with `code: 'upload-completing'`. `reclaimOwnStaleClaim` frees a claim of the caller's own boot when no
`complete` runs in the process. A registration releases the session's ledger rows in its own transaction
(`releaseSessionReservations`). Disposal deletes the row, then every object under the session's prefix; the hourly sweep
deletes `upload-staging/` objects whose session has no row. Legacy chunk uploads reuse all of it (`chunkInit`,
`chunkAppend`, `chunkComplete`, `chunkAbort`): the chunk's index is `MAX(part_index) + 1` under the session row lock,
chunk rows are exempt from the resumable caps, and open chunk sessions are capped per member
(`MEDIA_CHUNK_SESSION_MAX_OPEN`, default 8).

**Live segments** are not index entries (one every few seconds would rewrite the index); they live under
`live/<liveId>/<name>` on `garage-live`, a second Garage node with its own volumes that no backup script names, so replays
are never in a backup. `GARAGE_LIVE_*` configure it ([lives](lives.md), [live replays](../live-replays.md)).

### Slice 5: the flip (built 2026-12-07)

media-service is `overlap`: the new container starts beside the old one, both proxies take the old one out of rotation
through a side file (`ROTATION_SIDE_SERVICES="call-service media-service"`, rotation `frontend:3011,mesh:3011`, callers on
`http://mesh:3011`) and it drains (`drainOnSigterm`). `overlap` needs no writable volume: `media_upload_sessions` and
`live_segments` and `media_meta` are not mounted: the service has no volume at all.
The first deploy from a pre-Postgres build is a stop then a start: `replace_overlap` reads the running container's
`canari.deploy.replace` label for a service in `HANDOVER_SERVICES`; anything but `overlap` means a build that cannot
share state, so the service is recreated in place once; every later release overlaps.

**The JSON import is gone (2026-12-26).** Until then a file WITHOUT `postgresSeq` was imported once at boot (judged by
`importVerdict`, merged against a base file after a rollback). Both estates hold the `import` mark and their index, so the
import code, the `media_meta` mounts, the `snapshot` mark read and the volume archive in the backup scripts were deleted
(the `snapshot` row stays in the table, unread). **The gate that replaces it:** `judgeImportMark` (shared by both stores)
makes the boot REFUSE to start, with `ImportMarkMissingError` naming the fix, when `media_index_marks` has no `import` row:
this build would otherwise serve an index that never received the legacy file. A BRAND-NEW estate (no legacy file ever) uses the operator's one-shot `bun dist/cli/mark-fresh-index.js`
(`cli/mark-fresh-index.ts`, `judgeFreshMark`, step in [MIGRATION](../../../infrastructure/MIGRATION.md#5-first-deployment)): it refuses unless the index tables are
empty and the media bucket is empty (or the operator passes `--acknowledge-bucket-objects=N`, the count it prints), so an
empty index beside a populated bucket is never accepted silently. **Unindexed objects (what is true).** Nothing deletes
an object the index does not name AT THE MOMENT it is found: until the reconciler runs it answers 404, and with
`MEDIA_ORPHAN_RECLAIM_APPLY` on it is re-registered as an ownerless, unclassified, private entry (`orphan-reclaim.ts`),
kept. But that entry then enters the normal life of an entry: the classification pass decides its class from the rows
that name it, and the class's idle retention or the public-image and vault reclaim (delete outbox) CAN delete it, so
with the apply switches on an unindexed object can end up deleted. That is why the command refuses a non-empty bucket
without the exact count. The local stack and the CI boot have a second way: a fresh start is also allowed
when the database is EMPTY (no row at all) and `TYPEORM_SYNCHRONIZE=1` (the local stack and the CI boot, never an estate, refused
next to `NODE_ENV=production`): the boot then writes the mark with the digest `fresh-start`, so the next boot is judged like an
estate boot. A missing mark over rows is refused even with the flag; a local database from before this change refuses too, and the fix is to wipe the local database volume. The fix on an estate is to run the previous release once
(it imports and writes the mark) or to restore a database that carries the mark. An older backup archive that still holds
`media_meta.tar.gz` is tolerated: `restore.sh` and `restore-test.sh` ignore the member and say so in one log line
([backup](../infrastructure/backup.md)).

### Boot

`bootMediaIndex` refuses to start when `JWT_SECRET` is unset, builds a pool from `DB_*`, checks that the tables exist
(refusing and naming the migration file otherwise), refuses a database without the `import` mark (above), loads every live row. Deployed estates get the
tables from the deploy's migration step, which runs before any service is replaced; locally and in the CI boot
(`TYPEORM_SYNCHRONIZE=1`) the service applies its own idempotent `src/migrations` files under the same lock.

### Migration rules every file follows

- Additive only: a new table or nullable column, so the old build ignores it and a release rolls back with no schema step.
- `SET lock_timeout = '5s'` at the top; nothing that holds a long lock on a populated table.
- Idempotent (`IF NOT EXISTS`, upserts): the deploy ledger replays a file whose predecessor failed, and the local estate
  replays every replayable file at start (`infrastructure/local/migrations-local-replay.txt`, from
  `bun infrastructure/local/migration-class.mjs --write`).
- Anything destructive is HELD ([cicd](../cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)) and ships in a later
  release than the code that stopped reading what it drops.

## Rules in force

- Index state is read and written only inside a section, because a stale read must be impossible to write, not merely
  avoided.
- A liveness fact (a held advisory lock) frees a dead process's reservations, never a heartbeat or timer, because a
  clock would free rows of a live replica.
- A replica that loses its liveness lock exits, because "the lock is free" must always mean "the process is gone".
- A part is never rewritten in place, because a retry cut midway must leave the received copy intact.
- Staged objects are deleted by the fact that their session is gone, never by age while the session lives, because a
  part in flight must not be taken from under its PUT.
- An unreadable JSON file or base refuses the boot, because importing a guess would remove every row.
- A migration that drops or rewrites is held, because a rollback must stay possible.
- A pooler in front of `auth_db` must keep the liveness connection in session mode, because under transaction pooling the
  lock would not hold and nothing would fail loudly.

## How to verify

- `media-index.spec.ts`, `media-index-postgres.spec.ts`, `upload-session.service.spec.ts`, `byte-budget.spec.ts`,
  `live-segment-store.spec.ts` (all over the memory store); `media-index.integration.spec.ts` (real Postgres, run by
  `boot-nest-apps` with a skip refused); `deploy-replace.test.sh`, `deploy-rolling.test.sh`.
- Logs: `[INDEX]`, `[LEDGER]` (a reclaim WARN with no preceding ERROR on another replica means a process was killed).

## See also

[media-service](media-service.md) - [retention](media-retention.md) - [streaming upload](media-streaming-upload.md) -
[cicd](../cicd.md) - [docker](../infrastructure/docker.md) - [backup](../infrastructure/backup.md)
