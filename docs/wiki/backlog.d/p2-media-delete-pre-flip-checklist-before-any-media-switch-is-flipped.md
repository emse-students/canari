## P2 - Media deletes: the pre-flip checklist, all of it before ANY media switch is flipped

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

From the deep review of #4658. Every item lands BEFORE `MEDIA_DELETE_OUTBOX_APPLY` or any sibling media switch is flipped; the flip itself lands within `1.10.x` ([the dev run](reading-owed-media-reclaim-dev-run-then-flip-the-switches.md)). Until it, vault document deletes go dark (the outbox records, nothing applies).

- **(a) The unclassified-media pass** (`unclassified-media-pass.service.ts` ~272-275): drop the `data_type` filter, cast every non-bytea column `::text`, and name the excluded media tables explicitly instead of `NOT LIKE 'media\_%'`. Spec: an id found in an unknown column, in a nested jsonb, and in a text array is cited.
- **(b) chat-delivery**: a generic scan, or a test listing its text columns (`internal.controller.ts` ~1259), so a new column cannot hide a citation.
- **(c) `groups.controller.ts` ~588-616**: cite, write, re-cite, revert is a designed heal; reserve through media-service BEFORE the write.
- **(d) `media-delete-outbox.ts` ~350-352**: a per-chunk `try`, and store `lastError` on the failing row.
- **(e) Per-table scan cost**: measure it on production's first dry run, or scan once per batch.
- **(f) `ownedBy` clears reservations as a side effect**: add a non-citing variant for pure checks.
- **(g) The reconciler re-registers an ownerless object**: erasure reach (an erased owner's object must not come back).
- **(h) Stale docs**: "now deleted" is false until `MEDIA_DELETE_OUTBOX_APPLY=1`; the migration is 205, not 204 (also `account-erasure.coverage.spec.ts:56`); the wiki `media-service.md` ~2095 says "four switches"; add that an ended group's `imageMediaId` is never reclaimed.
