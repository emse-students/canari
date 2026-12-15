# Switching on the reconciler and the classification pass

Owner request, 2026-12-15: the orphan objects and the unclassified entries of production are to be dealt with in the next
days. Two switches do it: `MEDIA_ORPHAN_RECLAIM_APPLY` (media-service, the orphan reconciler) and `MEDIA_CLASSIFY_APPLY`
(social-service, the classification pass). Both default OFF; neither is flipped until every step below has passed.
The mechanisms and their reasons are in [media-service](../services/media-service.md#reclaiming-stored-media-reliable-deletes-and-two-reconcilers-owner-2026-12-09);
the checklist that made them safe is the [backlog entry](../backlog.d/media-retention-reclaim-and-legacy.md).
Nothing here touches `MEDIA_DELETE_OUTBOX_APPLY` or `MEDIA_RECLAIM_APPLY`: they stay off (their items (c) and (e) are open).

**What the two switches can destroy.** The reconciler registers an object that has no index entry as an ownerless,
unclassified, private entry (it deletes only settled tombstones). The classification pass then decides a class from the
rows that cite each entry; only `ephemeral` ends in a delete, and only through the ordinary idle sweep, after the idle
window counted FROM THE REGISTRATION. A citation missed by the pass is therefore the one way a file is lost, which is
why the rehearsal below plants every kind of citation.

## 1. Rehearse on dev, at least 24 hours ahead

The reconciler ignores an object younger than its grace (twice the upload-session TTL, 24 hours by default), so the
seed must be planted a day before the reading. On dev (fictional data only), seed and write down the ids:

| Seed | Expected outcome |
| --- | --- |
| One object in storage with NO index entry, older than the grace | Dry run counts it as `untracked`. After the apply it is REGISTERED (`registered 1`), unclassified, not public; never deleted |
| Unclassified entries (old `lastAccessAt`), each cited by exactly one thing, below |  |
| ... cited by a social row (a post, a form image, a community image) | Classified `archive` or `association`, never `ephemeral` |
| ... cited by `dm_groups.imageMediaId` (chat-delivery, a group avatar) | `archive`: the id comes from `POST internal/media-references` |
| ... cited by `association_documents` | `association` |
| ... cited by a reel post | `skip-reel`: left for the reel flow |
| ... cited by nothing and idle over 90 days (with a recorded size) | `ephemeral`, counted in `ephemeralDueNow` with its bytes |
| ... cited by nothing and read recently | `ephemeral` by the pass, but NOT swept: the idle clock starts at the last read or at the registration, never at the object's age |
| ... cited by nothing, no recorded size | `ephemeral`, counted in `unmeasured`, never as `0` bytes |

Then, in this order, with the switches set on dev:

1. Dry run of the reconciler: `POST /api/media/internal/reclaim-orphans` with `{"apply":false}` (inside the media-service
   container, with the internal secret, like the classification route in the media-service page). Read `untracked`,
   `tombstoned`, `deferred`.
2. Dry run of the pass: `POST /api/internal/media/classify-unclassified` with `{"scope":"all"}`. Read `counts`, `bytes`,
   `unmeasured`, `ephemeralDueNow`, `ephemeralDueNowBytes`, `ephemeralDueNowUnmeasured`: every row of the table above must
   come out as written. A cited seed that reads `ephemeral` is a blocker: stop, nothing goes to production.
3. Flip `MEDIA_ORPHAN_RECLAIM_APPLY=1` and `MEDIA_CLASSIFY_APPLY=1` on dev, restart (order in step 3), apply both, and
   read that the registered object is unclassified, then classified, then still present until its idle window runs out.
4. Read the next hourly sweep: the observatory's `overdueCount` and `overdueBytes` must equal what the dry run announced
   as due, and nothing cited is among them.

## 2. Before anything on production

- A `\copy` snapshot of the media-service index rows concerned (`media_index_entries`: the unclassified ones, the ones
  the dry run lists), written OUTSIDE the repository, kept until the work is read and a week past it:
  `\copy (SELECT * FROM media_index_entries WHERE ...) TO 'snapshot.csv' CSV HEADER` from a psql session on the
  production host.
- A COPY of every object the dry run lists as due for deletion (`ephemeralDueNow`), into a quarantine location on the
  storage side that is not read by the application, KEPT 14 DAYS before the first sweep may take them. Restoring is a
  copy back under the same key plus its index row from the snapshot.
- The dry runs on production (both), read by a human: the counts must look like garbage (19 orphans, a few hundred
  unclassified entries), never like the whole index. The pass logs one line per table with its duration: record them,
  they are the per-table scan cost that backlog item (e) asks for.
- Pick the hour: AVOID 03:27 (the daily public-image reclaim), 03:30 (the backup) and :41 of every hour (the outbox drain).
  The reconciler runs at the end of each hourly sweep, so an apply restart is best made just after a sweep line.

## 3. Switching on, on production

1. Set the two values in the production host's `infrastructure/.env` (`MEDIA_CLASSIFY_APPLY=1`, `MEDIA_ORPHAN_RECLAIM_APPLY=1`).
   Deploys now CARRY them over (`host:` rows of `env-manifest.tsv`); a value that does not match
   `[A-Za-z0-9._:/-]{0,64}` is dropped by the next render, with a note.
2. Restart SOCIAL-SERVICE first, then MEDIA-SERVICE. Wait for the `[RETENTION]` line of the media service (its durations
   are read) before the next step; the classification only writes through a media service that is up.
3. Apply the classification pass (`apply:true`, `scope:"all"`). Read the `[MEDIA-CLASS]` lines: `ephemeral N asked, M changed`.
   It is idempotent: a second run changes nothing.
4. Wait for the next hourly sweep and read `[ORPHAN_RECLAIM] applied: untracked N ..., registered N`. `registered` must equal
   `untracked` of the dry run; `deleted` is only for settled tombstones.
5. Check between steps, each time: the observatory's `unclassifiedCount` falls by what the pass classified, `overdueCount`
   and `overdueBytes` equal the announced due count (floor by the unmeasured entries), no cited id is overdue.
6. For 14 days: watch the `[SWEEP]` lines and any 404 or 410 on a member read. A report of a missing file is answered from
   the quarantine copy and the `\copy` snapshot.

## Rollback

Unset the two values and restart: both mechanisms go back to a dry run at once. A registered entry stays unclassified and
private, which the sweep never takes; a classified entry keeps its class until a reclassification (or the quarantine
restore for a swept object).

## What this does NOT cover

- The delete outbox and the public-image reclaim (`MEDIA_DELETE_OUTBOX_APPLY`, `MEDIA_RECLAIM_APPLY`): backlog items (c) and (e).
- An account erasure cannot reach a registered orphan: its owner is unknowable. It is released only by the idle sweep.
