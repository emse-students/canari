# Orphans in storage get an automatic reconciler with an allowlist

Owner, 2026-12-09, stored media (charter principles 1, 2 and 8). An object the index does not know is registered as unclassified, never deleted; one tombstoned and still present is deleted only when it is UUID-shaped, older than the grace (twice the upload-session TTL) and settled, re-judged in the index's own section right before each delete. **Dry-run by default** (`MEDIA_ORPHAN_RECLAIM_APPLY=1` applies); each run emits a report line.

Mechanism and the readings owed: [media-service](../../services/media-service.md#reclaiming-stored-media-reliable-deletes-and-two-reconcilers-owner-2026-12-09).
