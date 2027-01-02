## P2 - Media storage: read the clean-up on dev, then switch the delete and reclaim jobs on

target: 1.12.6

### P2 - read the media re-upload on dev

Built ([re-upload](../services/media-retention.md#re-upload-after-a-retention-purge)); the lead reads it the day its pre-release is on dev: purge a test media by retention, reopen it from a device holding the copy (the original message shows it again), then reopen a manually deleted one (it stays gone). A restore of a copy over one request (8 MiB) is dropped, lead, 2027-01-01 ([decisions](../decisions/2027-01-01/the-leads-decisions-of-2027-01-01.md)).

### P2 - read the dry runs on dev, then flip the delete and reclaim switches

Nothing buildable is left: the mechanisms, their dry runs, their on-demand routes and their reports are built ([protocol](../services/media-reclaim-and-erasure.md#reclaiming-public-images-and-vault-documents-deletes-are-reliable), [runbook](../runbooks/media-reclaim-switch-on.md)). All of it is the lead's, on dev on `1.12.6-alpha.1` or later (lead decision 2027-01-01), on production once a stable carries it. Three switches: `MEDIA_DELETE_OUTBOX_APPLY` and `MEDIA_RECLAIM_APPLY` (social-service), `MEDIA_ORPHAN_RECLAIM_APPLY` (media-service). The on-demand routes and the report fields below need the release that carries them.

**Before anything, read-only SQL** in a psql session on the dev database. The queue: `SELECT reason, vault, count(*), count(*) FILTER (WHERE attempts > 0) AS failing, max("lastError") FROM media_delete_outbox GROUP BY reason, vault;`. The index: `SELECT entry->>'publicAsset' AS public, entry->>'retentionClass' AS class, (entry->>'purgedAt') IS NOT NULL AS purged, (entry->>'deletePending') IS NOT NULL AS owed, count(*) FROM media_index_entries WHERE entry IS NOT NULL GROUP BY 1, 2, 3, 4;`. Every later count is checked against these two: a forecast near the size of the index is a stop.

**The three dry runs**, each with the [runbook's call shape](../runbooks/media-reclaim-switch-on.md#running-the-commands-read-this-first) and body `{}` (`apply` absent is a dry run even with the switch on):

1. social-service, `internal/media/drain-outbox`. Log: `[MEDIA_JOB] drain-outbox requested, dry-run`, `[MEDIA_OUTBOX] dry-run page of N row(s)`, one `[MEDIA-CLASS] scanned <table> (<label>) in N ms` per table, `delete preview asked for N id(s)` (media-service), `[MEDIA_OUTBOX] would delete (N): ids`, then `[MEDIA_OUTBOX] drain done:` with `"applied":false`. `waiting` is the queue's row count; of the page, `wouldDelete` (split by cause code in `wouldDeleteByCause`), `keptCited` (split in `citedBy`), `alreadyGone`, `refused`, `pinned`, `unchecked` and `undecided` add up to `queued`. `unchecked` is 0, `scan.failed` is empty, `failed` is 0. Check a few `wouldDeleteIds` in the index: each is `publicAsset` (or class `association` for a vault row) and no row names it. One page holds 200 rows: while `next` is not null, call again with `{"after":"<next>"}` (your own cursor, the hourly dry run does not move it).
2. social-service, `internal/media/reclaim-public-images`. Log: `[MEDIA_RECLAIM] start, dry-run`, `[MEDIA_RECLAIM] would queue (N): ids`, `[MEDIA_RECLAIM] done:`. `listed` equals the live public images of the second query, and `cited + tooYoung + unreferenced = listed` (`undecided` is 0). `unreferenced` must look like garbage; `cited` of 0 with a non-zero `listed` is a stop.
3. media-service, `api/media/internal/reclaim-orphans` with `{"apply":false}`. Log: `[ORPHAN_RECLAIM] run started (dry-run)`, `would register N untracked object(s)`, `would delete N tombstoned object(s)`, then `dry-run: listed N, ignored (live, young, delete owed, undated, not a media id), untracked N, tombstoned N`. The ignored counts plus `untracked` and `tombstoned` add up to `listed`; `live` is most of the bucket.

**Then flip** on dev (recreate, never restart, [runbook](../runbooks/media-reclaim-switch-on.md#3-switching-on-on-production)) and repeat each call with `{"apply":true}`: the drain logs `[MEDIA_OUTBOX] <id> deleted (<reason>, attempt N)`, the reclaim `[MEDIA_OUTBOX] queue N delete(s)`, the reconciler `applied: ... registered N, deleted N, failed 0`. Also read one failed delete that recovers (media-service stopped during one drain: `delete failed, attempt 1, retried later`, then deleted after the backoff of 30 minutes per attempt) and a sealed group picture set, replaced and removed: its object is `ephemeral` and swept.

**The classification pass** (already unblocked, [runbook](../runbooks/media-reclaim-switch-on.md)): `{"scope":"all"}` as a dry run, read the per-class bytes, then apply as a separate step under `MEDIA_CLASSIFY_APPLY=1`.

**Waiting on a production reading, (e):** the reference scan casts every non-`bytea` column to text, one query per table, and the drain runs it once per 10 ids. Read `scan.totalMs` and `scan.slowest` on production's first dry run; a change to the scan waits for that number. **Decided 2027-01-02:** the scan stays once per 10 ids until then; a per-page scan would hold the page's per-id locks and make writers wait.

Documented residual: the reconciler registers an object no entry names as ownerless, unclassified and private; an account erasure cannot reach it, only the idle sweep once a class is decided.

### P2 - read the media tombstone setting on dev

Built, the last of the retention durations ([retention-settings](../retention-settings.md#the-media-tombstone-the-last-one-2026-12-31), core migration 059): every duration is now an admin setting. The lead reads it the day its pre-release is on dev: set `retentionMediaTombstoneDays` to 1 at `/admin/platform` (the page shows "pas encore appliqué" until media-service re-reads, then not), purge a test media by retention, and read its index entry (`tombstoneExpiresAt` one day after `purgedAt`); an older tombstone keeps its 90 days. Then put the value back to 90. Constants by decision ([decisions](../decisions/owner-decisions-of-2026-11-19.md)): TTLs of seconds to hours, organiser-chosen per-form and per-space durations, backups, and ([lead, 2026-12-31](../decisions/retention-expiry-by-trigger.md#chat-delivery-keeps-its-constant-windows-lead-owner-away-reversible-2026-12-31)) chat-delivery's windows.

### P3 - remove the orphan volumes (host, the lead's)

The legacy index import is gone from the code ([media state](../services/media-state-postgres.md#moving-the-state-to-postgres-owner-2026-12-05)). Left, on dev then production once a release carries it and its backup ran once without the member: remove the orphan named volumes `live_segments` and `media_upload_sessions` (owner's yes, 2026-12-07), ONLY those two names, each after `docker volume inspect` shows no container using it. `media_meta` is NOT approved, parked in [open-questions](../open-questions.md#decision-owed---remove-the-orphan-media_meta-volume-parked-2027-01-01). Never a data volume.
