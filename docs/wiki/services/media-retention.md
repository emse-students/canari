# media-service retention: classes, the sweep, holds

## Purpose

When a stored object is deleted and what keeps it. Every object has a retention class; one hourly sweep
deletes only the classes whose clock has run out, and reel files carry holds that must all be released.
Reclaiming objects nothing cites, and account erasure, are on
[media-reclaim-and-erasure](media-reclaim-and-erasure.md).

## Where it lives

| What | Where |
| --- | --- |
| Classes, clocks, sweep, tombstones, holds, claims | `apps/media-service/src/media/media.service.ts` (`RetentionClass`, `isSweepable`, `rawDueAtOf`, `isDue`, `purgeExpiredMedia`, `expireInSection`, `holdsOf`, `holdForChat`, `claimReels`, `purgeReels`, `purgeChatReels`, `removeChatReel`, `purgeFormFiles`) |
| Client-named class check | `media.controller.ts` `clientRetentionClass` |
| Durations set by an admin | `retention-settings.ts`, [retention-settings](../retention-settings.md) |
| Social-service callers | `apps/social-service/src/internal/media-retention-class.ts` (`applyMediaRetentionClass`), the post and vault retention services |
| Stats | `internal/storage-stats` -> `/admin/storage` |

## How it works today

### The classes

`RetentionClass` is `ephemeral`, `archive`, `association`, `reel`, `reel-pending`, `chat-reel`,
`form-file`, `poster-pending`, `poster`, `poster-association`, `calendar-sheet-pending`, `calendar-sheet`,
or none (an old client, an entry re-created after an index loss).

| Class | Set by | Idle/age sweep | Account deletion |
| --- | --- | --- | --- |
| `ephemeral` | the client for chat and channel media; social-service on a post/comment release | takes it: idle window (see below) | takes it |
| `archive` | the client for feed media and avatars; social-service's boot backfill | keeps | takes it |
| `association` | the client for a vault upload; social-service on `createDocument` and at boot | keeps | keeps |
| `reel` | social-service's claim; derived while a post holds the file | keeps | takes it |
| `reel-pending` | the client at upload of a feed reel | by age: `MEDIA_PENDING_REEL_TTL_MS` (24 h) from upload, unless claimed | takes it |
| `chat-reel` | the client at upload; derived when only a chat holds the file | by age: due 30 days from upload or from the written chat hold | takes it |
| `form-file` | social-service only (`internal/form-file`) | keeps; social-service's purge deletes | takes it |
| `poster-pending`, `calendar-sheet-pending` | the client, for a booking poster / a month's photo, PDF or PNG | by age: 48 h from upload unless claimed | takes it |
| `poster`, `calendar-sheet` | the matching `internal/*-claim`, bound to ONE space | keeps | `poster`: takes it; `calendar-sheet`: keeps |
| `poster-association` | the same claim for an entity's space | keeps | keeps |
| none | an old client | keeps | takes it |

A public asset (flagged `publicAsset`, or any entry whose content type starts with `image/`) is never
swept.

**The idle window.** `ephemeral` is due when `lastAccessAt + idleRetentionMs` has passed.
`idleRetentionMs` is the admin setting `retention_idle_file_days` (default 90 days) as it stood when
the object was uploaded or moved into `ephemeral`; an older entry uses the constant 90 days.
`lastAccessAt` moves on every download that starts at byte 0 and on `POST /media/touch` (a device that
holds the copy tells the server it is in use). `chat-reel` and the pending classes are judged by AGE
from upload, never by idleness.

**The sweep** (`purgeExpiredMedia`, at boot and hourly, interval `MEDIA_RETENTION_SWEEP_MS`):
single-flight (a caller arriving mid-run gets the run in flight), at most 500 deletions a run, one
summary line per run counting objects per class. For each due entry, in ONE index section it re-reads the
entry, judges it with `isDue` and writes the tombstone (`expireInSection`); only then does it delete the
object, so a claim or hold arriving during the delete meets the tombstone and refuses. A failed delete
is logged (`Retention delete failed ... may be stranded`) and the orphan reconciler later removes the
tombstoned leftover. A download of an expired entry judges only its own entry (`judgeOwnEntry`) and
answers `410`; it never starts a sweep.

**Tombstones.** Every purge writes one through `tombstoneOf`: `purgedAt` and a `purgeReason`
(`retention_expired`, `reel_expired`, `reel_deleted`, `reel_moderated`, `manual_delete`), kept for the window in
force at the purge (admin setting `retentionMediaTombstoneDays`, default 90 days, stamped as `tombstoneExpiresAt`; an
older tombstone keeps 90 days from `purgedAt`), then trimmed. A purge BY TIME of a pending reel upload keeps `ownerId` and `retentionClass` for that time,
so a late claim can answer the uploader `expired`; a purge BY TIME also keeps the ciphertext `size` and `sha256` (no personal data); no other tombstone keeps personal data. `retention_expired`,
`reel_expired`, `reel_deleted` and `reel_moderated` answer `410`; `manual_delete` answers `404`.
`remove()` keeps an existing tombstone's date and reason.

**What the client does.** `encryptAndUpload` takes the class as a REQUIRED argument. The client may
name any class except `form-file` and the claimed ones (`poster`, `poster-association`,
`calendar-sheet`), which are a `400` on every client route. `internal/retention-class` takes
`{mediaIds, retentionClass}` in batches of 500; the class is required (no `null`) and only `ephemeral`
(which RELEASES), `archive` or `association` are accepted; every other class is a `400` because it is set
at upload or by a claim, and a claimed object is never moved.

### Feed media and vault documents

Nothing expires an `archive` or `association` object, so whatever deletes the citing row releases it:
`PostMediaRetentionService` moves a deleted post's or comment's media (a post's `images` ARRAY, a comment's
single `media` OBJECT) to `ephemeral` and backfills the class at every boot;
`AssociationDocumentRetentionService` classifies every vault document `association` at boot and on
`createDocument`. Both are best effort and log; a failed classify is re-applied at the next boot, a failed
release only keeps an object longer. The release names `ephemeral` explicitly, because an object with no
class is never swept. `archiveCount/Bytes`, `association*` and `unclassified*` are separate lines in the
storage stats so an exempt class's growth stays visible. A vault document purged (`410`) shows
a "no longer stored, upload again" notice (`fetchVaultCiphertext` throws `MediaPurgedError`).

### Reel files and holds

A reel file (one object whether a take is published, sent to chats, or both) carries HOLDS and is deleted
only when the last is released. `holdsOf` reads them; an entry with no `holds` field reads them from its
class (a `reel` is one post hold, a `chat-reel` one chat hold due 30 days after upload).

| Hold | Placed by | Released by |
| --- | --- | --- |
| `post` | social-service's claim at post creation (`internal/reel-claim`) | `internal/reel-purge` with reason `author` or `retention` |
| `chat` `{heldAt, dueAt}` | `POST /media/chat-reel/:id/hold` before the take's first send, or the `chat-reel` upload itself | the age sweep at `dueAt`; the sender's `DELETE /media/chat-reel/:id` |

- `reel-purge` with reason `moderation`, `internal/chat-reel-purge` (a salon moderator) and the account
  deletion end every hold at once. `author` and `retention` answer `released` while a chat hold is live
  and delete otherwise. An absent reason is an older social-service: it deletes a file no live chat hold
  keeps, and for a held file it releases the post hold and answers `refused`; any other reason is `400`.
  Outcomes per id: `deleted`, `released`, `absent`, `refused`, `failed`.
- The class is DERIVED and still written: `reel` while a post holds the file, `chat-reel` otherwise. The
  hold route moves a `reel-pending` to `chat-reel`, so a held file is not swept at 24 h.
- The hold route is owner-only and idempotent, on the caller's own `reel-pending`, `chat-reel` or `reel`.
  It charges the file's size once against the 500 MB daily `chat-reel` budget (`429` over); a
  `reel-pending` past its window is `410` (the take uploads its own file).
- `claimReels` promotes `reel-pending` to `reel` (the only path), accepts a held `chat-reel`
  (adds the post hold, keeps the chat hold), and REFUSES an entry already due (the member publishes
  again).
- A lapsed chat hold keeps nothing: it is only a record, the stats do not count the file as shared,
  and `chat-reel-purge` refuses it.
- `chat-reel` daily budget: `reserveChatReelBudget` checks and reserves in one index section, counted from
  the live chat holds of the last 24 h plus bytes reserved by uploads in flight; a `chat-reel` with no
  `ownerId` is an error, never a free pass. A chunk or session upload declares `totalBytes` at init and
  reserves there.
- `removeChatReel` (the sender's delete) acts only on an object a chat holds AND whose `ownerId` is the
  caller; otherwise `403`. It releases the sender's chat hold; the file goes when that was the last
  hold.
- `chat-reel-purge` is the salon moderator's half: social-service proves the caller moderates the salon
  and that the message row (`channel_messages."reelMediaId"`) declares the file; this service proves the
  uploader is the row's author and that a live chat hold keeps it. It runs after the message delete, in
  the background.
- A purge writes its tombstone BEFORE awaiting the store (`placeTombstone`, then `deleteOrRestore`);
  a FAILED delete puts the entry back (compared by tombstone value), because these callers answer
  `failed` and retry.

`own-archive-delete` (`removeOwnArchive`) deletes only the caller-named `archive` objects whose
`ownerId` matches, after social-service checked no live post or comment cites them; anything else is
`refused`, an unknown one `absent`.

### The form-file class

A form's FILE answer is the one object that is NOT end-to-end encrypted (managers read it through
social-service). Plaintext is kept away from every client route:

- Stored only by `POST internal/form-file` (multipart `file` + `ownerId`; the member's forwarded token dates
  it for the erased-owner check). Capped at 8 MiB stored (`FORM_FILE_MAX_BYTES`).
- No content type is recorded, because `image/*` would read as a public asset; social-service keeps the real
  type in `form_files.contentType`.
- `GET /media/:id` and `GET /media/internal/:id` answer 404 for it; the only read is
  `GET /media/internal/form-file/:id`, which serves nothing else.
- An image loses its metadata before storage (`stripImageMetadata`: re-encoded with no EXIF/GPS/ICC/XMP after
  the orientation is applied; format read from the bytes' signature so a corrupt JPEG is `422`); lossy
  quality steps down 90 to 40 (a PNG: default then maximum compression) until it fits 8 MiB, else `422`. A
  PDF is stored byte for byte. The answer carries the stripped `sizeBytes`.
- It cannot become anything else (no reel claim, no promotion) and `DELETE /media/:id` refuses it (`403`).
- The sweep keeps it; `internal/form-file-purge` deletes, allowlisted on class `form-file` AND the
  `ownerId` the caller names, one outcome per id, tombstone `retention_expired`.

### Re-upload after a retention purge

Owner, 2026-12-10 ([decision](../decisions/2026-12-10/media-cache-follows-the-cap.md), charter principle 2): a device
that still holds the ciphertext of a media the server's window took puts it back under the SAME id, and the original
message shows it again.

- **Trigger: the touch answer, not a 410.** A copy served from the local cache never reaches the media route, so no
  device holding one ever sees a `410`. Its one request is the cache-hit report (`mediaTouch.ts`); `POST /media/touch`
  now also answers `restorable`: the ids whose tombstone says TIME took them (`retention_expired`, `reel_expired`) and
  whose delete is not owed and that carry the hash. The reason is read from the tombstone, never from a message. The report is once per id per
  day, so a restore is attempted at the first open after the day's report.
- **Client** (`mediaRestore.ts`): for each id, read the copy from the ciphertext cache, post it to
  `POST /media/restore/:id` (one request: a copy over 8 MiB is logged `too-large` and stays "no longer available").
  Every outcome is one `[MEDIA_RESTORE]` line; a refusal or a failure is logged and changes nothing on screen.
- **Server** (`MediaService.restoreExpired`), the allowlist (`restoreRefusal`) judged TWICE, before the bytes are stored
  and again in the registering section (a moderation landing between the two must not come back: the stored object is
  deleted and the answer is `403`): a tombstone exists (kept for its window after the purge, 90 days by default, else `404`); its reason is BY TIME (a
  `manual_delete`, `reel_deleted` or `reel_moderated` is `403`); no delete is owed (`deletePending`); the tombstone
  carries the SHA-256 of the ciphertext and the bytes hash to it (`422`). A live entry answers `restored: false` and
  writes nothing (idempotent).
- **The hash.** `deleteExpired` streams the object through SHA-256 BEFORE deleting it and stamps the tombstone
  (`stampPurgedHash`; a read failure is logged and the purge goes on). A tombstone WITHOUT a hash - every one written
  before this shipped, a purge whose read failed, and a `reel_expired` written by the chat-reel age purge - is not
  restorable and `touch` does not list it: those copies stay cache-only (the safe direction). So nothing is restorable
  until a sweep purge has run on a build carrying this. The cost is one extra read of each purged object (at most 500
  a run).
- **One restorer at a time, across replicas, from durable state.** The first section reserves the id in the upload
  ledger (kind `restore`, keyed by a digest of the id, no migration: `kind` has no CHECK); a second restorer meets the
  row and gets `409` before it writes. A dead process's row is removed by every later section, so no clock decides.
  The store is also asked before the put (never overwrite).
- **Wrong bytes at a reader.** If bytes still reached a reader and AES-GCM refused them, `decryptByEncoding` fails,
  `mediaBlobCache` evicts the cached copy and throws the typed `MediaDecryptError` (`mediaFailureCause` = `corrupt`,
  rendered as damaged, never as "unavailable"). The hash check makes that unreachable for a restored media.
- **The restored entry** is `ephemeral` with NO owner and a fresh idle window: the tombstone minimised the original owner
  away, and attributing the object to the uploader would let THEIR account erasure delete a file other members use. It
  is charged to no per-owner quota and bypasses none: the daily bounds sum entries by `ownerId`, and a restore only
  returns what a member already uploaded once. Membership of the conversation is not checked, exactly as a download is
  not (`media.controller.download-access.spec.ts`): the id is a capability and the bytes are ciphertext.
- **Body size.** The client caps a restore at 8 MiB (`MEDIA_REQUEST_BODY_BUDGET_BYTES`); the route accepts 10 MiB plus
  envelope (`SingleRequestBodyGuard`); the frontend nginx `client_max_body_size` is 100m, so the client cap is the
  tightest.
- **Not built:** a restore of a copy over one request (a session-based restore); a `chat-reel` comes back `ephemeral`
  (the 30-day reel hold is not re-placed).
- Verify: `media.service.restore.spec.ts`, `mediaRestore.test.ts`, `mediaTouch.test.ts`. On dev: purge a test media by
  retention, reopen it from a device holding the copy (the message shows it again); reopen a manually deleted one (it
  stays gone).

### Claim families

Booking posters and month-calendar files are one mechanism (`CLAIM_FAMILIES`): uploaded `*-pending`,
swept by age (48 h, twice the 24 h claim window so the sweep never takes what a claim may still accept)
unless a service claims them with `ownerId` proof and a space binding; only the family's release moves
them out; `*-list` lets social-service reconcile hourly. Each family lists and releases only its own.

## Rules in force

- The sweep is an ALLOWLIST (`ephemeral`, `chat-reel`, `reel-pending`, the pending classes), because an
  exemption list protects only what someone thought of and a vault document was once swept.
- Exemption from the sweep is not exemption from erasure (`survivesAccountDeletion` is not the inverse of
  `isSweepable`), because `archive` must stay off the unauthenticated public route and still leave with its
  uploader.
- A client naming `chat-reel` gains only a shorter life, so it is safe; a client naming `association` or a
  claimed class would extend one, so those are server-set only.
- The sweep judges, tombstones and deletes in the order above, never judging from a stale read, because
  a claim landing during the delete would otherwise leave a live post on a deleted file.
- `reel-pending` is never made sweepable by `retention-class`, because that would take a claimed reel
  from under its live post.
- `MEDIA_PENDING_REEL_TTL_MS` under 1 h stops the boot, because `86400` meant as seconds would delete
  reels of phones that slept for two minutes.
- Message deletion changes nothing in retention (forwarding copies the ref); only the sender of a reel
  may delete, because a reel message cannot be forwarded so every citation is the sender's own fan-out.
- `reel-purge` carries its reason, because a moderator's purge and a post's own end must differ when a
  chat still holds the file.
- Public images: the sweep never takes them, and the client-visible expired state names no number, because a
  rendered message may have been swept under another window.

## How to verify

- `media.service.reel-pending.spec.ts`, `media.service.chat-reel.spec.ts`, `media.service.chat-holds.spec.ts`,
  `media.service.retention-class.spec.ts`, `media.service.sweep-single-flight.spec.ts`,
  `media.service.form-file.spec.ts`, `media.service.poster-claim.spec.ts`,
  `media.service.calendar-sheet-claim.spec.ts`, `media.controller.reel-purge.spec.ts`.
- Storage stats: an `overdue` figure that does not fall back within a sweep interval means the sweep
  stopped; `sharedReelCount` explains a `reel*` line that stays up.
- Log lines: `Retention delete <id>: class ...`, `Purged N expired media object(s)`.

## See also

[media-service](media-service.md) -
[reclaim and erasure](media-reclaim-and-erasure.md) -
[reels](reels.md) -
[reels in chat](../frontend/modules/reels-in-chat.md) -
[retention settings](../retention-settings.md) -
[register of processing](../compliance/register-of-processing.md)
