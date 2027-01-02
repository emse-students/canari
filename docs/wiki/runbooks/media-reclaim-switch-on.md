# Switching on the reconciler and the classification pass

Two switches deal with the orphan objects and unclassified entries of production: `MEDIA_ORPHAN_RECLAIM_APPLY` (media-service, the orphan reconciler) and `MEDIA_CLASSIFY_APPLY`
(social-service, the classification pass). Both default OFF; neither is flipped until every step below has passed.
The mechanisms and their reasons are in [media-service](../services/media-reclaim-and-erasure.md#reclaiming-public-images-and-vault-documents-deletes-are-reliable);
the checklist that made them safe is the [backlog entry](../backlog.d/media-retention-reclaim-and-legacy.md).
Nothing here touches `MEDIA_DELETE_OUTBOX_APPLY` or `MEDIA_RECLAIM_APPLY`: their dry runs and flips are written out in the backlog entry.

**What the two switches can destroy.** The reconciler registers an object that has no index entry as an ownerless,
unclassified, private entry (it deletes only settled tombstones). The classification pass then decides a class from the
rows that cite each entry; only `ephemeral` ends in a delete, and only through the ordinary idle sweep, after the idle
window counted FROM THE REGISTRATION. A citation missed by the pass is therefore the one way a file is lost, which is
why the rehearsal below plants every kind of citation.

## Running the commands (read this first)

Nothing here is reachable through nginx and the images carry no `curl`: every call runs INSIDE the service container,
with Bun, and the secret is read from the container's own environment (`INTERNAL_SECRET`, set in
`docker-compose.prod.yml` for both services). The ports are 3011 (media-service) and 3014 (social-service). The shape,
for the media-service, with `<route>` and `<json>` filled in:

```sh
docker exec <media-service> bun -e "const r=await fetch('http://localhost:3011/api/media/internal/<route>',{method:'POST',headers:{'content-type':'application/json','x-internal-secret':process.env.INTERNAL_SECRET},body:JSON.stringify(<json>)});console.log(await r.text())"
```

and for the social-service, `http://localhost:3014/api/internal/media/classify-unclassified`. Below, a call is named by its
route and body; "run it" means this shape. Container names are the ones `docker ps` shows on the host.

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

1. Dry run of the reconciler: media-service route `reclaim-orphans` with body `{"apply":false}` (the shape above). Read
   `untracked`, `tombstoned`, `deferred`.
2. Dry run of the pass: social-service route `classify-unclassified` with body `{"scope":"all"}` (no `apply`, so a dry run). Read `counts`, `bytes`,
   `unmeasured`, `ephemeralDueNow`, `ephemeralDueNowBytes`, `ephemeralDueNowUnmeasured`: every row of the table above must
   come out as written. A cited seed that reads `ephemeral` is a blocker: stop, nothing goes to production.
3. Flip `MEDIA_ORPHAN_RECLAIM_APPLY=1` and `MEDIA_CLASSIFY_APPLY=1` on dev, restart (order in step 3), apply both, and
   read that the registered object is unclassified, then classified, then still present until its idle window runs out.
4. Read the next hourly sweep: the observatory's `overdueCount` and `overdueBytes` must equal what the dry run announced
   as due, and nothing cited is among them.

## 2. Before anything on production

- **Read the estate's current values first** (the first deploy after this change freezes whatever is there, because the
  four switches became `host:` rows): `grep ^MEDIA_ infrastructure/.env` on the dev host and on the production host. A
  value other than empty or `1` is a mistake to fix BEFORE the merge deploys (the render warns, by key, and leaves it off).
- A `\copy` snapshot of the media-service index rows concerned (`media_index_entries`, the `entry` column is jsonb: the
  class and `lastAccessAt` are in it), written OUTSIDE the repository, kept until the work is read and a week past it:
  `\copy (SELECT media_id, entry FROM media_index_entries WHERE entry->>'retentionClass' IS NULL AND ...) TO 'snapshot.csv' CSV HEADER`
  from a psql session on the production host.
- **The safety net covers EVERY entry the apply will classify `ephemeral`, not only the ones due now**, because nothing
  holds the sweep back: an entry classified `ephemeral` is taken the hour its idle window is out. The dry run of the pass
  RETURNS (`ephemeralIds`) and LOGS (`[MEDIA-CLASS] would classify ephemeral (N): ids`, up to 300, the response holds the
  whole list) every id it would classify `ephemeral`, and `ephemeralDueNowIds` the subset due now. Copy the object of each
  `ephemeralIds` entry into a quarantine location on the storage side that the application does not read, and KEEP each
  copy until that entry's idle window runs out PLUS 14 days. The window is the one STAMPED on the entry at
  classification (`idleRetentionMs` in its `entry` jsonb, read from the snapshot after the apply), counted from its
  `lastAccessAt`: never today's `idleFileDays`, which an operator may change later. Restoring is a copy back under the
  same key (the index row is read from the snapshot).
- **Registered orphans are covered the same way, from the reconciler's dry run**: the route `reclaim-orphans` with
  `{"apply":false}` returns `toRegister` (id, size, age) and logs `[ORPHAN_RECLAIM] would register N untracked
  object(s): ids`. These objects have no index entry yet; once registered (and classified `ephemeral`) they are due
  `idleFileDays` (90 by default, 45 on dev) after the REGISTRATION. Copy every `toRegister` object into the same
  quarantine and keep it until its stamped window (as above, from the registration) + 14 days. An object that is not
  copied is not registered: leave `MEDIA_ORPHAN_RECLAIM_APPLY` off until it is. An orphan that appears AFTER the switch
  is on is registered by the next hourly sweep and reaches `ephemeral` only through a pass run: the dry run of THAT pass
  lists it in `ephemeralIds`, so copy from that list (the object is due a whole window after its registration, which
  leaves the time).
- The dry runs on production (both), read by a human: the counts must look like garbage (a handful of orphans, a few hundred
  unclassified entries), never like the whole index. The pass logs one line per table with its duration: record them,
  they are the per-table scan cost.
- Pick the hour: AVOID 03:27 (the daily public-image reclaim), 03:30 (the backup) and :41 of every hour (the outbox drain).
  The reconciler runs at the end of each hourly sweep, so an apply restart is best made just after a sweep line.

## 3. Switching on, on production

1. Set the two values in the production host's `infrastructure/.env` (`MEDIA_CLASSIFY_APPLY=1`, `MEDIA_ORPHAN_RECLAIM_APPLY=1`).
   Deploys now CARRY them over (`host:` rows of `env-manifest.tsv`); a value that does not match
   `[A-Za-z0-9._:/-]{0,64}` is dropped by the next render, and any value other than empty or `1` raises a `::warning::`
   naming the key (a switch is ON only when it is exactly `1`).
2. RECREATE, never `restart`: `docker compose up -d --no-deps social-service`, then the same for `media-service` (a
   `restart` does not re-read `.env`, so the container would keep the old value). Wait for the `[RETENTION]` line of the
   media service (its durations are read) before the next step; the classification only writes through a media service
   that is up.
3. Apply the classification pass (body `{"apply":true,"scope":"all"}`). Read the `[MEDIA-CLASS]` lines:
   `ephemeral N asked, M changed`. It is idempotent: a second run changes nothing. **Then diff its `ephemeralIds` against
   the dry run's** (the apply reads the index again, so an entry may have come in between): copy every extra into the
   quarantine AT ONCE, the ones in `ephemeralDueNowIds` first, since those are swept at the next hourly sweep.
4. Wait for the next hourly sweep and read `[ORPHAN_RECLAIM] applied: untracked N ..., registered N`. `registered` must equal
   `untracked` of the dry run; `deleted` is only for settled tombstones.
5. Check between steps, each time: the observatory's `unclassifiedCount` falls by what the pass classified, `overdueCount`
   and `overdueBytes` equal the announced due count (floor by the unmeasured entries), no cited id is overdue.
6. For 14 days: watch the `[SWEEP]` lines and any 404 or 410 on a member read. A report of a missing file is answered from
   the quarantine copy and the `\copy` snapshot.
7. **Once `MEDIA_DELETE_OUTBOX_APPLY=1`, do not deploy during a drain** (at :41, or an on-demand one): an apply chunk holds a transaction across the reserve call and the re-scan, and a migration touching `media_delete_outbox` would hit its 5 s `lock_timeout` and abort the deploy (fails closed; a rerun fixes it).

## Rollback

**Unsetting the two values does NOT stop the sweep of entries already classified `ephemeral`**: the class lives in the
index, the sweep reads the index, and no switch gates the idle sweep. Unsetting them only stops FURTHER classification and
registration (both go back to a dry run once the services are recreated, step 3.2). What stops a classified entry from
being swept is reclassifying it. The route is `retention-class` (media-service container); `archive` is never idle-swept,
so, for the ids of the dry run's `ephemeralIds` and the registered `toRegister` ids (or the ids read from the snapshot),
in batches of at most 500 (the shape above, with the route `retention-class`):

```sh
docker exec <media-service> bun -e "const r=await fetch('http://localhost:3011/api/media/internal/retention-class',{method:'POST',headers:{'content-type':'application/json','x-internal-secret':process.env.INTERNAL_SECRET},body:JSON.stringify({mediaIds:['<id>','<id>'],retentionClass:'archive'})});console.log(await r.text())"
```

The answer is `{"changed": N}`. N must equal the ids sent. **A lower N means some entries were already swept** (or
purged, or unknown): find them in the media-service log (`Retention delete <id>: class ephemeral ...` lines) and restore
each from the quarantine copy (a copy back under the same key, its index row from the snapshot). The call does not
return an entry to unclassified (no route does): a reclassified entry is simply kept, and re-evaluated by hand.

## What this does NOT cover

- The delete outbox and the public-image reclaim (`MEDIA_DELETE_OUTBOX_APPLY`, `MEDIA_RECLAIM_APPLY`): the backlog entry.
- An account erasure cannot reach a registered orphan: its owner is unknowable. It is released only by the idle sweep.
