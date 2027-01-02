# media-service: reclaiming stored media, and an erased owner

## Purpose

Two things that delete or refuse on purpose: the reconcilers that reclaim objects nothing cites (public
images, vault documents, orphans, unclassified entries), and the rule that an erased account registers
nothing afterwards. Retention classes themselves are on [media-retention](media-retention.md).

## Where it lives

| What | Where |
| --- | --- |
| Erased-owner record and refusal | `apps/media-service/src/media/erased-owners.ts`, `user-id.ts`; `media.service.ts` (`removeAllOwnedBy`, `admitUploader`, `registerUnlessErased`, `forgetLapsedErasedOwners`, `reapplyErasures`) |
| Member-token dating of a form file | `access-token.ts` (`datingAccessToken`), `media.controller.ts` |
| Orphan reconciler | `orphan-reclaim.ts`, `media.service.ts` `reclaimOrphans` |
| Public-asset delete, reservation, ownership | `media.service.ts` (`removePublicAssets`, `reserveAssetDeletes`, `retryPendingDeletes`), routes `internal/public-asset-delete`, `public-asset-reservation`, `owned`, `owned-public`            |
| Delete outbox, daily public-image reclaim | `apps/social-service/src/internal/media-delete-outbox.ts` (`queueMediaDeletes`, `MediaDeleteOutbox.drain`, `@Cron('41 * * * *')` and `@Cron('27 3 * * *')`) |
| Classification pass | `apps/social-service/src/internal/unclassified-media-pass.{controller,service}.ts` |
| Ownership of public uploads | `apps/social-service/src/internal/public-media-ownership.ts` |

## How it works today

### An erased owner registers nothing (2026-11-24)

`DELETE /api/media/internal/users/:userId` (core-service's erasure queue) first records the erasure, then
deletes what the account owned (`removeAllOwnedBy`), then ends the account's upload sessions and chunk
uploads (`cancelAllOwnedBy`, completed ones included). It answers 2xx only once the record is committed, `400
USER_ID_INVALID` for an id no account could carry (`user-id.ts`, kept byte-identical with core's), and `503`
while any delete failed (the queue retries).

**The record** is `erasedOwners[key] = now` in the index (table `media_erased_owners`), written in the same
index section that starts the erasure. `key = HMAC-SHA256(K, ownerId)` with `K = HMAC-SHA256(JWT_SECRET,
"canari/media/erased-owner/v1")`: a pseudonym, not the id, because ids guessable from the school directory would
be re-identified by hashing the list; its own derivation label, because one key signs one kind of thing.
Every later call rewrites the time.

**What it refuses is what dates from before the call, never the person** (core lets a person sign in again under
the same id once every erasure job is done): an access token whose `iat` is before `erasedAt` (compared at the
second; a token with no `iat` is judged old), and an upload session whose `createdAt` is before it
(compared at the millisecond).

**Every registering path reads it** (`admitUploader`, `registerUnlessErased`): `POST upload`, `upload/public`,
`upload/chunk/init` and `complete`, `upload/session` init and `complete`, `internal/form-file`. Refused at
admission before the store; if it is discovered at registration the stored object is deleted. Not gated
because they register nothing: a part `PUT`, a claim, a hold, a class change, a download.
The refusal is `OwnerErasedException`: `410`, `code: OWNER_ERASED`, one `[ERASED_OWNER]` warn with an
8-character id prefix; the app reads the code (`uploadRefusalCause` -> `refused`) so its outbox does not retry.
A form file is dated by the member's forwarded token (verified here: signature, type `access`, subject equal
to the `ownerId` named; only its `iat` is used, never its expiry); no usable token means undated, judged old,
refused only for an erased owner.

**Nothing is left untracked.** A refused object whose delete fails gets an ownerless tombstone with
`deletePending: true` that the hourly sweep retries until the store confirms. An object a session stored
under its intended id and never registered is deleted when the erasure or a refusal ends the session.
Live segments carry no owner here: social-service ends the broadcaster's live (`endReason: erased`), refuses
ingest on an ended live (`410 LIVE_ENDED`) and the orphan reaper takes any straggler ([lives](lives.md)).

**How long it is kept** (`erasedOwnerKeptMs`): the larger of core's access-token lifetime plus skew and the
upload session window, today 24 h after the latest call; the hourly sweep drops a record only past that AND with
no upload still running that the record would refuse (`upload-in-flight` ledger rows,
[state](media-state-postgres.md)). Removal rows are reaped after 7 days.

**Boot re-application.** `reapplyErasures` erases again, at every boot, any entry of an owner whose record is at or
after the entry's creation, which repairs an erasure whose deletes failed.

### Reclaiming public images and vault documents (deletes are reliable)

Every destructive step has an allowlist, durable state, a dry run, a log line and a test that a referenced
object survives and a failed delete is retried.

- **Outbox.** Code that makes a stored image or vault document useless calls `queueMediaDeletes` (an
  idempotent insert into `media_delete_outbox`, in the caller's transaction when there is one). `drain` runs
  hourly at :41, oldest attempt first with a per-row backoff, and acts only when `MEDIA_DELETE_OUTBOX_APPLY=1`;
  otherwise it reports and touches no row. Callers: logo, event, product, partner and form image replace or
  clear, association remove, product and event delete, workspace image replace and delete, vault document
  delete. The table is named `media_*` so the reference scan skips it.
- **Dry run and report.** The drain and the public-image reclaim also run on demand
  (`POST /api/internal/media/drain-outbox`, `reclaim-public-images`, `media-reclaim.controller.ts`): dry run
  unless `{"apply":true}` AND the job's switch is `1`, `409 MEDIA_JOB_RUNNING` while it runs. A dry drain asks
  media-service `action: "preview"` (the reservation's allowlist, writing nothing), so `wouldDelete` never
  counts what the delete would refuse; the report splits kept rows by what cites them (`citedBy`), and the
  others into `alreadyGone`, `refused`, `pinned`, `undecided` (a table unread), `unchecked` (media-service
  unreachable). `wouldDeleteByCause` groups by the row's `cause` code (migration 278; `reason` is the detail). A
  dry drain pages by its caller's own `after`/`next`. The orphan report counts every ignored object by cause.
- **Where the reservation route is reachable.** `media/internal/public-asset-reservation` falls under nginx
  `location /api/media`, which blanks `X-Internal-Secret`: the route's own secret check is what refuses a call
  coming that way.
- **Ordering protocol** (the media-service index section is the one ordering point, because no database
  transaction spans an HTTP call). Per chunk the drain: (1) RESERVES the ids with a fresh token
  (`internal/public-asset-reservation`, stored as `deleteReservation`; an already-tombstoned id answers `gone`);
  (2) RESCANS references under per-id advisory locks in a short transaction that ends before any HTTP delete
  (an id cited again is released and its row dropped); (3) DELETES with the token (`internal/public-asset-delete`)
  which refuses (`reservationLost`) if the reservation was cleared, writes the tombstone (`deletePending`)
  BEFORE the store delete, and leaves a store failure to `retryPendingDeletes`.
- **A citation clears the reservation**: `internal/owned` and `internal/owned-public` are the citation calls every
  writer makes. Lock-holding writers (social-service) take `lockMediaReferences` (one sorted batch per
  transaction), cite, write, commit. Lock-free writers (chat-delivery group avatar) cite, write, cite again and
  take the write back if the second citation is refused.
- **Reserve before write: citation pins** (`setGroupImage`, 2026-12-29). The lock-free writer cannot share the
  drain's advisory lock, so the index section is the ordering point: `internal/citation-pin` (`pin`, `release`,
  `list`; holder `group-avatar`) writes `citationPins` on the entry, as the mirror of `deleteReservation`
  ("a write is in flight" against "a delete is owed"). Order of one call: PIN (ownership as `owned-public`, and
  any standing reservation is cancelled), write the group row, RELEASE with the call's token. While any pin
  stands, `reserveAssetDeletes` answers `pinned` (the outbox retries the row with its backoff) and
  `removePublicAssets` refuses with or without a token. Whichever section ran first decides, no clock: a delete
  that tombstoned first makes the pin refuse, a pin first makes the reservation refuse. Nothing is healed after
  the fact (the old cite, write, cite again, revert is gone). A release answering "not held" means the reaper
  took the pin, so the write is taken back (403).
- **Sealed group pictures** (2026-12-30, [protocol](../protocols/sealed-group-pictures.md)). A sealed picture is never public: no public pin, no public queue. The setter keeps the object in class `archive` (`internal/retention-class`) BEFORE the row is written; a replaced or removed picture, and a group tombstone (after its commit), release it to `ephemeral`. The ids stay the reclaim's currency, the server never needs the key.
- **Abandoned pins: bounded writer, margin, revert as the backstop.** A request that dies between pin and
  release leaves a pin. The writer's lifetime is bounded by construction (`group-avatar-media.ts`): BEGIN and
  the pin call fall inside a 10 s start budget (checked inside the write's transaction with `performance.now()`,
  so the wait for a connection counts), each of the three statements (`SET LOCAL`, the `UPDATE`, the `COMMIT`)
  is under a 5 s statement timeout, and the release has a 5 s call timeout: `AVATAR_WRITER_MAX_LIFETIME_MS`
  (30 s) is their sum. The reaper (chat-delivery, every 15 min, `reapAvatarPins`) lists only pins older than
  that plus a 10 s margin (`AVATAR_PIN_REAP_MARGIN_MS`), so in design it releases a dead request and never a
  live one; the group rows then say how the dead request ended (committed: a group names the id; abandoned:
  none does, and the daily reclaim finds the image). It is a bound, not a proof: if a live writer is ever
  reaped, its own release reads "lost" and it takes its write back, which is the backstop. A spec fails if a
  call timeout grows past the constant. Tests: `media.service.citation-pin.spec.ts` (the races),
  `group-avatar-media.spec.ts`, `groups.controller.authz.spec.ts`, `groups.controller.image-rule.spec.ts`.
- **Account erasure wins over a pin.** `removeAllOwnedBy` deletes the erased uploader's public images pinned or
  not: erasure is a duty, a pin only protects against the reclaim. The tombstone carries no pin, and the release
  names the reason: `tombstoned` (the designed case, the writer reverts, 403, logged at info) versus `lost` (the
  pin vanished from a live object: a bound broke, the writer reverts and logs `DEFECT` at error). An id already
  tombstoned refuses a new pin.
- **Allowlist.** `removePublicAssets` deletes only an entry with `publicAsset === true`, or class `association`
  when the row carries `includeVault`; anything else is `refused`.
- **Group avatars.** chat-delivery never deletes: it hands the replaced id to social-service's
  `POST /api/internal/media/queue-delete`. A new avatar must be an object the caller uploaded
  (`internal/owned-public`, backed by `publicUploadedBy` on the entry, which is not an owner for the daily budget
  and is stripped on erasure). A deleted group nulls `imageMediaId`, so the daily reclaim finds it.
- **Vault documents** are created only from an object the caller uploaded, checked before `association` is applied.
- **Daily public-image reclaim** (03:27): lists `GET internal/public-images`, keeps what a row cites, skips images
  under 7 days, queues the rest; dry run unless `MEDIA_RECLAIM_APPLY=1`.
- **Promotion** (`internal/promote-public`) was a one-off repair of avatars stored behind the JWT route; removed 2026-12-23.

### The orphan reconciler

At the end of every sweep (and by `POST internal/reclaim-orphans`), `reclaimOrphans` lists objects the index does
not describe. Allowlist: UUID-shaped key and older than the grace (twice the session TTL, 24 h by default).
Only a SETTLED tombstone's leftover object is deleted. An object with no index entry is NEVER deleted: it is
registered as a plain unclassified, never-public entry, idle clock starting at registration, so the classification
pass decides it. Each delete is re-judged in the index section right before it; at most 500 a run; dry run unless
`MEDIA_ORPHAN_RECLAIM_APPLY=1` (the manual route refuses `apply:true` while the switch is off); one report line
per run (`[ORPHAN_RECLAIM]`), each delete a warn. A file signature never makes an object public.

### The classification pass

`recordAccess` never creates an entry for an object that has none: the bytes are still served and the line is an
ERROR (`[INDEX] ... served from storage with NO index entry`), because it means the index lost something. An old
client's upload with no class stays unclassified on purpose (kept, never swept).

social-service's pass (`POST /api/internal/media/classify-unclassified`, `X-Internal-Secret`, dry run by default,
`{"apply": true}` writes; `{"scope":"all"}` also lists sized entries) pages `GET internal/unclassified`, finds what cites
each id by reading every text, uuid and json column of every table but `media_*` (no list of known columns; one
unreadable table aborts the pass; chat-delivery's group avatars are asked over `POST /api/internal/media-references`),
then: cited by `association_documents` -> `association`; cited by a reel post -> left to the reel claim; cited by
anything else -> `archive`; cited by nothing and under 7 days old -> left alone; otherwise `ephemeral`. It never
deletes. Each write carries `onlyIfUnclassified`. Each table scan runs under a 60 s `statement_timeout`; run it
off-peak. Nginx routes no `/api/internal`: run it inside the social-service container. Switch order:
[runbook](../runbooks/media-reclaim-switch-on.md).

## Rules in force

- A destructive reconciler is dry-run unless its `*_APPLY=1` switch is set, because the switches are the
  lead's to flip after reading the dry-run counts.
- An object with no index entry is registered, never deleted, because the index may have lost the entry and the
  rows that cite it decide its class.
- A reference check and a delete never share a database transaction; the reservation token is the ordering
  point, because no transaction can span the HTTP call.
- `internal/owned` and `internal/owned-public` always clear a delete reservation, because a writer that cites
  after the reservation must win. An asking-only caller would cancel a drain's delete, so the callers are
  listed in `citation-consumers.spec.ts` and a new one fails it.
- The tombstone is written before the store delete in every reclaim path, because anything arriving during the
  delete must meet it.
- An erased owner's record keys a pseudonym under its own label and refuses only what dates from before the
  call, because the person may sign in again under the same id.
- An erasure route must not answer 2xx before the record is durable, because nothing calls it again.
- Not measured is not zero: an entry with no recorded size is counted as `unmeasured`, never as 0 bytes.
- A message deleted for everyone, and a conversation left by all, keep the idle rule; nothing here changes it.

## How to verify

- `media.service.erased-owner.spec.ts`, `erased-owners.spec.ts`, `user-id.spec.ts`,
  `media.controller.account-erasure.spec.ts`, `media.controller.form-file-dating.spec.ts`,
  `media.service.public-asset-delete.spec.ts`, `media.service.owned-public.spec.ts`, `orphan-reclaim.spec.ts`,
  `media.service.orphan-chain.spec.ts`, `media.controller.reclaim-switch.spec.ts`;
  social-service `media-delete-outbox*.spec.ts`, `unclassified-media-pass*.spec.ts`.
- Logs: `[ERASED_OWNER]`, `[ORPHAN_RECLAIM] applied|dry-run: untracked ...`, the drain's per-run report.
- Storage stats: `untracked` count rising means an object no entry names.

## See also

[media-service](media-service.md) - [retention](media-retention.md) - [state](media-state-postgres.md) -
[account erasure](../account-erasure.md) - [retention settings](../retention-settings.md) -
[register of processing](../compliance/register-of-processing.md)
