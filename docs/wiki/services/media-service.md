# media-service

**Stack**: NestJS  
**Port**: 3011  
**Source**: `apps/media-service/`

## Responsibilities

The media-service is the encrypted blob store. It:

- Accepts encrypted file uploads from clients; stores blobs in Garage (S3-compatible, formerly
  MinIO - see [docker](../infrastructure/docker.md)).
- Exposes download endpoints (authenticated for private blobs, public for profile images).
- Supports both single-shot uploads and chunked uploads for large files.
- Auto-resizes public images (logos, avatars) to 256x256 WebP on upload.
- Never decrypts content - the client provides AES-256-GCM ciphertext; the encryption key travels inside the MLS ciphertext.

## Encryption model

```
Client:
  - Generates a random CEK (AES-256-GCM, 256-bit)
  - Encrypts the file with the CEK
  - Uploads ciphertext to media-service
  - Sends the CEK inside the MLS message ciphertext

Server:
  - Stores opaque bytes in Garage
  - Returns a mediaId
  - Never sees the plaintext or the key
```

**Two formats, and the REF says which.** Every blob written until CanaReels R2 is ONE AES-GCM
operation under ONE IV (`mediaCrypto.ts`), readable for ever. The segmented format a video can be
played from while it downloads, and the order it ships in, is
[below](#segmented-media-play-while-downloading-canareels-r2---the-reader-release-2026-10-01).

## Client-side download (`utils/mediaBlobCache.ts`)

Every download goes through one seam: ciphertext is fetched (and kept in the Cache API under
`canari-media-ciphertext-v1`, so it survives a reload), decrypted, and handed out as a
reference-counted blob URL (`BlobUrlPool`, 5-minute delayed eviction).

**The bearer token is resolved inside that seam, per request, never passed in.** An access token
lives in memory for minutes and refreshes itself silently through `getToken`; the copy the chat
session used to hand down its component tree (`session.authToken`) was captured once at login and
never updated. Passing that copy down to the fetch meant a tab open past the expiry kept rendering
already-cached media while every newly received image 401'd - a bug that reads as "the image only
appears after a reload", because a reload is what mints a fresh token. The copy and its prop chain were deleted
(2026-12-07): `getToken` is the one owner and `PostMedia` takes no token.

### Loading order: what the gate decides when a conversation scrolls (2026-12-06)

Owner, 2026-12-06: *"when I scroll back up a conversation, the media load one after the other, not in
parallel, so videos slow things down a lot."* Branch `perf/media-load-priority`. Compatible with the
cache reform ([retention decision](../decisions/media-retention-2026-12-06.md)): nothing here touches
what the Cache API holds or evicts, only WHEN a missing object is asked for.

**What the code did (read 2026-12-06).**

- One gate for every media byte, `mediaRequestGate` (`utils/requestGate.ts`): three slots, FIRST COME
  FIRST SERVED in two lanes (foreground, background). Nothing knew a row's distance from the screen or
  a body's size, so three clips asked first held every slot while the photos on screen waited.
- **The slot was released at the response HEAD** (the gated task returned the live `Response`, the
  body was read by the caller afterwards). The cap therefore bounded response heads, not transfers.
  And the server builds the whole object in memory before sending a head (`MediaController.download`,
  `readStreamToBuffer`), so the head of a video arrives after the server has read all of it: the
  waiting the owner sees is that, serial in the gate, followed by bodies that all stream together.
- A chat row asks once it is near the viewport (`nearViewport`, 400 px, ONE-SHOT, never "leaves"), for
  images AND videos, and a chat video is downloaded WHOLE (`downloadAndDecrypt` -> whole ciphertext ->
  whole decrypt) before it plays; only a post's inline video streams through MSE. A chat video has no
  poster: its placeholder is the sender's ThumbHash.
- An abort already worked: a row torn down while queued never asks, and a load nobody holds is stopped
  on the wire (`SharedLoad`, 2026-11-11). But a row that merely scrolled far away was never torn down,
  so its request stayed.
- **Decryption is not the serial bottleneck.** `crypto.subtle.decrypt` is asynchronous and runs off the
  main thread, and the segmented format decrypts segment by segment (`decryptSegmentedMediaBuffer`),
  yielding between segments. It is bounded by the number of bodies in flight, which the gate now bounds.
  No worker was added: the single-block path is one `decrypt` call per object.

**The design (built).**

| Rule | Where |
| --- | --- |
| The next free slot goes to: VISIBLE rows, then SMALL bodies before LARGE ones, then the NEAREST row, then the smallest body, then the first asked (`compareWaiters`, pure) | `requestGate.ts` |
| The distance is read WHEN A SLOT FREES (`LoadHint.distance`, a function over `getBoundingClientRect`), so a row the reader scrolled to jumps the queue: an event-driven read, no timer, no re-sort on scroll | `mediaLoadPolicy.ts` `elementDistance`, `MessageBubble.rowDistance` |
| Two classes that do not share slots: 3 small, 1 large (`new RequestGate(4, 1)`); a large body is a video, or anything of 2 MiB and over. A photo never waits for a clip, and a clip is never starved by photos | `mediaRequestGate`, `LARGE_BODY_BYTES` |
| The slot is held to the LAST BYTE of the body on the whole-blob paths (`requestMedia` reads inside the slot), so the bounds are bounds on transfers | `mediaBlobCache.ts` |
| **A body that goes silent frees its slot**: the body read is under a PROGRESS deadline (30 s of silence, re-armed on every chunk, so a slow transfer that keeps delivering is never cut). Past it the read is cancelled, logged with the bytes that came, and fails as `BodyInterruptedError` (the MLS client's type, `mls-client/progressDeadline.ts`) wrapped as `MediaUnreachableError`: the row shows "unreachable" with its retry. The ranged rest of a held head goes through the slot under the same deadline | `mediaBodyReader.ts` |
| A class of ONE slot (the large lane) leaves no slot free to the foreground, so a background task of that class (a prefetched picture of 2 MiB or more) is admitted; classes of several keep one slot free. Each class is picked on its own: a background small task never waits behind a foreground large one that only waits for its class. The distance of each queued row is read ONCE per hand-over, the scroll root once per row | `requestGate.ts`, `MessageBubble.rowDistance` |
| A video over 6 MiB is NOT downloaded because it came near: the frame shows its size and a play button, and the tap asks. A video the device already holds (decrypted in memory, or its ciphertext in the cache) loads at once; small videos, photos, audio and files load as before | `shouldAutoLoadMedia`, `isMediaHeldLocally`, `MessageMediaRenderer` |
| A row that goes beyond the exit edge (1200 px) with its bytes still on the way is abandoned (dropped from the queue, or stopped on the wire); coming back asks again. A finished media stays in place | `MessageBubble` `onLeave`, `nearViewport` two-way mode |

The 6 MiB, the 2 MiB, 4 and 1 are Canari's own choices, not measurements: wrong, they cost a tap or a
little throughput, never a wrong answer. Reels, heads and the segmented reader keep their own lanes and
hints (none: first come, as before).

**Measured, on a synthetic link** (`requestGate.scrollback.test.ts`, virtual time; a 4 MB/s link shared
equally by the bodies in transfer, 50 ms head, three clips of 30, 20 and 12 MB and 14 photos of 0.4 MB,
the first six rows on screen): the old gate shows the photos on screen after 1.60 s and everything
after 16.95 s; the scheduler after 0.90 s and 17.05 s; with the big clips waiting for a tap, 0.70 s and
1.65 s. The model has no real link, no server buffering and no HTTP/2: it shows the direction and the
bounds, and the reading on a phone is owed ([backlog](../device-readings-1-10-1-mi9t-final.md)).

**What the others do (benchmark, 2026-12-06).**

| Service | Behaviour | Source |
| --- | --- | --- |
| Telegram | Automatic download is set per connection (mobile, Wi-Fi, roaming), per chat type, per media type and per file SIZE; an item over the limit needs a tap. Defaults are not fixed and change remotely. The default size limits were NOT found | [Telegram blog, autoplay and automatic downloads](https://telegram.org/blog/autoplay) |
| WhatsApp | Auto-download per media type (photos, audio, video, documents) and per connection | [help: configure auto-download](https://whatsapp.com/faq/en/iphone/28041114) (page text not retrieved; from search summaries) |
| Signal | Per attachment type (images, audio, video, documents) and per connection; voice messages, view-once media and stickers under 100 kB always download; downloads pause during a call | [support: media auto-download](https://support.signal.org/hc/articles/360056044831) (from a search summary) |

None of the three was verified to show a small thumbnail first and the full video only on tap; that is
a common pattern, UNSOURCED here. The ThumbHash placeholder is Canari's thumbnail; a chat video has no
real poster frame, so a poster before the body is a possible next step, not built.

| Platform fact | Source |
| --- | --- |
| Fetch Priority: `fetchpriority` on `img`/`link`/`script`, and a `priority` option on `fetch()` (`high`, `low`, `auto`); a `fetch()` defaults to high | [web.dev Fetch Priority](https://web.dev/articles/fetch-priority) |
| HTTP/2 stream priority signalling is deprecated in RFC 9113; RFC 9218 replaces it and notes many servers did not act on the old signals | [RFC 9113](https://datatracker.ietf.org/doc/html/rfc9113), [RFC 9218](https://www.rfc-editor.org/rfc/rfc9218) |
| `IntersectionObserver` `rootMargin` grows the root's area (default 0) | MDN, recalled, NOT fetched this session |
| Six connections per host on HTTP/1.1 is a browser convention, not a standard | recalled, UNSOURCED here |

**Why not the Fetch `priority` option.** It is a hint to the browser's own scheduler between requests
already issued; Canari's problem is which request to ISSUE next and whether to issue it at all (a
queue of intents, not of requests), and a hint cannot hold back a video. The gate decides the order,
the hint could later be added on the `fetch()` as a refinement (`low` for large bodies); not measured.

### What the service asks of a bearer token (2026-11-12)

One function reads it, `subjectOfAccessToken` (`src/media/access-token.ts`), with the checks
chat-gateway makes on a socket (`decode_access_claims`), so one token is accepted or refused the
same way by both: the HS256 signature, compared in constant time; an `exp` that is THERE and ahead
(a token naming no expiry is refused, not read as one that never expires); a `type` that is absent
or `access` (a refresh token never stands in for an access token); a non-empty string `sub`. A
payload that is not a JSON object is a 401 like the rest. Every access token core-service signs
carries `exp` and `type: 'access'`.

**A refusal is logged by the controller** (`verifyToken`): one `warn`,
`[auth] request refused, 401: <the check that refused>`, never the token. Nest logs no
`HttpException` and this service has no exception filter, so that line is all a 401 leaves here
(`media.controller.refusal-log.spec.ts`).

### A load on the wire stays joinable, and the pool's URL is the one handed out (2026-10-05)

**The report.** On the web, a picture the member had just SENT drew as its blurred ThumbHash with
`image.png` over it - the `<img>`'s alt text, so a `src` that failed - until a reload; the recipient
saw it normally. **The mechanism, reproduced in `mediaBlobCache.shared.test.ts`:** the outbox swaps
the real ref into the optimistic message and the bubble starts the download; a moment later
`patchStatus('sent')` replaces the message object, which re-runs the bubble's media effect (measured:
a status-only patch, same `content` string, re-runs it). The first holder leaves while its request
is ALREADY RUNNING - the gate cancels only a queued request - yet the load left the in-flight map,
so the re-run started a SECOND download. The first landed and was pooled; `BlobUrlPool.retain` then
kept it and revoked the second one's URL, which the loader returned anyway. Two fixes at the source:
`SharedLoad.started` is set when the request leaves the gate, and from then on the entry stays
joinable (one download); `sharedPooledLoad` returns what `retain` returns, never the URL it revoked.
The 2026-10-02 fix above covered the QUEUED half of the same teardown; this is the RUNNING half.

### The cached ciphertext has a cap: 500 MB by default, LRU, every copy evictable (1.8.2, changed 2026-12-10)

Owner, 2026-11-22 ([decisions](../decisions/owner-decisions-of-2026-11-22.md), items 8 and 9; charter
principles 2 then 1, [principes](../../principes.md)): `canari-media-ciphertext-v1` was unbounded. The
member picks 250 MB, **500 MB (default)**, 1 GB or unlimited in Settings, Storage
(`SettingsStorageSection.svelte`; the pick is per device, `localStorage`). A stored value that is not
one of the four is ignored with a warning and the default holds (only those four were ever offered).
Three files:

- `mediaCacheCap.ts` - the choices, the pick and `planEviction`, PURE: least recently used first, over
  EVERY copy, as many as it takes to fit.
- `mediaCacheLedger.ts` - what each copy weighs and when it was last used, in a second bucket
  `canari-media-ledger-v1` (one body-less response per copy, the facts in headers, same key). Loaded
  into memory once. `enforceMediaCacheCap` runs after every download (event-driven, coalesced, no
  timer), when the member changes the pick, and ONCE AT START-UP (`+layout.svelte`).
- the callers: `mediaBlobCache.ts` records a write, a hit and an eviction; `clearMediaCache` deletes
  the ledger bucket too.

A hit's recency is stored once a day, like the touch report (`mediaTouch.ts`, which only tells the
server's retention clock the object is in use), so the order is exact to the day after a reload.

### The local copy follows the cap (owner, 2026-12-10)

**Planned half (1.10.2):** a media reopened from the cache after the server purged it by retention (HTTP 410, tombstone `retention_expired` or `reel_expired`, never a deliberate deletion) is re-uploaded under the same id, which restores principle 2 for what is read again. [Entry](../backlog.d/media-retention-reclaim-and-legacy.md#p2---a-media-reopened-after-its-retention-expiry-is-re-uploaded-from-the-device).

[The decision](../decisions/2026-12-10/media-cache-follows-the-cap.md) replaces the sole-copy rule
(items 8 and 9 of 2026-11-22, points 2 and 3 of [media-retention](../decisions/media-retention-2026-12-06.md)).
**Why a device used to stay over its cap, measured** (owner's web log, `1.8.3`, two days): 110
`[MEDIA_CAP]` lines, each `1 cached media evicted (LRU), 736 kept as possibly sole, 753716399 bytes still
over the cap`. The ~730 "possibly sole" copies (copies an older build wrote, which have no record,
plus copies whose server confirmation aged out) outweighed the cap, so the room left for evictable
copies was zero and every download was evicted by the pass it triggered. On the owner's device the
cache sat at ~900 MB for a smaller limit and never shrank.

**What holds now.**

- Every copy is evictable: nothing is exempt. The app has no "keep this media" mark for cached
  ciphertext (no pin, no offline pack), and an upload still pending is not in this bucket (it lives in
  the outbox, `db/outboxBlob.ts`), so there was nothing to exempt.
- The server-confirmation fields (`confirmedAt`, `holdWindowMs`, header `x-canari-window`),
  `isHeldByServer` and the client half of the touch answer's `windows` are gone. The server still
  answers `windows`; the client no longer reads them.
- A copy in the bucket with no ledger record is weighed once, given `lastUsed` 0 and so evicted
  before any copy the device has seen used (`reconcileLedger`). A copy a download records while it
  is being weighed keeps its real time.
- The start-up pass brings an already-over device under its cap without waiting for a download.
- The settings row shows `used / cap` (`settings_storage_media_cache_of_cap`); **the size is the
  ciphertext bucket alone, the set the cap governs**. The association-logo bucket (immutable, a few KB
  each) is not capped: it is counted under "Messages and local data", and "Clear media cache" still
  clears both.
- **The log says one line per pass that evicted** (`[MEDIA_CAP] N cached media evicted (LRU), B bytes
  held before, cap C`); a pass that found the cache under its cap says nothing, an eviction that
  fails says so. `mediaCacheLedger.test.ts` pins it.

**The cost, accepted by the owner.** A copy the server has purged and the device evicts is gone for
good. The server's retention is the product rule; the device cache is a cache.

## Routes

| Method | Path                                   | Auth              | Description                                                                                                                                                                      |
| ------ | -------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/media/limits`                    | none              | The configured upload ceiling in bytes - the client ASKS for it rather than being built with it                                                                                  |
| POST   | `/api/media/upload`                    | JWT               | Upload encrypted blob, return `mediaId`                                                                                                                                          |
| POST   | `/api/media/upload/public`             | JWT               | Upload a public image, re-encoded to WebP (EXIF dropped, orientation applied): 256 px by default (a logo), 1600 px with the multipart field `size=content` (a form question's image, [forms](../frontend/modules/forms.md#a-questions-image-2026-11-06)) |
| POST   | `/api/media/upload/chunk/init`         | JWT               | Initialize chunked upload session                                                                                                                                                |
| POST   | `/api/media/upload/chunk/:id`          | JWT               | Append chunk (max 50 MB per chunk)                                                                                                                                               |
| POST   | `/api/media/upload/chunk/:id/complete` | JWT               | Complete chunked upload, return `mediaId`                                                                                                                                        |
| POST   | `/api/media/upload/session`            | JWT               | Open a resumable streamed upload: `{retentionClass?, totalBytes, partBytes, header}` -> `{uploadId, partBytes, totalParts, expiresAt}` ([sessions](#upload-sessions-streamed-resumable-every-body-under-8-mib-wp-s1-2026-10-10)) |
| PUT    | `/api/media/upload/session/:id/parts/:index` | JWT         | One RAW part (`Content-Length` required, never over 8 MiB), piped to disk at its offset; re-sending is idempotent |
| GET    | `/api/media/upload/session/:id`        | JWT               | `{received: [indexes], ...}` - the server's own fact, the resume point; carries `mediaId` once completed |
| POST   | `/api/media/upload/session/:id/complete` | JWT             | Exact-size, every-part, header check, then store; idempotent (`uploadId -> mediaId` memo for 24 h) |
| DELETE | `/api/media/upload/session/:id`        | JWT               | Cancel: aborts in-flight parts, removes the staging, releases the budget now |
| GET    | `/api/media/public/:id[.webp\|.png\|.jpg]` | none         | Download public asset (cached 1 year, no auth). The bare id is the old address; the TRUE name (`<id>.webp`) is what clients emit, same object and headers, a wrong extension is a 301 to the true one ([decision](../decisions/2026-12-18/public-images-carry-their-true-name.md))                                                                                                                                   |
| GET    | `/api/media/:id`                       | JWT               | Download encrypted blob (no-cache, owner or group member); one `Range: bytes=a-b` answers `206` + `Content-Range`, `416` past the end ([ranges](#the-server-serves-byte-ranges)) |
| DELETE | `/api/media/internal/users/:userId`    | `INTERNAL_SECRET` | Delete every blob uploaded by a user (account deletion), after recording the erasure so nothing is registered for them afterwards ([erased owner](#an-erased-owner-registers-nothing-2026-11-24)), then end their upload sessions |
| POST   | `/api/media/chat-reel/:id/hold`        | JWT               | The take's CHAT HOLD before its first send: owner-only, idempotent, on the caller's own `reel-pending`, `chat-reel` or `reel`; `{dueAt}`, `403` not theirs or not a reel file, `404` unknown, `410` gone or past its window, `429` past the daily budget ([holds](#holds-one-file-for-the-feed-and-the-chats-rc-14-2026-11-01)) |
| DELETE | `/api/media/chat-reel/:id`             | JWT               | The SENDER takes back a reel sent in conversations: RELEASES the caller's OWN chat hold (a hold AND the owner), deleting the file when no post holds it; `403` otherwise, `410` on the next read once deleted ([chat-reel](#the-chat-reel-class-a-reel-sent-in-a-conversation-rc-2-2026-10-09), [holds](#holds-one-file-for-the-feed-and-the-chats-rc-14-2026-11-01)) |
| POST   | `/api/media/internal/own-archive-delete` | `INTERNAL_SECRET` | `{items:[{mediaId, ownerId}]}` - the publish queue's Delete, from social-service's withdrawal, which checked that NO live post or comment cites the ids: each deleted only when it is `ownerId`'s own `archive` object, otherwise `refused`; an unknown or purged one `absent` (`removeOwnArchive`). Not a user route: owner and class do not prove an object uncited (review of #3061; [posts](../frontend/modules/posts.md#the-background-publish-queue)) |
| DELETE | `/api/media/:id`                       | `INTERNAL_SECRET` | Delete media blob - **server-to-server only** (`assertInternalSecret`)                                                                                                           |
| POST   | `/api/media/internal/retention-class`  | `INTERNAL_SECRET` | Set an existing object's class (`ephemeral`, `archive`, `association`; required, no `null`) - see retention below                                                                |
| POST   | `/api/media/internal/retention-changed` | `INTERNAL_SECRET` | Re-read the retention durations this service HOLDS and stamps (sent by core-service on an admin change, by social-service at its boot); answers `{ refreshed, readAt }` - [retention-settings](../retention-settings.md#media-service-holds-the-durations-it-stamps) |
| GET    | `/api/media/internal/retention` | `INTERNAL_SECRET` | The retention durations this service HOLDS and when it read them, `{ held, readAt }` (`held: null` before its first read) - core-service compares them with the columns for the admin page's "pas encore appliqué aux fichiers" - [retention-settings](../retention-settings.md#media-service-holds-the-durations-it-stamps) |
| POST   | `/api/media/internal/reel-claim`       | `INTERNAL_SECRET` | `{mediaIds, ownerId}` - class `reel` on what `ownerId` uploaded; see [reels](reels.md)                                                                                           |
| POST | `/api/media/internal/poster-claim` | `INTERNAL_SECRET` | `{mediaIds, ownerId, spaceId, retentionClass}` - `poster`/`poster-association` on `ownerId`'s fresh `poster-pending` upload, bound to `spaceId`; idempotent for that space |
| POST | `/api/media/internal/poster-release` | `INTERNAL_SECRET` | `{mediaIds}` - a CLAIMED poster to `ephemeral`; any other class is refused and untouched |
| POST | `/api/media/internal/public-asset-delete` | `INTERNAL_SECRET` | `{mediaIds}` - delete PUBLIC assets (`publicAsset: true`) and nothing else; a tombstoned id answers `deleted`, any other refused untouched. social-service's question-image release ([forms](../frontend/modules/forms.md#a-questions-image-2026-11-06)) |
| GET | `/api/media/internal/poster-list` | `INTERNAL_SECRET` | every claimed poster and its space, for social-service's hourly reconciliation |
| POST | `/api/media/internal/calendar-sheet-claim` | `INTERNAL_SECRET` | `{mediaIds, ownerId, spaceId}` - `calendar-sheet` on `ownerId`'s fresh `calendar-sheet-pending` upload, bound to `calendar:<spaceId>`; idempotent for that space ([calendar](../frontend/modules/calendar.md#a-month-is-a-saved-project-and-publishing-it-freezes-two-files)) |
| POST | `/api/media/internal/calendar-sheet-release` | `INTERNAL_SECRET` | `{mediaIds}` - a CLAIMED month object to `ephemeral`; any other class is refused and untouched |
| GET | `/api/media/internal/calendar-sheet-list` | `INTERNAL_SECRET` | every claimed month object and its binding, for social-service's hourly reconciliation |
| POST   | `/api/media/internal/reel-purge`       | `INTERNAL_SECRET` | `{items:[{mediaId, ownerId}], reason}` - on the owner's say-so, one outcome per id (`deleted`/`released`/`absent`/`refused`/`failed`); `reason`: `moderation` purges every hold, `author`/`retention` release the post's; absent = an older social-service (legacy shim), any other value `400` ([holds](#holds-one-file-for-the-feed-and-the-chats-rc-14-2026-11-01)) |
| POST   | `/api/media/internal/chat-reel-purge`  | `INTERNAL_SECRET` | `{items:[{mediaId, ownerId}]}` - a salon moderator's purge: deleted only when `ownerId` (the row's author) uploaded it AND a chat holds it; every hold ends, tombstone `reel_moderated` (`410`) |
| POST   | `/api/media/internal/form-file`        | `INTERNAL_SECRET` | multipart `file` + `ownerId`: store a form answer's PLAINTEXT file as class `form-file` ([form-file](#the-form-file-class-plaintext-read-by-the-server-only-2026-10-15)) |
| POST   | `/api/media/internal/form-file-purge`  | `INTERNAL_SECRET` | `{items:[{mediaId, ownerId}]}` - delete form files, class AND owner allowlist, one outcome per id |
| GET    | `/api/media/internal/form-file/:id`    | `INTERNAL_SECRET` | The ONE read of a form file, for social-service's manager-gated download; serves nothing else |
| POST   | `/api/media/internal/live/:liveId/:name` | `INTERNAL_SECRET` | multipart `file`: one sealed live segment (1 B to 4 MiB) stored under `live/<liveId>/<name>`; 404 unless `LIVE_ENABLED` ([lives](lives.md)) |
| POST   | `/api/media/internal/live-purge`       | `INTERNAL_SECRET` | `{liveId}` - delete every object under the live's prefix, then re-list: `{deleted, failed, remaining}`; runs whatever the switch says |
| POST   | `/api/media/internal/live-list`        | `INTERNAL_SECRET` | `{liveIds}` - one id per `live/<liveId>/` folder (a delimiter listing), for social-service's orphan reaper, which purges a folder with no live row behind it; runs whatever the switch says |
| GET    | `/api/media/public/live/:liveId/:name` | none (ciphertext) | One sealed live segment, by the name its manifest gave; reached once per segment, the nginx `live_segments` cache answers every other viewer, and nginx owns its Cache-Control; 404 unless `LIVE_ENABLED`, and 404 for any path but the canonical lower-case one ([lives](lives.md#serving-a-segment-from-the-nginx-cache-wp-l4)) |

(`retention-class` refuses `reel`: that class is only ever set through its owner, and `chat-reel`, `reel-pending`, `form-file`, the three poster classes and the two month-sheet classes: they are attached at the upload that creates the object, or by a claim. Every CLIENT upload route refuses `form-file` and every CLAIMED class (`poster`, `poster-association`, `calendar-sheet`) with a 400, and `retention-class` never moves a claimed object. The poster and month-sheet claims are ONE mechanism, two families (`CLAIM_FAMILIES`): separate classes, so each family's reconcile lists and releases only its own.)

Neither `DELETE` is reachable by a client. `:id` is called by
`AssociationsService.deleteMediaBestEffort` (logos, event images, documents, form banners) and
`FormsService`; `internal/users/:userId` by core-service's erasure queue ([account-erasure](../account-erasure.md)), which retries until a 2xx - so the route answers **503 while any delete failed**, and a failed object keeps its live entry for the retry. That route
carries **no JWT on purpose** - the account is already being destroyed, so there is no token left to
present - and it is declared BEFORE the catch-all `:id` for the same reason `internal/:id` precedes
`GET :id`. **Nothing in the chat or channel paths deletes an ordinary blob** - see retention below;
the one exception is a REEL file, on its sender's release or a salon moderator's purge
([holds](#holds-one-file-for-the-feed-and-the-chats-rc-14-2026-11-01)).

## Path parameters are declared (2026-11-14)

The guard and the coverage spec are social-service's ([there](social-service.md#path-parameters-are-declared-and-one-global-guard-reads-the-declaration-2026-11-14)). **Every path
parameter of this service is declared `opaque`, and that is the decision, not an omission.** None
of them is a database key, and the service already judges each one itself, more strictly than the
guard would:

- a media id, a chunked-upload id and an upload-session id are checked against a version-4 uuid
  pattern in `media.service.ts` and `upload-session.service.ts` before anything is looked up or any
  path is built: a malformed one is a `400` (`Invalid mediaId`, `Invalid uploadId`), a well-formed
  unknown one a `404`, a purged one a `410`. The paths built from them are also resolved and
  confined to their directory;
- a live id and a segment name are uuids checked by `live-segments.service.ts`, in lower-case
  canonical form only on the public read, because that route is cached by its exact spelling;
- a part `index` is digits only, and the `userId` of the internal erasure route is only compared
  with the owners recorded in the index.

Declaring the ids `uuid` would put a looser check (any canonical shape, either case) in front of
stricter ones and change which layer writes the `400`, for nothing it protects. So what the
mechanism gives here is the other half: `route-params.coverage.spec.ts` fails on a new route whose
parameter nobody declared, and whoever adds a parameter that IS a database key writes `uuid`.

## The upload ceiling is ONE number, and the box publishes it (2026-09-24)

**Since 2026-12-14 the number is the platform setting `media_max_mb`** (default 200 MB, bounds 10 to 1000, edited at `/admin/platform`, journaled), read at every request through social-service's `/api/internal/media-limit` relay (`media-limit.ts`; `503` when the relay is down, no default, no cache). The environment variable below is deleted ([decision](../decisions/2026-12-14/the-upload-ceiling-is-a-platform-setting.md)). Large files go through upload sessions, which enforce it per request; the single-shot `POST /media/upload` is bounded by a small multer cap (`SINGLE_REQUEST_MAX_BYTES`, 10 MiB, refused on Content-Length before buffering) and by nginx, not by this number. The history that follows is why the client asks.

`GET /api/media/limits` answers `{ "maxBytes": <number> }` and takes no token. It exists because the
client used to carry its OWN copy of the ceiling.

**What the two copies were.** The client refused a file over `VITE_MEDIA_MAX_SIZE_MB`, a Vite
variable inlined at BUILD time, default 100. The server refuses a part over `MEDIA_MAX_SIZE_MB`,
default 100, and **both estates run `50`**. Nothing in CI ever wrote the Vite variable - only
`scripts/setup-env.sh`, on a developer's machine - so **every shipped build, web, APK and iOS,
allowed twice what every server accepts.**

**Measured before either number moved**, on the local estate, uploading from a logged-in page: 49 MB
answers `201`, 51 MB answers `413 File too large`. So the gap is a whole 50 MB, not the handful of
bytes the backlog item predicted, and a member could pick a 90 MB video, watch all of it go up and
be refused at the end.

**`client_max_body_size 100m` on nginx was never the opposing side.** It is the number the item named
and it never got a say: media-service refuses at half of it, first.

**The two caps also measured different bytes, and that is now explicit.** The server's ceiling
applies to the CIPHERTEXT; the picker holds a PLAINTEXT `File`. AES-GCM grows it by exactly its
16-byte tag - the IV travels beside the blob in the `MediaRef`, not inside it - so
`MediaService.uploadLimits()` returns both `maxBytes` (what the member is TOLD) and
`maxPlaintextBytes` (what a file is COMPARED against). Announcing the compared number would say
"49 Mo" of a 50 MB server, which is the bug the boundary test in
`useMessaging.mediaCeiling.svelte.test.ts` exists to keep shut.

**A build-time variable could not have fixed this**, which is the deciding argument rather than a
preference: an installed APK carries whatever value it was built with, and nothing keeps that in
step with the box. Only the box can answer.

**When the limit cannot be had, the client refuses NOTHING.** The check is an optimisation - telling
a member before the bytes go up rather than after - and the refusal that matters is the server's
`413`. A `null` ceiling never becomes an invented one; a default would be exactly the second copy
this removed. The answer is cached per origin, so one fetch serves every picker.

## Retention: a 90-day IDLE sweep on CHAT media, and nothing else deletes them

`MediaService.purgeExpiredMedia` (`media.service.ts`) deletes any **`ephemeral`** object whose
`lastAccessAt` is older than its idle window - **the admin setting `retention_idle_file_days`
(90 days by default) as it stood at the file's UPLOAD**, stamped on the entry as `idleRetentionMs`
since 2026-11-14, and `RETENTION_MS` = 90 days for a file uploaded before
([retention-settings](../retention-settings.md)) - leaving a tombstone that is itself
trimmed after 90 days. It runs at boot, hourly (`DEFAULT_SWEEP_MS`, overridable with
`MEDIA_RETENTION_SWEEP_MS`); a `download()` judges only its OWN entry (below). **It was 30 days until 2026-09-23** - what
moved it, and why moving it is not the same decision as the one taken in August, is §6 of
[storage-forecast](../infrastructure/storage-forecast.md).

Four consequences, all of which matter and none of which are obvious:

- **`lastAccessAt` is refreshed on every download**, so anything still being viewed never expires.
  The window measures _idleness_, not age.
- **The sweep is an ALLOWLIST since 2026-10-01: it takes `ephemeral` and nothing else** -
  `isSweepable`, the ONE predicate the sweep and `getStorageStats` both call. Every other class, a
  public asset, and an object with NO class are all kept. Why it flipped is the next section.
- **Account deletion reaches a user's uploads since 2026-08-11, message deletion deliberately does
  not.** `upload` records the JWT's `sub` as `ownerId` - the only attribution possible on a service
  that sees ciphertext - and `removeAllOwnedBy` deletes those objects, skipping what
  `survivesAccountDeletion` names: public assets (a logo outlives the member who uploaded it) and
  `association` documents (the vault belongs to the association). Blobs stored before that change
  have no owner and cannot be backfilled. Message deletion is left to the sweep **by design**:
  forwarding copies the `MediaRef`, so a blob can be cited from conversations the deleter cannot see
  and no reference count is computable here. Deleting a community still only archives it.
- **A user-visible effect:** a photo nobody re-opens for the window is gone from the server, so a new
  device or a reinstall can never fetch it. The client says so explicitly since 2026-08-11 - the
  service answers `410` with `purgeReason = retention_expired` and all four media surfaces render an
  expired state (`isMediaPurgedError`). **The label names no number**, because a message rendered
  today may be explaining an object swept under a different window.
- **What a tombstone keeps (review of #4055).** Every purge writes its tombstone through ONE builder,
  `tombstoneOf`. A purge BY TIME (`retention_expired`, `reel_expired`) of a pending REEL upload
  (`reel-pending`, `chat-reel`) keeps `ownerId` and `retentionClass` for the tombstone's 90 days
  (register C6) - no other class does, a swept attachment, form file or poster keeps no personal data - so the reel claim can answer the uploader that their own pending upload
  `expired` (social-service turns it into `reel_media_expired`, and the publish queue uploads the
  file again). A delete, a moderation or an erasure keeps neither, and the account erasure strips
  the owner from the time-purge tombstones it finds. Tombstones count toward no daily upload bound.

The index is **two Postgres tables** since 2026-12-05 ([below](#moving-the-state-to-postgres-owner-2026-12-05));
until then it was a JSON file (`media_meta/media_metadata.json`), which is now its rollback snapshot. If an entry is lost,
`download()`'s `setAccess` re-creates the entry with `createdAt = now`, silently restarting every
object's clock **and losing its class** - which is why the backfills below run at every boot rather
than once. Since the allowlist, a lost class means "kept", never "swept".

**The JSON file was written atomically and one write at a time (2026-10-11).** `persistMetadata` used
to be a bare `writeJson` onto the index, called un-awaited from many paths at once: two writes could
interleave on the one file, and a crash mid-write left a truncated JSON - every entry lost at the next
boot. Its temp-then-rename, queued write survives as the rollback snapshot's (`MediaIndex.queueSnapshot`,
pinned by `media-index.spec.ts`); `persistMetadata` and its spec went with slice 1.

### A purged object reads as 410, an absent one as 404 - and both were already typed (measured 2026-10-08)

Closed from the backlog entry of 2026-09-05, whose two premises were both stale:

- **"`downloadPublic` backfills from storage, `download` does not"**: that fallback was DELETED (it
  published any blob it was asked for). `downloadPublic` answers `not_found` for a missing entry
  too. There is no storage-side answer to copy: when the object is gone, storage holds nothing that
  says it was purged. The ONLY record is the tombstone, kept `META_TOMBSTONE_MAX_AGE_MS` = 90 days
  after the purge; past that, a purged id and an id that never existed are the same fact, and the
  404 is by construction.
- **"the client renders a red failure"**: `fetchMediaObject` and the segmented reader throw
  `MediaPurgedError` (410) and `MediaNotFoundError` (404) at the response, `mediaFailureCause` reads
  them by type, and both are permanent (`isRetryableMediaFailure`): a `warn`, no retry button, no
  loop. 410 shows the surface's "expired" label, 404 the shared `media_error_not_found`.
  `media.service.range.spec.ts` pins the server's two answers.

**Measured on production, read-only**: `/api/media/:id` (GET, not `/public/`) over the host nginx
`canari-prod` access logs, 2026-09-24 17:20 to 2026-10-08 01:21 (about 13 days; the rotated set
starts at the migration cutover): **612 requests - 611 `200`, 1 `410`, 0 `404`**. The one 410 is on 2026-09-25 (one object, not
attributed). So a 404 on this endpoint is not a population today; if
the count ever moves, the tombstone window above is the first lever, not a storage lookup.

### The sweep is an allowlist: an association's document was swept (2026-10-01)

**The report.** On `canari.emse.fr`, downloading a document from the `les-rootz` vault answered
`GET /api/media/<id> -> 410` while the document row and the vault key both answered 200. The vault
upload (`AssociationDocumentManager.svelte`) named **no retention class**, and the sweep then took
every idle object that no exemption named - so a document uploaded 2026-08-22 and never reopened was
deleted after the 30-day window of the time (~2026-09-21). A list of exemptions protects only what
somebody thought of; the vault was nobody's thought.

**What was measured on production, read-only (2026-10-01).** The tombstone of that object now reads
`manual_delete` at 10:01 that day, not `retention_expired`: the member had deleted the dead row and
uploaded two documents a minute later, and `remove()` **rewrote the tombstone**, erasing the only
record that the sweep was the cause. The 410 itself proves it was `retention_expired` before - no
other state answers 410. Across the estate: 4 document rows in 2 associations, **all 4 live and
unclassified** (one already 36 days idle, which the 90-day window would have taken in December); 0
rows pointing at a purged object, so no other vault document is lost today. Every other association
media - 91 logos, 16 card icons, 2 event images - is a public asset and was never at risk. One
community image (`channel_workspaces`) was unclassified, uploaded before `uploadRaw` sent `archive`.

**The design now**, `RetentionClass` in `media.service.ts`:

| Class          | Who sets it                                                                                                                 | Idle sweep                                   | Account deletion |
| -------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------- |
| `ephemeral`    | the client, for chat and channel media; social-service on a post release                                                    | **takes it**                                 | takes it         |
| `archive`      | the client, for feed media and avatars; social-service's boot backfill                                                      | keeps                                        | takes it         |
| `association`  | the client, for a vault upload; social-service on `createDocument` and at boot                                              | keeps                                        | **keeps**        |
| `reel`         | social-service's CLAIM, proven by `ownerId` ([reels](reels.md)); a client older than `reel-pending` at upload; DERIVED from the holds while a post holds a file ([holds](#holds-one-file-for-the-feed-and-the-chats-rc-14-2026-11-01)) | keeps                                        | takes it         |
| `reel-pending` | the client at upload of a FEED reel ([below](#the-reel-pending-class-a-feed-reel-whose-post-does-not-exist-yet-2026-10-11)) | **by AGE: 24 h from upload**, unless claimed | takes it         |
| `chat-reel`    | the client at upload ([below](#the-chat-reel-class-a-reel-sent-in-a-conversation-rc-2-2026-10-09)); DERIVED from the holds when only a chat holds a file (the chat-hold route moves a `reel-pending` here) | **by AGE: 30 days from upload**, or from its written chat hold | takes it         |
| `form-file`    | social-service only, at `internal/form-file` ([below](#the-form-file-class-plaintext-read-by-the-server-only-2026-10-15))   | keeps - social-service's purge deletes it    | takes it         |
| `poster-pending` | the client at upload of a booking space's POSTER, and nothing else ([bookings-chantier](../bookings-chantier.md#wp-b6-as-built---file-answers-the-poster-the-purge-the-export-2026-10-18)) | **by AGE: 48 h from upload**, unless claimed | takes it |
| `poster` | social-service's `internal/poster-claim`, proven by `ownerId`, bound to ONE space; moved out by `internal/poster-release` alone | keeps | takes it |
| `poster-association` | the same claim, for an entity's space | keeps | **keeps** |
| `calendar-sheet-pending` | the client at upload of a month's photo, PDF or PNG, and nothing else ([calendar](../frontend/modules/calendar.md#a-month-is-a-saved-project-and-publishing-it-freezes-two-files)) | **by AGE: 48 h from upload**, unless claimed | takes it |
| `calendar-sheet` | social-service's `internal/calendar-sheet-claim`, proven by `ownerId`, bound to ONE space; moved out by `internal/calendar-sheet-release` alone | keeps | **keeps** (the month is the space's, not the uploader's) |
| none           | an old client, anything before 2026-10-01, an entry re-created after an index loss                                          | **keeps**                                    | takes it         |

- **The client's `encryptAndUpload` takes the class as a REQUIRED argument**, so no new call site
  can forget it the way the vault did.
- **The internal route requires a class and accepts no `null`.** It used to read an ABSENT key as
  `null`, the release - a body that forgot the field silently moved a batch onto the idle clock.
- **`remove()` keeps an existing tombstone's date and reason**, so the next loss stays readable
  after the member deletes the dead row.
- **Unclassified entries since 2026-12-08**: see
  [the one-off pass](#the-one-off-classification-pass-and-the-download-that-minted-entries-2026-12-08).
- **The cost, measured**: the 225 live unclassified objects (~31.5 MB on 2026-10-01, mostly legacy
  chat media) are now kept for ever, and so is every chat upload from an installed client older than
  this change. `getStorageStats` reports them as `unclassified*`, and the vault as `association*`,
  each with its own line in `/admin/storage` - an exempt class folded into a total is one whose
  growth nothing can see.

**What the client shows.** `fetchVaultCiphertext` (`$lib/associations/vaultDownload.ts`) is the one
fetch of a vault document for the vault AND the reviewer page; it throws `MediaPurgedError` on a 410
(the type every chat media surface already reads), and both pages show a notice saying the file is
no longer stored and must be uploaded again - with an "upload again" button in the vault, and "the
association must upload it again" on the reviewer page. Before, it was a generic "download failed",
and a protected document's 410 read as a wrong password.

**Recovery is a restore, not code.** Snapshots of the object store taken while that blob existed still
exist in the backups, and so does the row holding what is needed to decrypt it. Whether to restore is the
user's call ([backup](../infrastructure/backup.md)).

**Read on production, 2026-11-14, read-only.** All 8 vault documents (`association_documents`) have
a metadata entry of class `association`, none tombstoned; `association` is its own class in the
index (8 entries beside 516 `ephemeral`, 323 `archive`, 180 public assets) and its own line on
`/admin/storage` (`associationCount`); the 61 `retention_expired` tombstones name no document,
and the access log held no `410` at all over the 12 hours it kept.

### The archive class: the feed is not a conversation (2026-09-23)

**A post is a permanent row whose body was on an idle clock, and half of them had already rotted.**
Measured on production the day this shipped: of the 44 media the feed referenced, **22 were already
`retention_expired`** - 26.7 MB of 40.8 MB - and every one belonged to a post from May, still on
screen, rendering an expired box. A conversation scrolls away, so idleness is the right question to
ask of it; a post that nobody has scrolled back to is not a post nobody wants.

`retentionClass: 'archive'` exempts an object from the sweep for ever. **The client sets it at
upload, because the server holds ciphertext and is the one party that cannot tell which surface a
blob came from** - `encryptAndUpload(..., 'archive')` at the three post call sites, and `uploadRaw`
unconditionally (group avatars and community images).

**It is deliberately NOT `publicAsset`, and that is the whole design.** That flag does two other
things: it opens `GET /media/public/:id` with no JWT, and it is skipped by `removeAllOwnedBy`.
Reusing it would have put post ciphertext on an unauthenticated route AND silently stopped account
deletion reaching a departing member's photos. **Exemption from the idle sweep is not exemption from
erasure**, which is why `removeAllOwnedBy` calls `survivesAccountDeletion` rather than the inverse
of `isSweepable`, and why a test asserts exactly that.

Since nothing expires an archived object, whatever deletes the row that cites it must say so:

| Route                                      | Secret            | What it does                                                                                                                           |
| ------------------------------------------ | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/media/internal/retention-class` | `INTERNAL_SECRET` | `{mediaIds, retentionClass}` - `'archive'`/`'association'` classify, `'ephemeral'` RELEASES; a missing class is a 400. Batches of 500. |

Social-service calls it through ONE helper, `applyMediaRetentionClass`
(`src/internal/media-retention-class.ts`). `AssociationDocumentRetentionService` classifies every
vault document `association` at boot, and `createDocument` classifies the new row's blob - the
repair for an installed client too old to send the class. `PostMediaRetentionService` owns the feed's
two halves:

- **Release**, on `deletePost` and `deleteComment` - the object is moved to `ephemeral` and the
  sweep takes it in its own time. It must NAME `ephemeral`: an object with no class is one the
  allowlisted sweep never takes. Deliberately not an immediate delete: an edit that
  merely removes an image reaches the same path. `deleteComment` releases the replies' media too,
  since the replies go with it.
- **Backfill**, at every boot - one SQL pass over `posts`, which is also the repair after an index
  loss. Note the two shapes: a post carries an ARRAY under `images`, a comment carries ONE media as
  an OBJECT under `media`, and reading either with the other's accessor silently finds nothing.

Neither call may fail a user's delete, so both are best-effort **and both log** - a classify that
fails is re-applied at the next boot; a release that fails only keeps an object longer than needed.

**`archiveCount` / `archiveBytes` are reported separately in `/admin/storage`**, because an exempt
class folded into a total is a class whose growth nothing can ever see - the same defect the bucket
breakdown was split to fix on 2026-08-18. At the rate measured on the day it shipped (40.8 MB over
4.5 months, ~110 MB/year) this is indolent; the line exists so that stays a measurement.


## One request body is at most 8 MiB (2026-10-10)

_Superseded on the server side since 2026-12-07: the staging, the memo, the opener and the lock
described below now live in Postgres and the object store - see
[slice 3b](#slice-3b-the-legacy-chunk-route-built-2026-12-07). The client half and the 8 MiB rule stand._

The host's WAF drops any body over 10 MiB ([host-waf-body-limit](../infrastructure/host-waf-body-limit.md)), so the client sends a single-request upload only up to 8 MiB of ciphertext and uses `upload/chunk/init` + 8 MiB chunks + `complete` above it. The server needed no change (chunks append in order, 100 MB policy). A chunk that fails restarts the whole upload under a new session: this route has no offset. The upload SESSIONS below do, and a chat reel goes through them since RC-5 ([reels-in-chat](../frontend/modules/reels-in-chat.md#14-what-the-resumable-outbox-rc-5-built-and-what-it-owes-on-devices-2026-10-19)). The abandoned session is released by `DELETE /media/upload/chunk/:id` (204, owner-checked, idempotent, logged), and `POST .../complete` is idempotent: a repeat for a finished session answers the same mediaId from a `<uploadId>.done` sidecar in the chunk directory (survives a restart, aged out by the 24 h orphan sweep). The record is written (temp + rename) BEFORE the staging is removed. A lost or expired session answers 404 (`NotFoundException`), which the client reads as "session lost" and mends with a new one. The in-memory opener map is what refuses another member's `complete`: it is KEPT across a failed complete (the staged bytes wait for the re-ask) and dropped only on success, abort, an over-cap append or the sweep; it is unknown after a restart. **The opener check covers all three routes** (append, complete, abort; 403 for another member), and the opener is recorded only AFTER the staging file exists, so a refused init registers nothing for the sweeper to race. **If the memo cannot be written (full disk) the staging file and its opener are KEPT**: the `complete` still answers its mediaId, and a re-ask re-assembles under the opener check instead of meeting a 404. Abort, complete and append share one per-uploadId lock, so a `DELETE` during an in-flight `complete` waits for it (the object survives, the memo answers the re-ask) and an abort after a finished `complete` is a no-op success; the sweep removes a stale `.done` / `.done.tmp` like any other file of the directory. **The client pauses between the three `complete` asks** (2 s, then 4 s, a function of the attempt counter; a cancel interrupts the pause; the pause is injectable so tests assert the schedule, not a clock). **Limits, stated**: a memo hit does not check that the object still exists; `DELETE` does not remove the memo, so a cancel racing a successful `complete` leaves the object and the memo; a memo that could not be written followed by a re-ask stores the object a second time (the first is left to the idle sweep); the single-request route (< 8 MiB) has no memo at all.

## The `reel-pending` class: a feed reel whose post does not exist yet (2026-10-11)

The reels audit ([reels](../frontend/modules/reels.md)) found that a feed reel was uploaded as
`reel` and claimed only by `createPost`, so a `createPost` failure, a kill between the two calls or
a cancel there left 14-35 MB nobody cited and nothing reaped. The client now uploads `reel-pending`
(`FEED_REEL_UPLOAD_CLASS` in `publishReel.ts`); `claimReels` PROMOTES it to `reel`, the only path
from one to the other; the sweep's allowlist (`isSweepable`) takes `reel-pending`, and `isDue` makes
it due `MEDIA_PENDING_REEL_TTL_MS` (default 24 h) after `createdAt` - reads move nothing. The
tombstone says `retention_expired` (`410`). What is NEVER deleted: a claimed reel is `reel`, and every
reel stored before this class (uploaded `reel`) keeps its old life - the sweep was given a NEW name
rather than a predicate over the old one, so no existing object became sweepable. `retention-class`
refuses `reel-pending`, which would otherwise make a claimed reel's blob sweepable under its live
post. Old server + new client: the class is unknown there, so the object is stored unclassified
(kept) and the claim sets `reel` - nothing lost. The storage stats carry `pendingReelCount/Bytes`
and an `overdue` pair (not yet drawn on the admin page, like `chat-reel`'s). Pinned by
`media.service.reel-pending.spec.ts`.

**The claim and the sweep cannot interleave into a dead post (review of #1744).** The sweep used to
judge an entry, `await` the store's delete, then write the tombstone FROM THE STALE ENTRY - so a
claim landing in that await (a `createPost` arriving more than a day after its upload, a phone
suspended mid-publish) promoted the entry, the post was saved, and the object was deleted under it:
a live reel answering `410` to everyone. Now (1) `claimReels` REFUSES a `reel-pending` entry that is
already due instead of promoting it - the member publishes again; (2) the sweep re-reads every entry
from the index, judges it and writes its tombstone in ONE synchronous step, BEFORE the delete, so a
claim during the delete meets a tombstone and refuses, and an entry promoted (or replaced by a
download's `setAccess`) before the sweep reaches it is judged as it is now. **The window has a
floor**: `MEDIA_PENDING_REEL_TTL_MS` under 1 h stops the service at boot (`86400` meant as seconds
would be 86 s), and the effective value is logged at boot. **Every deletion is logged** with its id,
class and age; the run summary counts per class and names each class's window; a run deletes at most
500 objects and says so when it stops there.

**The 500 is a ceiling because the sweep is SINGLE-FLIGHT (review of #1744).** Boot, the interval
and - until then - every `download`/`openDownload`/`downloadPublic` each started their own run, so
N overlapping callers could delete N x 500 objects, and every read waited for a whole sweep to learn
whether ITS object was due. Now `purgeExpiredMedia` hands a caller arriving mid-run the run in flight
(`sweeping`), and the download paths call none of it: `expireIfDue` judges the requested entry alone
with the same `isDue`, tombstones and deletes it through the same `tombstoneAndDelete` the sweep
uses, and the read answers `410`. `downloadPublic` judges nothing - a public asset is never
sweepable. Pinned by `media.service.sweep-single-flight.spec.ts` (three concurrent callers, 1500 due
objects, 500 deleted; a read answered while a sweep is held in flight).

## The `chat-reel` class: a reel sent in a conversation (RC-2, 2026-10-09)

**Server half of [reels-in-chat](../frontend/modules/reels-in-chat.md). Draft, waiting for review: nothing
sets the class yet** (the sender is RC-4, the resumable upload RC-5), so on production it reads zero.

- **Swept by AGE from upload, never by idleness.** `isDue(entry, now)` is the ONE clock the sweep and
  the stats share: an `ephemeral` object is due when nobody has read it for 90 days, a `chat-reel` when
  `createdAt + 30 days` has passed. `lastAccessAt` moves on every download, so an idle clock would let a
  reel watched every 29 days live for ever, against the sentence shown to the sender. `isSweepable`
  stays an ALLOWLIST of classes (`ephemeral`, `chat-reel`): `reel`, `archive`, `association`, an
  unclassified entry and a public asset are still kept by omission, and a spec pins each.
- **`410`, not `404`.** The sweep tombstones `reel_expired`, the sender's delete `reel_deleted`, and
  `isGoneTombstone` answers both (and `retention_expired`) as `purged`. `manual_delete` keeps its older
  `404`.
- **The client names the class, which is safe** where `association` is not: a client labelling something
  `chat-reel` gains only a SHORTER life (the class can only shorten a life, never extend one) and pays the
  budget. It is CLIENT-NAMED, so nothing here proves a blob is a reel. It cannot be applied to an existing id.
- **Daily budget, 500 MB per member per rolling 24 h** (user, 2026-10-09), counted from the live
  `chat-reel` entries of the caller (`size` is recorded for this class only) PLUS the bytes reserved by
  uploads still in flight, refused `429` BEFORE the bytes are stored - the ONE `429` of this service whose
  body carries a `code`, `chat-reel-over-budget` (`CHAT_REEL_OVER_BUDGET`): the client reads that code, never
  the message, and fails the take's sends for good, while every other `429` stays transient (RC-13). **The check and the reservation share
  one synchronous run** (`reserveChatReelBudget`), released in a `finally` in the run that registers the
  entry: the first version checked, then awaited the store write, then registered, so N concurrent uploads
  all passed (found by review). A failed write rolls the reservation back. A `chat-reel` with no `ownerId`
  is an error (logged, 500), never a free pass. A swept or deleted reel gives its bytes back; that is
  accepted, the loop costs the member's own bandwidth.
- **A chunked upload declares `{retentionClass: 'chat-reel', totalBytes}` at `upload/chunk/init`**: the
  budget is reserved there (so an over-budget member stages nothing), a chunk past the declared total is a
  `413`, completion by another member is `403`, and the reservation is released on completion, on error and
  when the orphan sweep finds the staged file gone. The reservations make a per-owner session cap
  unnecessary (500 MB / 100 MB = five sessions at most). A session that declares nothing and names
  `chat-reel` only at completion is still checked there (assembly), after staging: the RC-5 client declares
  at init - and uses the upload sessions below, not this route.
- **ROLLBACK HAZARD.** The index holds no schema version. A build older than this one that boots on the
  same `media_metadata.json` does not know `chat-reel`: `isSweepable` is an allowlist, so it never sweeps
  these entries (they live on, size unbounded by age), and a `reel_expired`/`reel_deleted` tombstone is not
  a `410` there but a `404` (only `retention_expired` is). Both are the safe direction (nothing deleted
  early) and heal on the roll-forward; the cost is a wrong status while rolled back. A meta version was
  considered and not added: an old build rewrites the file without the field, so it could not protect
  against the very build it is meant to warn about.
- **The sender's delete is an ownership allowlist, and since RC-14 it releases a HOLD**:
  `DELETE /api/media/chat-reel/:id` acts only on an object that a conversation holds (a `chat`
  hold, which every `chat-reel` upload has) AND whose `ownerId` is the caller. A feed photo, a vault
  document, a feed reel nobody sent, an unclassified blob, an object with no recorded owner or
  somebody else's reel are `403`. **Why the sender may delete a file at all, when ordinary chat media
  is never deleted on a message's deletion: no other PERSON's message cites it.** Ordinary media is
  forwarded - the `MediaRef` is copied into conversations the deleter cannot see - so the server
  cannot count its citations. A reel message cannot be forwarded, and when one take reaches several
  conversations and the feed as ONE file (D-oneblob, D-onefile, the owner, 2026-10-30) every citation
  is the SENDER's own fan-out. So the delete releases the sender's `chat` hold: the file goes when that
  was its last hold (a chats-only take - exactly RC-2's behaviour), and stays when a post still holds
  it (`released`, the post's own end then takes it). A repeat after a release answers success.
  Which conversations a take reached is known only to the sending device (reels-in-chat 15.7).
  [Holds](#holds-one-file-for-the-feed-and-the-chats-rc-14-2026-11-01) has the whole model.
- **Account deletion takes it** (not `survivesAccountDeletion`).
- **Stats**: `GET internal/storage-stats` gains `chatReelCount`, `chatReelBytes`,
  `chatReelOverdueCount`, `chatReelOverdueBytes` and `chatReelRetentionMs`; an overdue figure that does
  not fall back within a sweep interval says the sweep stopped.
- **NOT DONE, owed**: the salon SEND of a reel (RC-8: the server half - the declaration and the
  moderator's purge - is RC-14's, [holds](#holds-one-file-for-the-feed-and-the-chats-rc-14-2026-11-01)),
  the `/admin/storage` panel line in the frontend, the client's
  `encryptAndUpload` class argument now accepts `'chat-reel'` but nothing passes it, and the storage
  forecast re-read with a real send rate (RC-0). **Tested with unit specs over a stubbed store, NOT
  against a real media-service over HTTP**: that bench run (window shortened by env) is still owed.

## Holds: one file for the feed and the chats (RC-14, 2026-11-01)

**Why.** The owner decided on 2026-10-30 that a take sent to several conversations is ONE stored file
(D-oneblob) and that a take published on CanaReels AND sent to conversations is ONE file too
(D-onefile, [reels-in-chat 15.3-15.5](../frontend/modules/reels-in-chat.md#153-retention---the-file-lives-as-long-as-its-longest-hold)).
A published reel ends when social-service's `reel-purge` says so; a chat reel ends by AGE. Letting
either clock delete the object would pull it from under the other, so each object carries HOLDS and
goes only with the last one.

**The model** (`MediaHolds` in `media.service.ts`, read by ONE function, `holdsOf`):

| Hold | Placed by | Released by |
| --- | --- | --- |
| `post` | social-service's claim at post creation (`internal/reel-claim`) | `internal/reel-purge` with reason `author` or `retention` |
| `chat` `{heldAt, dueAt}` | the take, `POST /api/media/chat-reel/:id/hold`, before its first send (or the upload itself, for a `chat-reel`) | the age sweep at `dueAt`; the sender's `DELETE /api/media/chat-reel/:id` |

- **Ends every hold at once**: `reel-purge` with reason `moderation` (a feed moderator, an admin),
  `internal/chat-reel-purge` (a salon moderator) and the account deletion.
- **No migration of the index.** An entry with no `holds` field reads them from its class: a `reel`
  is one post hold, a `chat-reel` one chat hold due 30 days after its upload - exactly what every
  build since RC-2 wrote. `holds` is written the first time a hold changes, and never left empty: the
  last release deletes the object.
- **The class is DERIVED and still written** (`writeHolds`): `reel` while a post holds the file,
  `chat-reel` otherwise. An older build reading the same index keeps a `reel` by omission and sweeps a
  `chat-reel` 30 days after its upload. **That is why the hold route moves a `reel-pending` to
  `chat-reel`**: a rolled-back build would sweep a held `reel-pending` at 24 h, under live messages.
  Rolled back, such a file is swept 30 days after its UPLOAD rather than its hold - earlier by the
  minutes between the two, and still after every message's hint, which counts from the press that
  precedes the upload. A file a post also holds is `reel` and kept by omission there. No client
  creates a hold before this build is on both estates.
- **The sweep and the stats read the holds** (`isSweepable`, `isDue`): a written hold set is
  sweepable only when no post holds it and a chat hold remains, due at that hold's `dueAt`. A held
  `reel-pending` is therefore not swept at 24 h. `getStorageStats` adds `sharedReelCount/Bytes` (files
  a post AND a chat hold, counted inside `reel*` too): a `reel*` line that stays up after the reel
  worker ran is read against it before it is called a fault.
- **The hold route** (`holdForChat`): owner-only, idempotent (a repeat answers the existing `dueAt`),
  on the caller's own `reel-pending`, `chat-reel` or `reel` and nothing else. It charges the file's
  size (read from the store) against the 500 MB daily budget ONCE, at the hold - a `chat-reel` upload
  was charged at its upload and is not charged again. The budget now sums every entry whose chat hold
  was placed in the last 24 h, whatever its class. A `reel-pending` past its 24 h window is `410`:
  the sweep may be deleting it, and the take uploads its own file. The check, the charge and the
  write share one synchronous run after the store's answer, judged again from the index as it is
  then.
- **The claim** (`claimReels`) accepts a held file (`chat-reel` -> `reel`): it adds the post hold
  and keeps the chat hold and its due time. One whose chat hold already lapsed is refused, as an
  overdue `reel-pending` is.
- **A lapsed chat hold keeps nothing.** Under a live post it is only a record that the chats' life
  ended (`liveChatHold`): the stats do not count the file as shared, a new take's hold on the
  published reel is placed afresh with a new `dueAt`, and `chat-reel-purge` refuses it - a salon
  moderator cannot reach a published reel through a hold that has lapsed.
- **Every delete these paths make writes its tombstone BEFORE awaiting the store**
  (`tombstoneThenDelete`, the sweep's rule). Judging, awaiting, then writing the tombstone let a hold
  or a claim placed during the await be overwritten: a take told `held` whose recipients then read
  `410`, or a post saved on a file deleted under it. Anything arriving during the await now meets the
  tombstone and refuses. A FAILED delete puts the entry back, unlike the sweep: these callers answer
  `failed` and retry, and a retry meeting a tombstone would read `absent` and strand the file.
- **`reel-purge` carries its reason**: `moderation` deletes; `author` and
  `retention` answer `released` for a file whose chat hold is still live (the author's post delete
  leaves the chats their 30 days, D-postdelete), and delete otherwise. Tombstones: `reel_moderated`
  for a moderated file a chat held, `reel_expired` for one whose chat hold had lapsed, the old
  `manual_delete` for a reel no conversation ever held. `reel_moderated` is answered `410` like the
  other reel tombstones; no client is told the reason (a DM is not told that a salon was moderated).
  **No reason at all is an older social-service** (a deploy-order window, the
  [legacy shim](../legacy-compatibility.md)): it gets the old delete for a file no LIVE chat hold
  keeps. For one a live chat hold keeps, the post hold is RELEASED and the answer is `refused` -
  logged; that caller cannot say whether it is a moderator or the post's end, and the release is the
  safe reading. Released, not merely refused, because the old caller drops its post row on any
  answer: a `post` hold left behind would keep the file for ever. Answered `refused`, not `released`,
  because an older reel worker counts outcomes by name. Any other value is a `400`.
- **`internal/chat-reel-purge`** (`purgeChatReels`) is the salon half. social-service proves what it
  owns - the caller holds `channel.moderate` in the community of the salon whose row it deletes, and
  that row (found by its id AND its salon) declares the file (`channel_messages."reelMediaId"`,
  migration 122, approved by the owner 2026-10-30). This service proves the rest: the file's
  uploader is the ROW's author (a row declaring another member's file is refused - a lying author can
  only offer up a file of their own), and a LIVE chat hold keeps it (a feed reel nobody sent, a
  photo, a document are refused). The purge runs after the message delete committed and the salon
  was told, in the background and never gating the answer; it is tracked with the salon's fan-outs,
  so a replaced replica's SIGTERM waits for it.
- **`setRetentionClass` on a held file**: `ephemeral` (the post's release fallback when `reel-purge`
  was unreachable) ends the post hold only; any other class drops the holds and keeps the file
  longer, the safe direction.
- Pinned by `media.service.chat-holds.spec.ts` (each of the above over a stubbed store),
  plus the two races (an author delete against a take's hold, a sender's delete against a post's
  claim), a failed delete's restore, the shim and the lapsed hold;
  `media.controller.reel-purge.spec.ts` (the reason, absent or refused), and on the social side
  `channel-reel-purge.integration.spec.ts` (real PostgreSQL: salon S's moderator and salon T's file,
  the lying declaration, migration 122 twice). **Not run against a real media-service over
  HTTP**: that bench run is owed with RC-2's.

## Live segments: outside the index, deleted by prefix (WP-L3, 2026-10-18)

A live's sealed segments are stored under `live/<liveId>/<name>` and are NOT entries of the metadata
index: one every few seconds would rewrite the whole JSON index every few seconds, and nothing the
index records applies (the owner is the live, the retention its end, the reaper social-service's live
sweep, which purges by prefix). So the idle sweep and the account fan-out never see them, and
`getStorageStats` reports them as `liveSegmentCount` / `liveSegmentBytes` instead of `untracked`. The
contract, the switch and the proof the purge answers are on [lives](lives.md).

## The `form-file` class: plaintext, read by the server only (2026-10-15)

The file of a form's FILE question (a CV) is the ONE object here that is **not** end-to-end
encrypted: the form's managers read it, through social-service
([forms](../frontend/modules/forms.md#the-file-question-2026-10-15)). Everything below keeps that
plaintext away from every route a client can reach:

- **Stored only by `POST /media/internal/form-file`** (secret-gated), with the uploader as `ownerId`.
  `clientRetentionClass` refuses the class on every client upload route (simple, chunked, session),
  and `internal/retention-class` refuses to move an object onto it or off it.
- **No contentType is recorded.** `isPublicAssetEntry` reads any `image/*` content type as a PUBLIC
  asset - a recorded `image/jpeg` would have put a member's CV photo on `GET /media/public/:id`, which
  needs no auth. social-service keeps the real type in `form_files.contentType`.
- **`GET /media/:id` answers 404** for it, whole or ranged: that route has no per-object ACL, and a
  member holding the id must not read another's file. **So does `GET /media/internal/:id`**: secret-
  gated, but its caller is chat-delivery's push media proxy (`/api/mls/push/media/:id`), which any
  member's device reaches with an id. The only read is `GET /media/internal/form-file/:id`, used by
  social-service's manager-gated download - and it serves nothing BUT form files
  (`MediaService.download(id, formFile)`), so it is not a second door into ordinary media either.
- **An image loses its metadata before it is stored** (`stripImageMetadata`, user decision
  2026-10-15): a JPEG, PNG or WebP is re-encoded by sharp with NO EXIF (GPS included), ICC or XMP,
  after `rotate()` has applied the orientation the EXIF carried. The format is read from the bytes'
  signature, never from sharp's guess, so a corrupt JPEG is a `422` rather than stored unstripped.
  A PDF (or anything else) is stored byte for byte. The answer carries `{ mediaId, sizeBytes }`, the
  STRIPPED size, which is what social-service records.
- **The STORED size is capped at `FORM_FILE_MAX_BYTES` (8 MiB)**, social-service's own number, which
  also bounds its download. A re-encode at q90 GROWS a photo already saved at a low quality (a q70
  6.3 MB JPEG became 8.3 MB), so the strip steps down q90, 80, 70, 60, 50, 40 (a PNG: default, then
  maximum compression) until it fits, and answers `422` if nothing does. Before this, an 8 MiB scan
  could be stored at ~10.5 MiB and never downloaded again. The route also refuses more than 8 MiB
  received.
- **Every decode of a member's image is bounded to 40 Mpx** (`boundedSharp`,
  `IMAGE_DECODE_MAX_PIXELS`), read from the header before any pixel is allocated: here and on the
  logo route `POST upload/public`. Measured on a 1.5 MB JPEG declaring 16000x16000: unbounded, the
  process went from 41 MB to a 1613 MB RSS peak in 875 ms; bounded, it peaked at 42 MB and refused in
  2 ms. This process carries every chat medium, so the OOM killer taking it down takes all of them.
- **It cannot become anything else**: no reel claim, no promotion to a public asset, and
  **`DELETE /media/:id` refuses it** (403, `isServerReadOnly`): that route is secret-gated but its
  callers delete on behalf of a member, and a form file is deleted by the retention purge alone.
- **The idle sweep keeps it; social-service's purge deletes it** through
  `POST /media/internal/form-file-purge`, whose ALLOWLIST is two facts both required - class
  `form-file` AND `ownerId` equal to the uploader named by the caller. A chat object, a reel, a vault
  document or an unclassified object is `refused` even when its id is handed over. Each deletion is
  logged and tombstoned `retention_expired` (a later read is a 410); a store failure is `failed` for
  that one id and the next is still deleted.
- **Counted**: `formFileCount` / `formFileBytes` in the storage stats - a count that only grows is the
  purge stopped. Not yet drawn on `/admin/storage`.

Account deletion takes it with the rest of the member's uploads; the form's manager then reads
"Fichier supprimé" (the download marks the row purged on media's 404/410).

## Upload sessions: streamed, resumable, every body under 8 MiB (WP-S1, 2026-10-10)

Server half of [media-streaming-upload](media-streaming-upload.md), **additive**: its FIRST client is the chat-reel outbox
([reels-in-chat RC-5](../frontend/modules/reels-in-chat.md#14-what-the-resumable-outbox-rc-5-built-and-what-it-owes-on-devices-2026-10-19), draft, behind the writer switch: 1 MiB parts, the state recorded in the encrypted
outbox row before the first part, the status read after a kill; `DELETE /:id` sent by the member's
withdrawal of the entry, whatever it was doing, and by a refusal for good - never by an abort, so a
teardown's session is resumed; only a JSON 404 is read as "gone", an edge page is retried); the general writer (S2) is not built,
and the single-block `POST /upload` and the `upload/chunk/*` routes are untouched. Code:
`upload-session.service.ts` (the state), `upload-session.ts` (pure geometry, header check, mutex), the five
routes in `media.controller.ts` (NO `FileInterceptor`: a spec reads the route metadata).

- **`init`** declares `totalBytes`, `partBytes` (1 KiB to **8 MiB**, else `400`/`413`; at most 4096 parts) and
  the 20 public `segmented-v1` header bytes as 40 hex digits. Keyless check: magic, version, and
  `20 + plaintext + segments x 16 == totalBytes`. Then, in this order and each a typed answer: `413` over the
  ceiling (the platform setting `media_max_mb`, 200 MB by default), `429` past **4 open sessions per member** or the staging
  budget (2 GiB declared), `429` past the daily `chat-reel` budget - **reserved ONCE here** with
  `reserveChatReelBudget`, the same machinery as the single POST. A sparse staging file of exactly
  `totalBytes` is created. The part size travels in `init`; the server assumes none.
- **A session UNTOUCHED lives 15 min, not 24 h** (`MEDIA_UPLOAD_SESSION_EMPTY_TTL_MS`): untouched means no part
  ever received (a durable `everReceived` flag in the sidecar, so a re-sent only-part leaving `received` does not
  reset it; a sidecar without it falls back to its `received` list) AND no PUT in flight (a first part still
  arriving is not "nothing"). One
  member may declare at most **256 MiB** across open sessions (`MEDIA_UPLOAD_SESSION_MAX_OWNER_BYTES`, `429`).
  Both exist because `init` is cheap (a sparse file plus a reservation) and the 2 GiB staging cap was
  otherwise fillable by anyone, for a day, with no part sent. Expired sessions are disposed at `init` too,
  so a full cap does not wait for the hourly sweep. Their reservation goes with them. That disposal is NOT awaited
  by `init` (one behind a long `complete` would hold every member's `init`) and the sessions it is disposing are
  not counted against the caps meanwhile; it re-judges expiry under the `:complete` lock, so an expiry queued
  behind a `complete` that just gave the session a fresh window disposes nothing.
- **`PUT parts/:index`**: raw `application/octet-stream`. `Content-Length` is REQUIRED (`411`), over **8 MiB is
  `413` before a byte is read**, more than the part's exact length `413`, fewer `400`. The request stream
  is piped through a byte counter into `createWriteStream(..., {flags: 'r+', start: index * partBytes})`
  with 64 KiB buffers - heap is the buffer, not the part. Only a part whose every byte landed is recorded;
  an interrupted one is `408` (temporary: a `400` from us is a refusal for good to the client, which then dropped the file; 2026-11-16) and absent from `status`. **A re-sent part rewrites the same bytes at the same
  offset**: this is the defect of `appendChunk`, which appends and so doubled a chunk whose answer was lost.
  Same-index PUTs are serialised, different indexes run in parallel. **A re-sent part is UNMARKED
  (durably) before its first byte is rewritten and re-marked when the whole body landed**, so a retry cut
  midway cannot leave a half-old, half-new part that `status` reports as received. A PUT after `complete`
  started or finished is `409` (the `completing` flag is set in the same synchronous run as the in-flight
  check), a PUT whose staging vanished under it (cancel, expiry) is `409`, and `ENOSPC` is `507`.
- **`GET :id`** is the resume fact: `{received: [...], totalParts, partBytes, expiresAt}`, plus `mediaId` once
  completed. The list is in a sidecar `<id>.json` (atomic write-and-rename) beside `<id>.data`, so a PROCESS
  restart forgets nothing; the restored reservation is put back with `restore` (not re-judged, so a day that
  filled up meanwhile cannot strand a session the member was told they had).
- **`complete`**: every part present and no PUT in flight (`409`), staged size exact, the first 20 bytes equal
  to the declared header (`422`), `fPutObject` from the file, then the index entry and the reservation hand
  over in one synchronous run (`registerUpload`'s `onRegistered`). **The `mediaId` is chosen and persisted BEFORE
  the store is written**, so a crash between the store, the register and the memo retries into the same key
  (the store overwrites; `registerUpload` is a set); if only the memo write fails the member still gets
  the id and the staging file is kept for that retry. A store failure leaves the session open,
  reservation held, `complete` retryable. **Idempotent**: `uploadId -> mediaId` is the `completed` field of the
  sidecar, kept a full window (24 h) after completion and surviving a restart.
- **`DELETE :id`** aborts in-flight parts, removes the staging and releases the budget now. Under the
  `complete` lock it re-reads whether the upload completed (`409`) or was disposed (`404`) meanwhile.
- **Loading after a restart** validates every sidecar field (types, ranges, uuid shapes, staging size). A
  record that is WRONG (bad JSON, bad field, staging missing or of another size) is deleted; a read that
  FAILED (EIO, EACCES) is not: it is kept, logged as an error and shielded from the orphan sweep.
- **Ownership**: another member is `403` on every route, an unknown or expired id `404`.
- **Expiry is absolute**: `MEDIA_UPLOAD_SESSION_TTL_MS` (24 h) from the opening, never extended by
  activity. It is enforced when a session is addressed AND by the hourly sweep, which also removes staging no
  session claims. The sweep takes the reservation with it; the client is told `404` and opens a new session.
  The directory is deliberately not `chunks_temp`, whose sweep is by file age and would take a sidecar that did
  not change for a day along with its data.
- **Release in `finally`**: complete, cancel, expiry and a failed `init` each give the reservation back, and
  the release is idempotent, so no ending can count it twice or leave it behind.

**Proven** (`upload-session.service.spec.ts`, 36 cases before the review fixes, which added the ones listed
under them below, real staging directory and real budget; only the
store is a stub): byte-for-byte assembly from parts sent concurrently and reversed; a part sent twice and
twice at once; an interrupted part resent; `413` before reading; the 411/400/413 matrix; the last part's
remainder; the open-session cap under 6 concurrent inits (exactly 4 pass); every ending releasing the
budget; a restart keeping parts, reservation and memo; **50 MiB in 4 MiB parts growing `arrayBuffers` by
under 16 MiB**; and a real HTTP server in front of the controller (a 9 MiB PUT is `413`, a raw part lands).

Added by the review: the per-owner byte cap; the 15-minute expiry of an empty session and the release of its
reservation; a retried part torn midway not counting as received; `complete` racing a PUT (either order);
a crash between the register and the memo; a malformed sidecar and an unreadable one at load; cancel
racing `complete`; `ENOSPC`.

**Residuals.** (1) The staging directory is now its own volume, `media_upload_sessions` at
`/app/upload_sessions` (prod and dev compose; the local bench compose keeps the container layer), so it
survives a recreate. It is DELIBERATELY not in the backup (transient by design; no bootstrap step, Docker
creates the volume on the next deploy). An existing sparse file's declared size still counts against
the disk of the volume's filesystem, not the object store. (2) `partSize` is a CLIENT option of minio-js (default 64 MiB: `size <= partSize` is read whole into a buffer;
minimum 5 MiB). It is set on a SECOND client, `streamClient`, used ONLY by `StorageService.putConcatenated`
(the `complete` of both route families, resumable and chunk); `put()` and every other call keep the default client, so
the single POST is unchanged. `putConcatenated` reads the staged objects as one stream and calls `putObject`; on failure it
destroys the stream and calls `removeIncompleteUpload` for the key (minio-js 8.0.7 never aborts a failed
multipart upload; its first part number is 2), logging both, and rethrows the original error. **Unproven
against Garage, and THE FIRST READING OWED: a real 6 MB and a real 50 MB upload through dev Garage** (the
multipart path, the abort, a `process.memoryUsage()` probe); the specs stub the S3 client. (2b) **The vault/opaque mode is NOT in S1**
(the header check is mandatory here, `init` refuses a non-`segmented-v1` blob): a vault document over 10 MiB
still has no session route; it is a later package, see the design's 9.1/9.4. (3) Streamed `GET` (design 3.5) is not in this
package. (4) The edge (nginx buffers a request body by default, then forwards it) and the 10 MiB wall are
exercised only by gate 3 of the design (S5), not by these specs. (5) Part size, 8 MiB cap, 4 sessions and
24 h are the user-delegated defaults of 2026-10-10, overridable.

## Segmented media: play while downloading (CanaReels R2) - the READER release, 2026-10-01

**Why.** A single-block blob ends with the one GCM tag that authenticates all of it, so no byte may
be used before the last one has arrived: a 28 MB reel shows a black box until it is all here
([reels](../frontend/modules/reels.md#the-chantier-the-comparison-the-ten-decisions-the-build-order-user-2026-09-29),
R2). Sealing it in independently authenticated segments is what lets segment 0 play while segment 1
is on the wire.

### The format (`frontend/src/lib/mediaSegmented.ts`, the only implementation)

```
header (20) = "CANARIM" (7) || 0x01 (1) || be32(segmentPlaintextBytes) || be64(plaintextLength)
blob        = header || seal(0) || seal(1) || ... || seal(n-1)
seal(i)     = AES-256-GCM(CEK, nonce_i, segment_i, aad = header)      -> |segment_i| + 16 bytes
nonce_i     = iv[0..7] || be32(i) || (i == n-1 ? 0x01 : 0x00)
```

- **The construction is STREAM** (Hoang, Reyhanitabar, Rogaway, Vizar, _Online
  Authenticated-Encryption and its Nonce-Reuse Misuse-Resistance_, CRYPTO 2015, section 7) - the one
  Tink's `AesGcmHkdfStreaming` and age instantiate. The INDEX in the nonce makes a reordered or
  duplicated segment fail its tag; the LAST flag makes a truncated file fail, even one cut exactly at
  a segment boundary with a header rewritten to match; the header as every segment's additional data
  makes an edited header fail every segment.
- **Segments are 1 MiB of plaintext**; the last holds the rest, an empty file is one empty final
  segment. A reader refuses a header naming a segment outside [4 KiB, 16 MiB] before allocating.
- **The CEK is fresh per file**, so a nonce only has to be unique within one file, which the index
  guarantees. The ref's 12-byte `iv` keeps its shape; its first 7 bytes are STREAM's prefix.
- **Overhead**: 20 bytes + 16 per segment, about 820 bytes at the 50 MB ceiling. `uploadLimits`
  subtracts the worst case once the writer is on, so a file within that margin is told no before it
  uploads rather than after.

### The REF decides the format, never the bytes

`MediaRef.encoding` (`'segmented-v1'`; proto `MediaMsg.encoding = 12`, `MEDIA_ENCODING_SEGMENTED_V1 = 1`;
a post's `images[].encoding`, declared on `PostMediaDto` so `whitelist: true` keeps it) is DECLARED by
the writer, and absent on every ref before it. A legacy blob is raw GCM ciphertext, so asking the
bytes would make the answer a coincidence; the ref travels inside the authenticated message and is a
fact before a byte is read. The header then only CONFIRMS: a ref that says segmented over bytes that
are not is refused (`magic`), never re-read as a single block. An encoding this client cannot name
(proto `n` becomes `proto-<n>`) is kept, relayed unchanged by a forward, and refused by name
(`encoding`) - never decrypted as a single block, which would turn "written by a newer client" into
"corrupt". Every refusal is a typed `SegmentedMediaError` with a `fault` code, classified where
WebCrypto throws.

### Who reads it, and how

| Reader                                                                | Path                                                              | A segmented blob                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web and both app shells (they embed the same frontend), every surface | `mediaBlobCache` `decryptByEncoding`                              | read WHOLE, segment by segment; plays at the end, as today                                                                                                                                                                                         |
| A post's inline video                                                 | `PostMedia` -> `chooseSegmentedPlayback` -> `openSegmentedStream` | STREAMED through MSE when the ref is segmented, its `mimeType` names its codecs and the engine's `MediaSource` (or Safari's `ManagedMediaSource`) supports it; the whole file is then adopted into the blob pool for the lightbox and the download |
| Native push thumbnail (Android FCM, iOS NSE, `canari_push.mm`)        | `proto_fields.rs` -> `decrypt_media_blob`                         | key WITHHELD when `encoding != 0`, so no download and a text-only banner - by the field, never by a failed decrypt. Kotlin, Swift and ObjC are unchanged: each already reads an empty `mediaKey` as "no thumbnail"                                 |
| Post link preview (social-service)                                    | `pickPreviewMedia`                                                | skipped by its `encoding` field                                                                                                                                                                                                                    |

**Why the stream is chosen only on a codecs-bearing type.** MSE appends only a fragmented container
(WebM, fragmented MP4) described with its codecs, and fails HALF-WAY on an ordinary MP4 from a
phone's camera. A picked file's `file.type` never names codecs - but no picked video reaches the
upload as picked any more: every composer hands it to `prepareVideoForUpload`, whose output is a
fragmented MP4 whose `type` names `avc1` + `mp4a` ([video-preparation](../frontend/video-preparation.md)),
so every video written segmented is streamable by construction. A ref without codecs (an image, a
file, a video from a client older than the composer wiring) takes the whole-blob path, and that is
the fact-based choice, not a fallback.
**Seeking ahead of the download waits for it**: segments are appended in order; the reader can fetch
any one segment (`segmentForOffset`), but mapping a TIME to a byte needs the container's index,
which belongs with the capture (R3). A streamed video is not written to the ciphertext cache.

### The server serves byte ranges

`GET /api/media/:id` with ONE range (`bytes=a-b`, `a-`, `-n`) answers `206` with
`Content-Range: bytes a-b/size`, read from Garage as a part (`getPartialObject`), never fetched whole
and sliced. An end past the object is clamped, which is how the reader opens a blob with ONE request
for "the header and a whole segment 0" without knowing its length; a start past the end is `416`
(`bytes */size`), which is how a truncated blob is seen. Several ranges, another unit or a reversed
range are ignored and the whole object is served, as RFC 9110 permits. Every answer says
`Accept-Ranges: bytes`. Auth and the purge tombstone are the whole download's. **The access clock
moves only on a part starting at byte 0** - every reader opens there - so one opening is one access,
not one metadata write per megabyte. The streaming client REFUSES a `200` to a range
(`MediaRangeUnsupportedError`): accepting it would download the whole file once per segment. The
nginx `location /api/media` passes `Range` and a `206` through untouched. Parser: `byte-range.ts`;
tests: `byte-range.spec.ts`, `media.service.range.spec.ts`.

### The download STREAMS: the head leaves before the object is read (2026-12-06)

`GET /api/media/:id` used to read the whole object into memory (`readStreamToBuffer`) before a byte of
the answer left: the client saw no response head until the server had read the ENTIRE file, and a 40 MB
video was resident per concurrent reader. It is the server half of the owner's slow scroll-back
([loading order](#loading-order-what-the-gate-decides-when-a-conversation-scrolls-2026-12-06)): the
client's gate slot used to be held for that whole server read.

- `MediaService.openDownload` (it replaced `downloadRange`) judges the entry exactly as before (form
  file refused, purge tombstone, `Range` parse) and returns an OPENED store stream plus `size`,
  `length` and the part - nothing is buffered. The whole object's length comes from the store's own stat
  (`StorageService.size`), which is what `Content-Length` and `Content-Range` now carry.
- The controller sets the headers, calls `flushHeaders()` and `pipeline`s the store stream into the
  response. `pipeline`, not `pipe`: a client that hangs up destroys BOTH ends, so the store's socket is
  released instead of being drained for nobody (the reason is the live segments' above). A hang-up is a
  `debug` line, any other stream failure after the head a `warn`; the client sees a truncated body, which
  its progress deadline types ([loading order](#loading-order-what-the-gate-decides-when-a-conversation-scrolls-2026-12-06)).
  A `HEAD` destroys the store stream unread.
- **Integrity: nothing had to move.** The download computed no hash or checksum over the buffer: a blob
  is ciphertext whose integrity is AES-GCM's (single tag, or one per segment), checked by the READER,
  and its byte length was the buffer's length, now the store's. Nothing here needs the whole body, so
  nothing is buffered for any case on this route.
- **A stream with no reader is never left waiting.** The access is recorded BEFORE the store is opened,
  so no `await` sits between the open and the controller's `pipeline`; and `guardOpenedStream` gives the
  stream an `error` listener at once, so a store reset in that gap is a logged `warn`, not an uncaught
  event that ends the process (review of #4529). A stream already failed when the controller gets it
  answers `502` (nothing was sent), and one that fails MID-BODY destroys the response (the client's body
  fails, never a clean end) with exactly one `warn`.
- **The access clock moves at OPENING** (it moved after the full read): an opening is an access, a
  client that hangs up mid-body still opened the object, and a part still counts only from byte 0.
- Still buffered, deliberately: `download` (the internal form-file route, plaintext capped at
  `FORM_FILE_MAX_BYTES`) and `downloadPublic` (a 512 px avatar the controller sets headers on and
  sniffs); both are small and are not the owner's report.
### A download whose reader already left (2026-12-12)

`pipeline` onto a destroyed response throws synchronously, before its callback, so Nest's catch-all printed an ERROR with a stack and no media id (2 in 60 h of production). `download()` now tests `res.destroyed` / `res.writableEnded` after the head and before `pipeline`: one DEBUG line with the first 8 characters of the id (the same level as a reader closing mid-body, the same expected event: a WARN would make a normal client close look like a server fault), the store read destroyed, no throw. Spec: `media.controller.download-stream.spec.ts`, mutation = remove the guard. Re-read after release: 0 `ExceptionsHandler` lines over a week.

- Tests: `media.controller.download-stream.spec.ts` (a real HTTP server and the real handler with a
  controllable store stream: head before the end, `206` + `Content-Range`, `HEAD`, hang-up releases the
  store stream - each with a mutation), `media.service.range.spec.ts` (the same cases through
  `openDownload`).

### The writer flip - ON since 2026-10-05

`SEGMENTED_MEDIA_WRITER_ENABLED` is `true` (user's go, 2026-10-05: `minClientVersion` `1.0.0`, both
stores on 1.0.x). The paragraph below is the gate it passed, kept as the reason the flip is one line. A client older than the reader, handed a segmented blob, would feed the
header and every tag to ONE GCM decrypt and show a broken video. The flip is ONE line - the
constant in `frontend/src/lib/mediaSegmentedWriterFlag.ts`, a module of its own so nothing else
moves - video only (`writesSegmented`), and may land only when ALL of these hold - the order
Graine v2 ships in
([channel-encryption §21](../protocols/channel-encryption.md#21-graine-v2-an-author-that-is-proven-a-ciphertext-bound-to-its-place---decided-by-the-user-2026-09-28)):

1. `minClientVersion` is at or above the release carrying this reader (`1.0.0`). **Raising it is
   the USER's decision, never an agent's** - it interrupts every older client
   ([legacy-compatibility](../legacy-compatibility.md));
2. BOTH stores serve that version - measured (`bun tools/play-vitals/vitals.mjs`, the App Store),
   never inferred from a date;
3. the estate's media-service answers `206` to a `Range` - it ships with this reader, so its deploy
   is the condition, not a code change.

**The path behind the flip is already exercised.** `media.segmentedWriter.e2e.test.ts` replaces
exactly that module with `true` and drives the production code end to end: a prepared video
([video-preparation](../frontend/video-preparation.md), `type` naming its codecs) through
`encryptAndUpload` (segmented, the ref declaring it, the ceiling leaving room for the header and
every tag), the chat transport's proto field, `chooseSegmentedPlayback` choosing the stream, the
ranged reader returning every byte and a seek reading only its segment, the whole-blob reader
returning the same file - and the pre-reader single-GCM decrypt FAILING on it, which is the
reason for gate 1. The constant's own test (`mediaSegmented.test.ts`) pins it `false`, so the flip
is also a visible test change.

|                                | single-block blob          | segmented blob                                                                   |
| ------------------------------ | -------------------------- | -------------------------------------------------------------------------------- |
| **reader before this release** | reads                      | FAILS (one GCM over header and tags) - why the flip waits for `minClientVersion` |
| **reader from this release**   | reads, unchanged, for ever | reads whole everywhere; streams where the facts allow                            |

### Read on both phones (2026-10-01) - and the defect only a phone could show

**The first phone run found that NO segmented post had ever streamed**: `InlineVideo` appended
`#t=0.1` to every `src`, and an MSE object URL with a fragment names no `MediaSource`, so the Android
WebView refused it with `MEDIA_ERR_SRC_NOT_SUPPORTED` ("Format error") before `sourceopen`, and the
post sat on a dead player with no request sent. `segmentedMediaStream.test.ts`'s fake `MediaSource`
cannot see a URL, so every gate was green. Fixed in the same pull request: a streamed `src` reaches
the element exactly as minted (`streamed`, pinned in `VideoPlayer.inline.svelte.test.ts` since `InlineVideo` was folded into `VideoPlayer`).

**How it was driven, with the writer off.** The PR's own `encryptSegmentedMedia` sealed a 20.9 MB
fragmented MP4 (H.264 Main + AAC, `video/mp4; codecs="avc1.4D4028, mp4a.40.2"`, 20 segments) under
bun; the blob went up through `/api/media/upload` with the owner's refreshed token, and a post on the
LOCAL estate carried the ref with `encoding: 'segmented-v1'` (the social service stored it). Each case
was opened in the app by a SvelteKit link click (no reload), with the page's own `fetch` and `<video>`
events timed in its clock, the app's console read (logcat on Android, the WebKit inspector on iOS) and
`docker logs` of the media service and nginx kept. Builds: a debug APK and an `ios.yml` bench build of
this branch.

| Case                                            | Mi 9T (Android 16 WebView 152, `MediaSource`)                                                                                                 | iPhone 12 (WKWebView, `ManagedMediaSource`)                          |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Segmented, codecs named -> stream               | PASS: 20 ranges, all `206`, contiguous and in order; first frame (`loadeddata`) at 676 ms with 2 of 20 segments in hand, last byte at 4837 ms | PASS: same 20 `206`s in order; first frame 539 ms, last byte 5686 ms |
| Same blob, `video/mp4` (no codecs) -> whole     | PASS: one `200` of 20.9 MB, plays at 2204 ms (`read whole (no-codecs)` logged)                                                                | PASS: one `200`, plays at 4845 ms                                    |
| Legacy single block (fresh post)                | PASS: one `200`, no `Range`, plays                                                                                                            | PASS: one `200`, no `Range`, plays                                   |
| One bit flipped in segment 3                    | REFUSED: `segment-auth`, index 3, after segments 0-2 played; cause `corrupt` (#1309): "Ce media est endommage", with Reessayer                | REFUSED: same                                                        |
| Last segment dropped, header intact             | REFUSED: the 20th range answers `416`, `length` fault on segment 19                                                                           | REFUSED: same                                                        |
| Last segment dropped, header rewritten to match | REFUSED: `segment-auth` on segment 0 - the header is every segment's AAD                                                                      | REFUSED: same                                                        |

**Since #1309, a refusal speaks the renderers' causes** (re-read on the Mi 9T after the rebase,
same day): a segment whose tag fails or a blob cut short is `corrupt` - wrapped as
`MediaDecryptError` by the whole-blob reader, read raw from the stream by `mediaFailureCause` - so
the card says the media is damaged and offers "Reessayer", which re-opens the stream and is refused
again at the same segment. An encoding or header version a NEWER client wrote
(`isWrittenByNewerClient`) is `other`, never damage, and its cached bytes are kept. A failed range
read throws the whole download's types (unreachable, 404, 410, status).

What the table means for the flip: **a refused stream has already PLAYED its authentic prefix** - by
construction, since each segment is verified on its own; what it never plays is a byte that failed
its tag. The reader fetches one segment at a time, so its throughput is one round trip per MiB
(~4.5 MB/s over the local link here); on a phone network the round trip dominates less than the
bandwidth, and pipelining is a later choice, not a defect. The native push-thumbnail change is still
compile- and `cargo test`-verified only. Evidence (JSON timelines, logs, screenshots) is kept
machine-locally under the rig's state directory, `ios-bench/r2-evidence/`.

## An erased owner registers nothing (2026-11-24)

**The gap** (found in the review of #4055). The erasure route deleted what the account owned and
answered `failed: 0`. An upload REGISTERED afterwards - a resumable `complete`, a single upload, a
chunked `complete`, a form file - made with an access token still valid wrote a live entry carrying
the erased id. core-service's queue does make a final pass once every token has expired
([account-erasure](../account-erasure.md#the-mechanism)), which narrows the window without closing
it: a request authenticated before the expiry can register after that pass started, and nothing
calls the route again.

**The record.** `removeAllOwnedBy` writes, in its FIRST synchronous run and before it reads the index,
`erasedOwners[key] = now` in the media index (the `media_erased_owners` table since 2026-12-05,
committed in the same section as the read of the entries). `key` is `HMAC-SHA256(K, ownerId)` with `K = HMAC-SHA256(JWT_SECRET,
"canari/media/erased-owner/v1")`: a PSEUDONYM, not the id, and not a plain digest either - an id
guessable from the school's directory would be re-identified by hashing the list. The record key is
derived under its own label, never the raw secret, which already signs the access tokens: one key
signs one kind of thing (the rule of core's `adminer-access.service.ts` and
`deriveRestoreChallengeKey`; `erased-owners.spec.ts` pins both constructions). It is derived from
THAT secret on purpose: rotating it voids every credential the record exists to refuse, so a record
that no longer matches has nothing left to guard. Every later call rewrites the time, so `erasedAt`
is the LATEST call. The route answers 2xx only once that write is on disk, and refuses with `400
USER_ID_INVALID` an id no account could carry (`user-id.ts`: core's file, kept byte-identical by
the declared-duplicates gate), before anything is recorded.

**What it refuses: what dates from before the call, never the person.** `users.id` IS the OIDC
subject, and core lets the person sign in again under the same id once every erasure job, final pass
included, has completed (`auth.controller.ts`, `refuseDuringErasure`). So the record is a
discriminator, not a ban (`datesFromBeforeTheErasure`, `openedBeforeTheErasure`):

- the access token's `iat` against `erasedAt`, compared at the SECOND (the grain of `iat`; a token of
  the call's second counts as after it). A token with no `iat` cannot be dated and is judged old.
  No skew margin either way: a margin after the call would refuse someone who came back (the client
  reads this refusal as final), and an old token passing for new cannot happen at the latest call -
  core's final pass starts once every token minted before the deactivation has expired - while after
  an earlier call that pass still comes and erases what registered meanwhile. core and media read one
  host's clock.
- an upload session's `createdAt` against `erasedAt`, compared to the MILLISECOND (both are this
  service's clock): a session opened before the call stays the erased account's, whatever fresh token
  completes it.

**Every registering path reads it** (`erased-owners.ts`, `MediaService.admitUploader` and
`registerUnlessErased`), enumerated from every write of an entry naming an owner:

| Path | Refused at | And at the registration |
| --- | --- | --- |
| `POST upload` (single) | admission, before the store | the stored object is deleted |
| `POST upload/public` | admission (the token's subject; no owner is recorded, but nothing would cite it) | same |
| `POST upload/chunk/init` | before staging | - |
| `POST upload/chunk/:id/complete` | before the lock; the caller's staging is removed | object deleted, staging removed |
| `POST upload/session` (init) | before staging or reserving | - |
| `POST upload/session/:id/complete` | admission; the session is disposed (staging, sidecar, reservation) | object deleted, session disposed |
| `POST internal/form-file` | admission, before the store (dated by the member's forwarded token, below) | object deleted |

Not a registration, so not gated: a part `PUT` (staging only; its `complete` is refused), a
claim, a hold or a class change (they act on an entry the owner already has, which the erasure
tombstoned), `download()` re-creating a lost entry (it records no owner). **Live segments carry no
owner here**: they live outside the index under `live/<liveId>/`, and the gate is social-service's -
the erasure ends the broadcaster's live (`endReason: erased`), a segment ingest takes the live's
row lock and refuses an ended live (`410 LIVE_ENDED`), the end purges the prefix, and a segment that
still lands after it is a row-less folder for the orphan reaper ([lives](lives.md)).

**The refusal** is `OwnerErasedException`: `410`, `code: OWNER_ERASED`, typed at the throw, with one
`[ERASED_OWNER]` WARN naming the path and an 8-character prefix of the id. The app reads that code
(never the message) as a final refusal (`uploadRefusalCause` -> `refused`, `frontend/src/lib/utils/mediaErrors.ts`),
so its outbox does not retry an upload no retry can mend.

**What would be left untracked, and how each ends.**

- *A refused object whose delete fails* is OWED, not forgotten: an ownerless tombstone with
  `deletePending: true` is written in its place (so `download()` cannot re-create a live entry for
  it), the hourly sweep retries the delete until the store confirms, and the tombstone trim skips it
  while it is owed. The end is the store's confirmation, not a clock.
- *An object a session stored under its `intendedMediaId` and never registered* (a crash, a store
  error after the write) is named only by the session's sidecar. When a session is ended by the
  erasure or by a refusal, and the index has no entry for that id, the object is deleted
  (`discardRefusedObject`, owed as above if the delete fails) before the sidecar goes.
- *The legacy chunk route*: a chunk upload is a session row like a resumable one, so the erasure ends
  the owner's open chunk uploads through the same `cancelAllOwnedBy` (the chunks deleted by prefix,
  the reservation released with the row), a completed one's memo included; a `complete` in flight
  is refused by the registration and its session ended. Who opened a chunk upload is its row's owner,
  durable across a restart and visible to every replica.
- *A refusal whose owed delete cannot be written to the index* stays a `410`, and the ERROR line says
  the object is now untracked (the section rolled back, so no half-written tombstone stands): the
  storage panel's `untracked` count is where it shows. Since 2026-12-05 a database outage is the only
  way to get here; the JSON era's "the next write carries it" went with the in-memory map.
- *A session's staging whose removal fails* is a WARN naming the errno, and staging no session claims
  is what the hourly orphan sweep removes - the end is a fact (the session is gone), so no in-line
  retry loop: on the Linux hosts an open handle does not refuse an unlink, and a real fault (EACCES,
  EIO) is not mended by retrying at once.

**The order with the erasure, and why it is never "kept".** The record is written in the same
section that starts the erasure, before it reads the index; the registration reads the record in the
same section that writes the entry (one Postgres transaction under the index lock since 2026-12-05,
so this holds across two replicas too). So a racing upload either registered
first - its entry is in the index the erasure reads, and is deleted - or reads the record and is
refused. The route erases the objects BEFORE it ends the sessions (the reverse order left a window
for a session opened after the cancel), and it ends the COMPLETED sessions too: their memo serves
nobody and their sidecar names the owner for a day.

**How long it is kept - derived** (`erasedOwnerKeptMs`), and why the number is no longer anyone's
experience. Since the record refuses only an old credential or an old session, a person who came
back is never refused by it, so its lifetime only has to outlast what it refuses: the larger of
core's access-token lifetime plus skew (3600 + 120 s, mirrored from `token-lifetimes.ts`;
`erased-owners.spec.ts` reads that file and fails on drift) - no token minted before the call is
valid past it - and the upload session window (`MEDIA_UPLOAD_SESSION_TTL_MS`, 24 h), which is
load-bearing because a session is judged by its opening and lives that long. Today: **24 h after the
latest call**. What a clock cannot bound - an upload admitted before the call and still running - is
counted as a row of the upload ledger since slice 2 (`upload-in-flight`, keyed by the same pseudonym,
every replica's; released by a fact when the process that wrote it dies,
[slice 2](#slice-2-the-upload-ledger-built-2026-12-06)), with the date it was admitted under: the hourly sweep drops a record only past
its window AND with no upload running that the record would still refuse (dated before the call, or
undated), and says when it keeps one. An upload of a person who came back holds nothing.

**The form file is dated by the member's own token.** social-service's `storeBlob` forwards the
member's bearer header - the one nginx passed through on `/api/forms` and `/api/bookings`, whose
header lists never clear `Authorization` - on `internal/form-file`, beside `X-Internal-Secret`.
media-service verifies it itself (signature, type `access`, and that its subject is the `ownerId`
named) and reads its `iat`; no date another service states is believed. Not its expiry
(`datingAccessToken`): nginx and core authenticated the request when it arrived, and a large file on
a slow link can outlast the token on the way - an expiry met there would leave a returning person's
upload undated, and refused. No token, or one that does not verify
or names another account: the upload is undated, judged old, and refused only for an erased owner.
The `410 OWNER_ERASED` travels typed end to end: social answers it as its own `410` with the same code
(`OwnerErasedRefusal`, a WARN, never a 502), and the app's form question shows that the account was
deleted instead of "try again" (`FormQuestion.svelte`).

**Not a migration, but a storage change.** The index gains an optional top-level `erasedOwners` and
an optional per-entry `deletePending`; a build that predates them reads the entries and drops both at
its next write. **A rollback reopens the gap for the owners erased within the last window** (their
records are forgotten, and an owed delete becomes an ordinary tombstone whose object stays untracked);
it stays bounded by core's final pass, which still erases what registered before it. Pinned by
`erased-owners.spec.ts` (the drift, the window, the derived key, both date rules),
`user-id.spec.ts`, `media.controller.account-erasure.spec.ts` (a malformed id is a 400),
`media.controller.form-file-dating.spec.ts` (only a verified token of the uploader dates a form file),
`media.service.erased-owner.spec.ts` (the single-upload closing test, a person who came back, the
race both ways, form file dated and undated, public image, chunked init and complete, the owed
delete and its unwritable index, the chunk memo, the window and the in-flight hold - none for a
returning person's upload - the restart) and `upload-session.service.spec.ts` (the session
closing test, a `complete` between the two halves of the erasure, the race both ways, a person who
came back, a session opened before, an object stored and never registered - ended by the erasure and
by a refusal - with no staging-removal WARN allowed).

## Moving the state to Postgres (owner, 2026-12-05)

**The decision.** The release gap of this service ([backlog](../device-readings-1-10-1-web-final.md))
is closed ARCHITECTURALLY: what the service holds in its process or on its own volumes moves into
Postgres, so that the old and the new container can serve at the same time during a deploy, and the
service becomes `canari.deploy.replace: overlap` like every other one ([cicd](../cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to)).
No single-writer handover, no downtime window, and no timer or retry papering over two writers. The
work is several pull requests; each is deployable alone, and the service stays `exclusive` until the
last one lands.

### The state today, and where it lives

| State | Where | Read by | Shared by two replicas today? |
| --- | --- | --- | --- |
| The media index: every object's class, owner, clocks, holds, tombstones | Postgres since slice 1 (was `media_meta/media_metadata.json`, held whole in memory) | almost every route, the sweep, the erasure | **yes, since slice 1** |
| The erased-owner record (`erasedOwners`) | Postgres since slice 1 (was in the same JSON) | every registering path | **yes, since slice 1** |
| The daily budgets' reservations (bytes reserved, not yet registered) | Postgres since slice 2 (`media_upload_ledger`; was process memory) | every upload's admission | **yes, since slice 2** |
| The uploads in flight (keep an erased-owner record past its window) | Postgres since slice 2 (`media_upload_ledger`; was process memory) | the sweep's trim of the records | **yes, since slice 2** |
| Upload sessions (WP-S1): the session, its received parts, the open-session caps | Postgres since slice 3 (`media_upload_sessions`, `media_upload_session_parts`; was a sidecar per session on the `media_upload_sessions` volume + process memory) | the session routes, their sweep | **yes, since slice 3** |
| The staged bytes of those sessions | the object store since slice 3, one object per part attempt under `upload-staging/` (was a sparse file on the same volume) | `complete`, the disposal, the staging sweep | **yes, since slice 3** |
| Legacy chunk uploads (`upload/chunk/*`): the session, its chunks | Postgres since slice 3b (`media_upload_sessions` with `part_bytes = 0`, `media_chunk_upload_parts`; was `chunks_temp/`, `chunkOwners` and the `.done` memos) | the chunk routes, the erasure | **yes, since slice 3b** |
| Live segments | the `garage-live` node, bucket `canari-live` (slice 4); the `live_segments` volume is no longer mounted (slice 5) | the live routes, social-service's live sweep | no (D2) |
| The JSON file `media_meta/media_metadata.json` | the `media_meta` volume, mounted read-only since slice 5 | the import at boot of a pre-Postgres file, once; never written since slice 5 | **yes** (read-only) |

### Slice 1: the index (built 2026-12-05)

**Three tables, migration `apps/media-service/src/migrations/001_media_index.sql`.**
`media_index_entries (media_id uuid PRIMARY KEY, entry jsonb, seq bigint NOT NULL, written_at)` and
`media_erased_owners (owner_key text PRIMARY KEY, erased_at bigint, seq bigint NOT NULL, written_at)`,
each with an index on `seq`, and `media_index_marks (name 'import' | 'snapshot', seq, digest)`, the two
durable facts the boot judges an old JSON file by (below). The entry stays one jsonb document: the service already reads and writes whole
entries, and splitting the twenty fields into columns would turn every class added since 2026-09
into a migration for no reader. A NULL `entry` (or `erased_at`) is a REMOVAL, never a deleted row
(below).

**THE SECTION IS THE WHOLE DESIGN** (`media-index.ts`, `media-index-postgres.ts`). Every piece of
`media.service.ts` that touched the in-memory map in one synchronous run still does, but that run is
now `meta.section(body)`: ONE transaction that takes `pg_advisory_xact_lock(MEDIA_INDEX_LOCK)`, reads
every row whose `seq` is above this replica's watermark and applies it to the replica's map, runs the
synchronous `body`, and writes the rows the body changed with `seq = max + 1`, all before COMMIT. So
`seq` order is commit order, "every row after my watermark" is exactly what this replica has not
seen, and two replicas are indistinguishable from ONE process running both request streams: no two
sections - in one process or in two - ever interleave. Every argument this page makes about "the
same synchronous run" (the erasure's record against a registration, a sweep's tombstone against a
claim, a budget check against its reservation) therefore holds across processes UNCHANGED, which is
why the refactor could keep each of them and only had to draw the section around it.

**Nothing is read outside a section, by construction.** The map is a Proxy that THROWS
(`IndexOutsideSectionError`) when touched outside one, so a stale read is not a risk the code takes,
it is a line that cannot be written. Entries are deep-frozen: a change must be an assignment the
section sees (copy-on-write: `meta.putItem(id, { ...entry, x })`), and an in-place edit is a TypeError.
The service writes only through `putItem` / `removeItem` / `putErasedOwner` / `removeErasedOwner`,
which check the key's shape (a UUID, a 64-hex digest) BESIDE the write: a check made before the
section, outside its closure, is not one the write can be shown to follow (CodeQL's
`js/remote-property-injection` said so on the first push), and the Proxy refuses a misshapen key too. A
body that throws, returns a promise, or whose transaction fails restores every key it changed (an
undo log, exact because the values are frozen) and commits nothing; the watermark moves only on a
commit. An `await` between two sections is a point where another replica may write, and the code is
written for it: every second section RE-JUDGES what it read in the first (the reel purges restore a
tombstone only if it is still the one they placed, compared by VALUE - its `purgedAt` and reason, since a
section whose COMMIT answer was lost reads its own row back as a new object; `promoteToPublicAssets`
re-judges the entry after the decode; `retryPendingDeletes` re-reads before settling).

**A wait for the lock is bounded, and the bound is a refusal.** `SET LOCAL lock_timeout = '5s'`: a
section stuck behind a frozen holder fails the request that waited with `lock_not_available`, logged,
never retried. A replica that dies mid-section releases the lock with its connection, and one that
stalls with its socket open is ended by the SERVER: the pool sets
`idle_in_transaction_session_timeout = 30s`, far above any section (its body is synchronous, so a
transaction idle that long has a holder that is not coming back). The session the server ends emits
an `error` on its checked-out client: it is listened to, logged at ERROR, and the connection destroyed
on release, so it fails that one section and never the process. Locally and in CI the migration files
are applied under the same lock, so two replicas booting at once apply them one after the other.

**A read is ONE section, and its access clock cannot fail it.** `download` and `openDownload` judge
their own entry's expiry and read it in a single section (`judgeOwnEntry`), and move the access clock
after the bytes are served in a second (`recordAccess`). That second section failing is an ERROR line,
never a 500 over bytes the member already has; and an entry removed or tombstoned while the bytes were
read is not re-created or revived by it.

**A registration that fails deletes its object.** The bytes are stored before the section that
registers them; when that section fails (the database unreachable, the lock refused), the object is
deleted from the store at once and the upload fails, logged at ERROR - and a delete that fails too is
a second ERROR naming the object untracked. Never a blob no entry names, which no sweep could reach.

**Throughput.** Sections are serialised globally (one lock); each is a handful of round trips to a
Postgres on the same host. Uploads are rare (853 in the 60 days read on 2026-11-13); the frequent
writers are the access clock (one section per download or `touch` batch: a whole download is two
sections, the judgement and the clock, a later part of a ranged one only the first) and the hourly
sweep, which runs its candidates' judgement as one section and each expiry as its own. Not yet
measured under load: the p95 of `GET /api/media/:id` on dev against the release before it is the
reading OWED before the stable (the backlog entry's readings).

**What stays the JSON file, and why: the rollback.** At boot and after every commit the replica writes
a PAIR (captured BETWEEN sections, so it only holds committed state, coalesced, each temp-then-rename):
`media_meta/media_metadata.json`, the file a build before slice 1 reads, and its BASE
`media_metadata.postgres.json`, the same bytes in a file such a build never touches. Both carry
`postgresSeq`, the watermark they were taken at; the main file is renamed FIRST, so a crash between
the renames leaves a base older than the main file, never newer. Its extra differences carry the
newer snapshot's values: a no-op to merge ONLY if nothing was committed after that newer capture. A
REMOVAL committed since still wins (below); what remains is a LIVE value Postgres changed after the
newer capture and the rollback never touched (a clock, a hold), which the merge sets back to the
newer snapshot's value - never a revived entry, and it needs a crash between two renames AND a commit
after it AND a rollback. Then the seq is recorded as the `snapshot` mark; a failure of that mark alone
is its own ERROR line, distinct from a failed file.

**Power loss.** Nothing here calls `fsync`: a temp-then-rename survives a process crash, not a power
cut, which can leave either file empty or torn. An empty or torn main file, or base, is UNREADABLE,
and an unreadable file refuses the boot loudly (above), so the loss is a refused start naming the
file, never a silent import of nothing; Postgres, which does fsync, still holds the index.

**At boot, a file WITHOUT `postgresSeq` was written by a build without Postgres, and ONE judgement
decides it** (`importVerdict`, shared by both stores so the specs judge the real thing):

- the same bytes (sha256) as the `import` mark: **already imported**, never again. This is what makes
  the import survive a crash, a SIGKILL or a refused disk between the import and the next snapshot,
  and what lets two replicas boot on the same pre-Postgres file (slice 5) with ONE import between them;
- no row was ever committed, or none after the `snapshot` mark (`maxSeq <= snapshotSeq`): the
  cutover, or a rollback that started from the whole index: **imported as the truth** (every
  differing row upserted, every row it does not name marked removed, one WARN with the counts and one
  naming any row it could not read). The `import` mark and a `snapshot` mark at the import's own seq
  (the file equals Postgres there) are written in the SAME transaction as the rows: an import whose
  boot snapshot never landed, followed by a rollback, still rolls forward as an import;
- otherwise rows were committed that the file never saw, and the base says what the rollback
  started from: **MERGED** - only what that build changed (`mergeRows`: every key whose value differs
  between the base and the file, with the file's value, NULL where it removed one) is written over
  Postgres, in one transaction with the `import` mark; every row it never saw is kept. A key both
  touched takes the rollback's value (the service is `exclusive`, so the Postgres build was stopped
  while the rollback ran, and the rollback's write is the later one) - WITH TWO EXCEPTIONS, judged
  on the row's seq against the base's `postgresSeq`: a key Postgres REMOVED after the base (a NULL
  row, or a tombstone - the service's `isGone`) stays removed, so an erasure or a delete committed
  before an unclean stop is never undone by a rollback that only touched the entry's clock; and an
  erased-owner record Postgres wrote after the base is never cleared nor lowered (the larger time is
  kept). Then, at every boot, `MediaService.reapplyErasures` erases again any entry of an owner whose
  erased-owner record is at or after the entry's creation (without writing the record again, so the
  window does not move): what that catches is an attribution the merge brought back (a rollback that
  never saw the erasure rewrote an entry the erasure had re-attributed) and an erasure whose deletes
  failed. No human step, no refusal;
- with no base (a volume that lost `media_metadata.postgres.json`, the only way to get here) it is
  **REFUSED**: what that build changed cannot be told apart from what it never saw, so Postgres stays
  the index and one ERROR gives the counts.

A file WITH `postgresSeq` is never imported. One whose `postgresSeq` is ABOVE every row Postgres holds
came with a database older than itself (a restore pairing two nights): one ERROR, the file kept aside,
the evidence of what the database lacks. `backup.sh` archives `media_meta` BEFORE it dumps `auth_db`,
so the file of one archive is never ahead of its dump ([MIGRATION](../../../infrastructure/MIGRATION.md)).
An unreadable file, or an unreadable base, REFUSES the boot rather than import or merge a guess. The
first deploy, a rollback and the roll-forward after it are the same code path.

**The window the merge leaves open, named.** An upload the rollback ACCEPTED for an erased member is
not caught: its `createdAt` is after the erasure, and the build that registered it - one without
Postgres - kept no token time to compare. It takes ALL of: an erasure committed in the unsnapshotted
tail (between a commit and the snapshot write that follows it, milliseconds, unless snapshot writes
were failing - each failure an ERROR line); an unclean stop inside that tail; a rollback to a build
before slice 1 that starts from the snapshot without the erasure; and, while it runs, an upload by
the erased member on an access token minted before the erasure and still valid (the record's 24 h
bound). Carrying the token's `iat` onto the entry would not close it, since the rollback build writes
that entry and knows nothing of the field. What closes it is slice 5: once the JSON snapshot is
dropped there is no rollback to a build without Postgres, so no roll-forward and no merge.

**A kept-aside file never overwrites one, and does not stay.** It is named
`media_metadata.json.<ahead-of-postgres|refused>-<seq>-<epoch ms>` through a hard link (which FAILS
on an existing name) then an unlink; a failure refuses the boot, since the next snapshot would
otherwise overwrite the evidence. THAT IS THE TRADE-OFF, CHOSEN: evidence that cannot be kept takes
the service down rather than be lost - a refused start names the file and waits for a disk that
accepts a link, where a boot that went on would erase the only record of what the database lacks. The sweep deletes a kept-aside file 7 days after the time in its
name, the removal rows' horizon ([register](../compliance/register-of-processing.md), C6).

**Removal rows are reaped after 7 days** (`REMOVAL_ROW_KEPT_MS`, the hourly sweep, `written_at`), and
the 7 days are the PRIVACY horizon only: correctness rests on a mark, not on the clock. A NULL row
exists so a replica that has not looked learns of the removal; the reap raises the `reaped` mark to
the highest seq it deleted, and a section whose watermark is below that mark - a replica that may have
missed a reaped removal, however long it was away - reloads EVERY live row and replaces its tables
(one WARN) instead of applying a delta. The row holding the highest `seq` is never reaped, so the next
`seq` stays above every one ever handed out. That keeps the register true: an erased owner's
pseudonym, once its record lapses, stops being a row in the database within the week
([register](../compliance/register-of-processing.md)).

**The boot.** `bootMediaIndex` (the `MEDIA_INDEX` provider) builds a pool from the estate's `DB_*`
(core-service's variables, `auth_db`; no new secret), checks that both tables exist and REFUSES TO
START if they do not (naming the migration file), imports the file if due, loads every live row.
On a deployed estate the tables come from the deploy's migration step, which runs before any
service is replaced; locally and in CI's boot (`TYPEORM_SYNCHRONIZE=1`) the service applies its own
`src/migrations` files, the same idempotent files.

**Tests.** `media-index.spec.ts` (the section's guard, rollback, refusal of an async body and of an
uppercase or misshapen key, two replicas over one in-memory store seeing each other's writes and
removals, the snapshot, the import, the import found again after a crash reverting nothing, the refused
import, the merge against the base, the import after a lost boot snapshot, the file ahead of Postgres
kept aside, a taken aside name refusing the boot, the verdict's cases, the reap and the whole reload of
a replica behind it, the reap of kept-aside files, `close` awaiting a section in flight); `media-index.integration.spec.ts` against a real PostgreSQL in a throwaway schema
(the migration twice and under the lock, two replicas over two pools, a section PARKED on the lock a raw
client holds and then seeing the other replica's claim, the `lock_timeout` refusal, the pool's
`idle_in_transaction_session_timeout`, a section whose session the server ended, the NULL row, the
import, its mark, its refusal, the merge, the import after a lost boot snapshot, the reap and the whole
reload), run by
`boot-nest-apps` with a skip refused; `media.service.range.spec.ts` (one section per read, a failed
access clock serving anyway, no revival) and `media.service.erased-owner.spec.ts` (a failed
registration deleting its object, the tombstone restored by value, the sweep's reap); the boot spec round-trips a section; every `media.service.*.spec.ts` runs over the
in-memory store (`memoryIndex`), which has the Postgres store's semantics.

### Slice 2: the upload ledger (built 2026-12-06)

**What moved.** The two daily budgets' reservations (`member-upload`, `chat-reel`: bytes that passed
the check and are not registered yet) and the uploads running now (`upload-in-flight`, with the mint
time of the credential each was admitted on, what keeps an erased owner's record past its window) were
three maps in the process: two replicas would each admit a member up to the bound, and one replica's
sweep would drop a record while the other still ran an upload it refuses. They are rows of ONE table,
`media_upload_ledger` (migration `002_media_upload_ledger.sql`, additive: a table, its index on
`boot_id`, the sequence `media_replica_boot_seq`), keyed by the owner's PSEUDONYM (the erased-owner
record's HMAC, never the account id) and by the replica BOOT that wrote them.

**Written in the same section as the check.** `MediaIndex.reserve(kind, ownerKey, bytes, issuedAt)`
inserts the row in the transaction of the section whose body judged the budget
(`ledgerRows(kind, ownerKey)` read inside it, every replica's), so the argument slice 1 made for the
index holds here too: two replicas' sections never interleave, so one budget is judged as one process
would judge it - the integration spec races two replicas through the real
`MediaService.reserveUploadBudget` and exactly one passes. The ledger is read WHOLE (it only ever
holds what is in flight; one statement, below), never as a seq delta, and its rows are deleted for real,
so it needs no removal rows and no reap. **Only a section that asks reads it** -
`meta.section(body, { ledger: true })`: the budget checks, `admitUploader`, the chat hold's charge
and the sweep's trim of the erased-owner records (review of #4500). Every other section - every
download, `openDownload`, `downloadPublic`, the access clock - reads neither the ledger nor
`pg_locks`, and `ledgerRows` / `reserve` THROW (`LedgerNotLoadedError`) in a section that did not ask,
so a check that forgot the option is a failed call, never a judgement on an empty ledger. A section
with releases pending reads it too (below). A release needs no read: a section that only releases
writes its delete whether it read the ledger or not.

**Release is a one-way intent, never lost.** `LedgerHandle.release()` is idempotent: inside a section
that section deletes the row; outside one (an upload's `finally`, a session disposed) the id joins the
replica's pending releases and ONE section is queued to write them - no second one while it has not
started, since it writes every id pending when it runs (coalesced: N releases in a burst cost one
section) - and every section of the replica writes ALL pending ids until one commits, so a failed
section leaves the release to the next one (ERROR line), never forgotten. The releasing replica counts the row as gone at once; the other replicas
count it until that commit (the safe direction: a budget judged tighter, a record kept longer). An
insert whose section failed joins the pending releases too: its commit may have landed with the answer
lost, and a delete of a row that never landed is a no-op.

**A reservation of a dead process is released by a FACT: the liveness lock (settled 2026-12-06).**
At boot each replica takes the next value of `media_replica_boot_seq` and holds a SESSION-level
advisory lock on `(MEDIA_LIVENESS_LOCK_NAMESPACE, boot id)` - the two-int4 key form, `objsubid = 2`
in `pg_locks`, a space apart from the one-bigint keys every other lock in this repository takes - on a
`pg.Client` of its own, outside the pool, for its whole life (`pg_try_advisory_lock`: an id already
held takes the next one, each attempt consuming an id, so it ends). That session has
`idle_session_timeout` and `statement_timeout` set to 0 on its own connection, so no server or role
setting ever ends it for idling. Every ledger section first reads whether THIS replica's own lock is
still held: if not, the section REFUSES (`LivenessLostError`, rolled back) and the replica is told -
a fact checked at every section that writes the ledger, never only a connection event that may come
late or not at all (the integration spec frees the lock through its own session, which fires no
event). Then ONE statement deletes the ledger rows whose boot's lock no session holds (`NOT EXISTS`
in `pg_locks`, granted, this database) and reads the rest - the rows handed to the body are exactly
what survived, and the deletion commits with the section. A row so released is one
`[LEDGER] ... released` WARN naming the boots: an orderly stop deletes its own rows first (the SIGTERM
drain stops the hourly sweep, then `MediaIndex.close` runs `releaseBoot`), so that line only ever means
a process died uncleanly. **The expected signature of a Postgres restart is a PAIR**, and each line
says so itself: on the replica that lost its lock, `[LEDGER] boot N lost its liveness lock (...) -
expected after a Postgres restart or a terminated session ...` at ERROR, then its exit; on the next
replica to read the ledger, the reclaim WARN, which names that ERROR as its other half. A reclaim WARN
with no such ERROR is a process that was KILLED. Why this fact, checked against how the estate runs:

- **Pooling.** media-service connects straight to the `postgres` service (`DB_HOST: postgres` in both
  compose files); no PgBouncer or other pooler stands anywhere in front of `auth_db`. The lock is taken
  on a dedicated connection the pool never hands out. Under a TRANSACTION-pooling PgBouncer it would not
  hold - a session lock stays on a server connection given to other clients, and a client's death would
  not free it - so a pooler put in front of `auth_db` later must route this one connection in session
  mode. Named here because nothing would fail loudly: rows of dead boots would simply be counted on.
- **A Postgres restart.** Every session ends and every lock is freed - including the locks of replicas
  that are still running. The fact stays exact because its converse is ENFORCED: a replica whose lock
  connection ends (a restart, an administrator's `pg_terminate_backend`, a dropped socket), or whose
  ledger section finds its lock free, EXITS (`LivenessOptions.onLivenessLost`, after the ERROR line):
  `bootMediaIndex` first waits for the ONE section running then (bounded by its own `lock_timeout` and
  the server) and writes the rollback snapshot FILES of the committed state - local I/O only, never the
  `snapshot` mark, which needs the database that may be restarting - then `process.exit(1)`. That
  exit write is the LAST one: from the loss on, no snapshot write is queued, and the exit write is
  chained behind the writes already queued (same temp files) and captures only once they settled, so
  the pair on disk is always one capture (pinned in `media-index.spec.ts`); and
  `restart: always` boots it again under a new boot id. So "the lock is free" always means "the process
  is gone". Reconnecting under the same boot id was weighed and refused: after the restart the
  reconnecting replica and another replica's first section race, and either may go first - a live
  replica's reservations could be released while its uploads run (a race that heals is still a defect).
  The cost is named: a Postgres restart restarts media-service, which already fails every section while
  Postgres is down, and the uploads in flight at that moment die with the reservations they held.
- **A process killed.** On one host the kernel closes a killed process's socket, Postgres ends the
  session at once, the lock is free when the backend is gone. A peer that vanished without a FIN is
  found by TCP keepalive, on for this connection with its first probe after 60 s idle (the OS default is
  two hours) - a bound on NOTICING, never a decision - and the slow case - a lock held after its process
  died - errs the safe way: rows counted longer. A FROZEN process (SIGSTOP) keeps its lock and its rows
  count: also the safe way.
- **The liveness connection's credentials** come from the POOL's resolved options
  (`livenessClientConfig`), never from a second reading of the environment. `pg-pool` keeps
  `password` and `ssl.key` NON-ENUMERABLE, so a spread of `pool.options` drops them: the first draft
  did, every spec (which connects through a URL) passed, and the CI boot (separate `DB_*` fields) was
  refused by SCRAM ("client password must be a string"). Both are carried by name, pinned in
  `media-index-postgres.spec.ts` and by an integration case that boots from `DB_*` fields.
- **The alternatives.** `pg_stat_activity` (a boot recorded with its connection's `pid` and
  `backend_start`) is the same fact - a live session - with more columns and no exclusivity: not
  simpler. A heartbeat column is a clock (refused by rule). Recording `pg_postmaster_start_time()` per
  boot so a restart does not force an exit leaves the rows of a replica that died DURING the outage
  unreclaimable without a clock. Docker's view of the container is not visible from Postgres and would
  tie correctness to the deploy host.

**What it changes in the service.** `reserveChatReelBudget` / `reserveMemberUploadBudget` sum
`ledgerRows` instead of a map and return `() => handle.release()`; `admitUploader` reserves an
`upload-in-flight` row in the section that judges the erased-owner record and releases it in its
`finally`; `forgetLapsedErasedOwners` reads the `upload-in-flight` rows of every replica. Every caller
of a release function (uploads, chat holds, chunked sessions, upload sessions and their restore at
boot) is unchanged. The upload sessions' own reservations are the SESSION's since slice 3 (below), so
no restart puts one back.

**Tests.** `media-index.spec.ts` (the ledger refused outside a section, in a section that did not
load it, and under a non-pseudonym key; only a ledger section - or one with releases pending - reading
it; a burst of releases written by ONE queued section; a replica whose own lock is free refusing its
ledger sections while plain ones run;
two replicas over one store judging one budget, a release inside the reserving section writing
nothing, one outside queuing its own, a release whose section failed written by the next, an insert
whose commit landed with its answer lost deleted by the next section, a killed boot's rows released by
a live replica at WARN while a live boot's are counted, an orderly stop leaving nothing to reclaim);
`media-index.integration.spec.ts` against a real PostgreSQL (migration 002 applied twice, two replicas
parked on the index lock then racing one member's 2 GB bound through `reserveUploadBudget` - exactly
one passes, its row carrying its boot and the pseudonym; the server terminating a replica's liveness
session - `pg_terminate_backend(pid, 10000)` waits for the backend to be gone, a fact, not a delay -
after which the other replica's next section deletes its rows with the WARN, and the dead one is told
ONCE; an orderly stop deleting its own rows with no WARN; a release outside a section written by the
section it queues; a lock freed through its own session - no connection event - found by the next
ledger section, which refuses, says the ERROR of the pair and tells the replica once, while a plain
section still commits; the liveness session's `idle_session_timeout` and `statement_timeout` read as 0;
every wait for a parked section bounded, so a regression fails instead of hanging);
`media.service.member-budget.spec.ts` and `upload-session.service.spec.ts` assert the reservations on
the STORE's ledger once every queued section committed (and that the replica's view agrees);
`media.service.erased-owner.spec.ts` (a record kept while an upload admitted by
ANOTHER replica runs, dropped once that process is gone); the boot spec round-trips a ledger row.

### Slice 3: the upload sessions (built 2026-12-06)

**What moved.** A resumable session (WP-S1, [media-streaming-upload](media-streaming-upload.md)) was a
sidecar JSON and a sparse staging file on the `media_upload_sessions` volume, plus a map of open
sessions, an in-flight set and a per-part mutex in the process: a part sent to the other replica found
no session, and two replicas each judged the open-session caps on their own map. Now (migration
`003_media_upload_sessions.sql`, additive):

- **the session is a row** of `media_upload_sessions` (opener, declared size, part size, header or
  encoding, the two windows' clocks, `touched`, the intended media id, the completion memo,
  `completing_boot`), and **each received part a row** of `media_upload_session_parts` naming the
  object its bytes are in and, for part 0, its first 20 bytes;
- **the staged bytes are objects**, one per part ATTEMPT, `upload-staging/<session>/<index>-<uuid>`
  (`upload-session-store.ts`). A re-sent part writes a NEW object and switches its row to it in one
  statement, then deletes the object it replaced: a part is never rewritten in place, so a retry cut
  midway leaves the received copy intact (the old design had to unmark the part while it was
  rewritten, the torn-bytes window), and the object a `complete` reads is never changed under it;
- **`complete` concatenates** the parts, read back from the store in order, into the media object
  through the 5 MiB streaming client (`StorageService.putConcatenated`), checks the header against
  part 0's recorded head, registers, writes the memo and deletes the parts;
- **the reservation is the SESSION's.** `media_upload_ledger.session_id` (the same migration): the
  daily-budget rows `init` reserves carry the session, and the ledger rule of slice 2 gains its second
  fact - a row with a session is deleted by the next ledger section once that session is gone or
  completed (`readLedger`, its `ended` rows, a DEBUG line: the ordinary release), whatever became of
  the boot that wrote it; a row without one is still judged by its boot's liveness lock. An orderly
  stop (`releaseBoot`) leaves session rows alone. So the restart's "put the reservation back" (the
  `restore` flag of `reserveUploadBudget`) is gone: nothing is lost by a restart.

**Who may change a session is decided on its row, under its row lock** (`SELECT ... FOR UPDATE`,
`upload-session-store-postgres.ts`), each call one transaction:

- `init` judges the open-session caps (four per member, the member's declared bytes, the staging
  total) and inserts the row under ONE advisory lock (`MEDIA_UPLOAD_SESSIONS_LOCK`), every replica's
  sessions counted - then reserves the budget, which refused deletes the row again. The row comes
  first so the session-owned reservation is never read by a ledger section before its session exists.
  **Until the budget is reserved the row is `budget_pending`** (migration 003): it weighs on its
  OPENER's caps only (judged in `judgeCaps`), so a budget that is then refused never costs another
  member staging room in the milliseconds before the row goes; `settleBudget` clears the flag. A row
  left pending by a process that died there is never served (its id was never returned) and the short
  window of an untouched session ends it;
- `complete` CLAIMS the session: `completing_boot` = this replica's boot (slice 2's liveness lock).
  While that boot's lock is granted, a part is refused (409, its object deleted by the PUT that wrote
  it), a disposal is refused (`cancel` 409, the sweep and an expiry leave it), and a second `complete`
  is 409. Once the lock is free the process that claimed it is gone, so the next caller takes the
  claim over - a FACT, never a timer. A `complete` that fails gives its claim back in a `finally`.
  **Two `complete`s of one session** (review of #4509): on the SAME replica the second AWAITS the
  first (`completions`, a map of the `complete`s running in the process, set in the synchronous run
  that finds it empty) and answers what it answers - the memo's `mediaId`, or the same failure - so a
  lost answer retried at once costs nothing. On ANOTHER replica it is a 409 carrying `code:
  'upload-completing'` (`UPLOAD_COMPLETING`, never the message); the client reads the code
  (`resumableUpload.ts`), ends the attempt with that 409 (retried with backoff, session kept, no round
  burnt, never "session lost") and the next attempt reads the memo. A part or a cancel refused by a
  live claim carries the same code;
- **a claim that could not be given back is recovered by a fact.** If `releaseCompletion` fails in the
  `finally` (logged ERROR), the claim still names a LIVE boot - this one - and would refuse everything
  until a restart. So a call that meets a claim (the next `complete`'s claim, a part's `recordPart`, a
  disposal) frees the claim of ITS OWN boot when no `complete` runs in this process
  (`reclaimOwnStaleClaim`, serialised with the claim step per session by `claimLocks`) and tries
  again once; `releaseCompletion` frees only the caller's boot, so another live replica's claim is
  never touched, and it answers whether it freed one so only a real leftover is logged (WARN);
- **the reservation hands over in the registration's own transaction.** `registerUpload` (given the
  session id) releases the session's ledger rows in the section that writes the index entry
  (`MediaIndex.releaseSessionReservations`, written with the entry's commit): the bytes count once at
  every instant, so a `finishCompletion` that then fails (the parts are kept, a retried `complete`
  answers the same id) leaves no reservation beside the entry for the rest of the window;
- a part STARTED (`touched`, written before the body is read) holds the session for its whole window:
  the short window of an untouched session no longer needs the process's in-flight set to see a first
  part still arriving;
- every disposal (cancel, expiry, erasure, refusal) deletes the row, then every object under the
  session's prefix (so a replaced part whose delete failed goes too). `cancel` requires the session
  not completed and an expiry requires it still expired, both judged on the locked row (`RemoveGuard`),
  so a `complete` that renewed the window between a read and the delete is never undone.

**Nothing staged outlives its session, by fact.** The PUT whose session ended while its bytes
travelled deletes its own object; a disposal deletes the prefix; and the hourly sweep lists
`upload-staging/`, groups the objects by session id and deletes those of sessions that have no row.
A live session's objects are never judged by age, so a part in flight is never taken from under its
PUT. The admin panel counts `upload-staging/` apart (`uploadStagingCount`/`Bytes`), never as
untracked objects.

**What a part costs now.** The S3 client holds a part whole to sign it (a part is at most 8 MiB, the
WAF invariant) - a stream with a known length does not change that, minio-js buffers a body no larger
than its part size - where the old design streamed it through 64 KiB buffers into a file. Bounded by
the part, not the file; the 50 MiB streaming test of the old design is gone with the file it measured.
**The bound on how many** (review of #4509): a `ByteBudget` (`byte-budget.ts`,
`MEDIA_UPLOAD_PART_BUFFER_BYTES`, default 128 MiB) is acquired BEFORE a byte of a part's body is read
and released when it is stored, counting twice the part (its chunks, then the joined copy). A part over
the budget waits unread - TCP holds the sender back - and is woken by a release, in arrival order; no
timer. So the heap of the parts in flight is at most that budget, whatever the number of clients.
**The bound on how long a part holds its room:** a slow client keeps its part's share until the body ends or Node's default request timeout closes the connection (about 300 s; media-service sets no `requestTimeout`). So up to eight slow clients, each sending an 8 MiB part (16 MiB counted), can hold the whole 128 MiB for that long, and other parts then wait unread behind them (a wait, never a failure, and never more heap). That is accepted: the bound on memory is what matters, and a part cut earlier by the client releases its room at once.

**A `complete` cannot hang for ever on a dead store connection.** `putConcatenated` carries a progress
watchdog (`STORE_STALL_MS`, `MEDIA_STORE_STALL_MS`, default 60 s): re-armed by every chunk read from a
staged part and every pull of the uploader, so a slow transfer never trips it, and on silence it
destroys the source and the downloads in flight and fails the `complete` itself (retryable, claim
given back): a PUT stuck mid-request pulls nothing and may never settle, and minio-js 8 has no abort
signal, so the failure is raised by racing the PUT against the watchdog and the abandoned request is
left to die with its socket. A timer, because TCP keepalive (not enabled by minio-js or Node's default
agent) would catch a dead host but not a live peer that simply stops answering; progress is the only
thing that tells a slow transfer from a stuck one. On any failure the `getObject` streams
still open are destroyed explicitly.

**The volume.** Nothing writes `media_upload_sessions` any more. At boot the service removes the
session files a build before this slice left there (`UploadSessionService.onModuleInit`; regular files
only, an `lstat` guard - a directory with a matching name is left alone and logged): their
sessions are not in Postgres, no replica can serve them (their clients get a 404 and open a new
session, the protocol's own path), and each sidecar names its owner where the erasure no longer looks.
The mount itself goes with slice 5, with the other two. A rollback to slice 2 loses the sessions open
at that moment the same way (their clients reopen), and is otherwise unaffected: it ignores the new
tables and the new column.

**Backup.** Staged parts are objects, so they enter the object backup (a restic copy of Garage's data
volume) like the media they become; the old volume was deliberately left out. They are ciphertext the
service cannot read, deleted at the session's end, and age out of the backup with its retention - no
principle is at stake (the encrypted media itself is backed up). **Named for slice 4, answered in
[slice 4](#slice-4-the-live-segments-in-their-own-object-store-built-2026-12-07):** that backup
copies the raw `garage_data` volume, where objects are content-addressed blocks, so it can exclude no
key prefix; the live segments therefore went to a second Garage node on its own volumes.

**Not measured yet:** the concatenation against Garage itself (the specs stub the store; the
`StorageService` calls were run once against an S3 server on 2026-12-06 - parts of 6 MiB, 1 MiB and
3000 bytes concatenated byte for byte, a missing part refused - but not Garage). That is the dev
reading below.

**Tests.** `upload-session.service.spec.ts`, rewritten over the memory store (two services over one
`MemoryIndexBackend` are two replicas; a killed boot is a dead process): the caps judged across two
replicas, any replica taking the next part and completing, a re-sent part (sequential and concurrent)
leaving the blob identical and no copy behind, a re-sent part cut midway leaving the received copy, a
live claim refusing a part and a cancel, a dead boot's claim taken over by the other replica's part
and `complete`, a part landing after a cancel deleted, the reservation surviving its boot's death and
going with the session, the expiry never ending a session a live `complete` holds, the staging sweep
deleting a gone session's objects and never a live one's, the legacy volume emptied at boot, the
erasure cases of before (the claim makes the interleaved erasure end as `refused`), the crash windows
(the intended id written before the store, a lost memo answering the same id - and the reservation
already handed over, counted once), a second `complete` awaited on the same replica and typed 409 on
another, a claim whose release failed recovered by the next complete, part and cancel (and another
replica's live claim left alone), a pending budget weighing on its opener only, the part-buffer budget
holding a part unread, a directory of the legacy volume never removed. `storage.service.spec.ts`: the
concatenation order, the in-flight downloads destroyed on failure, the stall ending it.
`byte-budget.spec.ts`. `media.service.member-budget.spec.ts`
(a session's reservation through its boot's death and its end). `media-index.integration.spec.ts`
against a real PostgreSQL: migration 003 applied twice; six inits racing on two pools, exactly four
open; a live claim refusing another replica's part, removal and claim, then the claiming boot's
session terminated and the claim taken over, the completion memo, a cancel refused on a completed
session; a session's reservation kept through its boot's death with no `[LEDGER]` WARN and released
at DEBUG once the session ends; an orderly stop keeping its sessions' reservations.

### Slice 3b: the legacy chunk route (built 2026-12-07)

`POST upload/chunk/init`, `POST upload/chunk/:id`, `POST upload/chunk/:id/complete` and
`DELETE upload/chunk/:id` - what the current client calls for every blob over 8 MiB - keep their wire
contract (same bodies, same codes, same messages) and no longer touch a replica's disk. The mechanism is
slice 3's, reused (`UploadSessionService.chunkInit`, `chunkAppend`, `chunkAbort`, `chunkComplete`):

- **The session** is a `media_upload_sessions` row with `part_bytes = 0` (`isChunkSession`); its chunks are
  rows of `media_chunk_upload_parts` (migration `004_media_chunk_uploads.sql`, additive: a new table, nothing
  dropped) and each chunk is one object under `upload-staging/<session>/c-<attempt>`. The row is opened with
  its 24 h window from the opening (as the staged file's was), the same absolute expiry, the same
  lazy check and hourly sweep, the same claim by boot (`completingBoot`), the same memo
  (`completed`) answering a repeated `complete` with the SAME media id, and the same `intendedMediaId`
  written before the store is touched. Chunk rows are exempt from the resumable caps (the open-session
  count, the staged-bytes ceilings): the route never had them.
- **Order is the database's.** The chunk is stored first, then recorded: the next index is `MAX(part_index) + 1`
  taken under the session row's lock, so two replicas appending at once get distinct, gap-free indexes and
  the `complete` joins the chunks in the order they were recorded - what the file's `APPEND` gave. A chunk cut
  on its way is never recorded (its object is deleted), so a re-sent chunk leaves ONE copy; the route has
  always been append-only, so a client that re-sends a chunk whose answer it lost still appends it twice,
  exactly as before: the client already restarts such an upload under a new id.
- **Budget.** A `chat-reel` declares `totalBytes` at init, and its reservation is the session's ledger rows
  from then on (appends are capped to it, a larger one ends the session with the 413). Every other session is
  budgeted at `complete`, with the size it really staged, under the session id, handed over inside
  `registerUpload`'s section like a resumable one. The reservation REPLACES the session's earlier ledger
  rows in the same ledger section (`reserveUploadBudget(..., replace)`): a row owned by a session outlives
  the boot that wrote it, so after a takeover by another replica, or a failed give-back, a plain reserve
  would count the same bytes twice and refuse a member near the cap. A `complete` refused for good by a
  budget (the 422 or the 429 budget refusals, classified by type) or by the policy (a size, an erased owner)
  ends the session: its chunks, its row and its reservation; any other failure of the reservation (a
  transient database error) leaves the session open and its chunks in place.
- **Open sessions are capped per member** from durable state: `MEDIA_CHUNK_SESSION_MAX_OPEN` (default 8,
  about 800 MB of staging per member at the 100 MB blob size), counted under the sessions advisory lock so
  two replicas cannot both pass it, refused with a 429 at init. The current client opens one at a time
  and restarts under a new id, so it survives the refusal.
- **Concurrency.** A `complete` running in this process is awaited and answers the same id; one claimed by
  ANOTHER live boot is the typed 409 (`UPLOAD_COMPLETING`), as is a chunk arriving meanwhile (its object
  deleted). A claim by a dead boot is taken over by fact, never by clock. The rare case where the claim is
  not taken over at once is a dead host whose database connection still holds the advisory lock until
  keepalive ends; `media.ts` (`completeChunkedUpload`) re-asks the SAME upload id on that 409, like the
  resumable client.
- **A lost acknowledgement** (the chunk's record fails after its object was stored) re-reads the row before
  deleting the object: it is deleted only when no committed row names it.
- **Rollback.** The build of slice 3 (before this one) has a `judgeCaps` that does not skip `part_bytes = 0`
  rows, so it counts chunk sessions as resumable ones; rolling back with chunk sessions open can make it
  refuse new resumable uploads until they expire (24 h). No code change; migration 004 stays (additive).
- **The abort** is idempotent and owner-checked as before (`removed` / `absent`, 403 for another member); a
  session a replica completes right now is left to that `complete` and answered `absent`.
- **No timer cleans abandoned chunks.** An abandoned upload is a row whose window passed: the next init or
  the sweep ends it by that fact and deletes its chunks by prefix.
- **No boot cleanup of `chunks_temp`**: no volume is mounted there, so nothing survives a deploy to remove.
  A chunk upload in flight across the first deploy fails (the client never retries a chunk) and the next
  attempt restarts under a new id.

Proven by `upload-session.service.spec.ts` ("the legacy chunk routes": two replicas and a third completing,
a chunk whose record failed, the memo, the 409, expiry by sweep and by the lazy check, abort, owners, the cap,
the budgets, the erasure) and `media-index.integration.spec.ts` (migration 004 twice; two pools appending
at once). Not proven here: Garage itself, and a deploy across an upload (the
[reading](../device-readings-1-10-1-web-last.md)).

### Slice 4: the live segments in their own object store (built 2026-12-07)

The sealed live segments (`live/<liveId>/<name>`) left the per-replica `live_segments` volume for an
S3 bucket, so two media-service replicas see the same segments, trims and purges.
`LiveSegmentStore` (`live-segment-store.ts`) is now an S3 client over the `minio` package; the key
shape, the size check on `put`, the idempotent `delete` and the prefix listing the replay purge uses
are unchanged for its callers. An S3 PUT is atomic, so the disk store's staging file is gone; S3 has no
folders, so a live with no object left is simply not listed.

**The design point, and the choice.** The decided "prefix the backup excludes" cannot be honoured: the
backup is a restic copy of Garage's raw data volume, where objects are content-addressed blocks, so no
prefix or bucket can be left out of it. Owner decision D2 (replays are never in a backup) therefore
needs a node the backup does not read. The choice (reversible, so taken on the recommended side): a
SECOND Garage node, `garage-live`, with its own volumes `garage_live_meta` and `garage_live_data`, which
the backup allowlist (`infrastructure/backup/backup-objects.sh`) never names, bucket `canari-live`
created by `--default-bucket`. It reuses `GARAGE_RPC_SECRET`, `GARAGE_ADMIN_TOKEN` and the S3 key of the
media node (no new secret, no `.env` or manifest change), publishes no port, and carries the
`pinned` deploy label like the media node (it keeps a volume). Rejected: keeping the live segments out
of Garage (a volume again, so no `overlap`), and Postgres (bytes in `auth_db` would enter `pg_dump`).
`backup-sources.test.sh` asserts the exclusion the way it asserts the volume's: no backup script names
`garage_live` or `garage-live`, and the backup container never mounts those volumes. The dev reset
script keeps `garage-live` running like `garage`.

**Wiring.** `GARAGE_LIVE_ENDPOINT` (`garage-live`), `GARAGE_LIVE_PORT` (`3900`) and `GARAGE_LIVE_BUCKET`
(`canari-live`) are literals in the three compose files; region, SSL, key and secret are the media
node's. media-service `depends_on` the node being healthy.

**The legacy volume.** At boot `importLegacyVolume()` walks `live_segments/live/<folder>/<file>`: a
file the node already holds is not overwritten (it is newer), the others are put, verified by size and
removed; a file the node refuses stays on disk, is logged at ERROR and is retried at the next boot;
anything that is not a folder of files is left alone with a WARN. The summary line is
`legacy volume moved into the live node: imported=N skipped=N alreadyMoved=N failed=N` (a file whose source
vanished under the read was moved by another replica booting at the same time: counted, logged at debug,
not a failure). The mount stays until slice 5 so the import has its source. **Slice 5 must revisit the
boot's `rm -rf .staging` of that directory**: with two replicas booting, one boot must not delete what
another is still using, and by then the directory should have no writer left at all. A rollback to a build before slice 4 loses the replays in flight (three
days of retention at most), which is the cost of the move and acceptable for data D2 declares
disposable.

**Proof and what is not proven.** The spec runs two `LiveSegmentStore` instances over one fake node
(two replicas) and covers the shared reads, trims and purges, a refused put, bad keys, the idempotent
delete, the listings and the legacy import; the "already in the node" check was mutated and a test
failed. Garage itself is not exercised: that is the reading owed on dev (see the backlog entry).

### Slice 5: the flip (built 2026-12-07)

media-service is `canari.deploy.replace: overlap`: the new container starts beside the old one, the
proxies take the old one out of rotation and it drains (`drainOnSigterm`).

**What `overlap` needed, beyond the label.** (1) No writable volume: `media_upload_sessions` and
`live_segments` are no longer mounted (their top-level volumes are gone from the compose files; the
hosts keep the orphans until an operator prunes them, which needs the user's yes), and `media_meta` is
mounted `:ro`. `replace-modes.py` now accepts a read-only mount of any kind (two readers of one file),
not only a read-only bind. (2) The rotation: `canari.deploy.rotation: frontend:3011,mesh:3011`, a
`start_interval` on the healthcheck, and callers on `http://mesh:3011` (they no longer resolve
`media-service` by Docker DNS around the rotation). The mesh got a `listen 3011` server and its
healthcheck reads that port too. (3) Both proxies read the target through a SIDE FILE
(`ROTATION_SIDE_SERVICES="call-service media-service"` in `rolling.sh`, a glob include `...entrie[s]`
with the resting address as the default), the pattern call-service uses, so a rollback's older library,
which writes no line for media-service, can never leave a variable undefined. The four frontend
locations send to `$target_media_service`.

**The JSON.** Nothing writes `media_metadata.json` any more: the snapshot, its queue, its set-asides
and `markSnapshot` are deleted. What stays is a READ-ONLY import: production has never run slice 1, so
the first production boot after the stable still imports the pre-Postgres file once (the `import` mark
under the lock, merged against the base when rows exist). A file stamped ahead of Postgres, or refused,
is logged at ERROR and left as it is (it used to be moved aside), so it logs again at every boot until
an operator deals with it. The follow-up that deletes this code is a backlog entry (once the stable has
run everywhere).

**The legacy volumes.** The `live_segments` import into `garage-live` and the `media_upload_sessions`
sidecar cleanup are deleted, so the boot's `rm -rf .staging` question slice 4 left open is gone with the
directory. Replays in flight at the first release carrying this are lost (D2: disposable).

**The first deploy is a stop, then a start (review of 2026-12-07).** Production ran a pre-Postgres build that
writes `media_metadata.json` on every change, so a new replica started BESIDE it would import the file once
and lose everything the old replica commits before it drains (later 404s, orphaned blobs, a lost erasure).
`replace_overlap` (`infrastructure/lib/rolling.sh`) therefore asks, for a service in `HANDOVER_SERVICES`, the
running container's own `canari.deploy.replace` label - a durable fact written by the release that made it, no
clock: anything but `overlap` means a build that cannot share its state, and the deploy recreates the service in
place, once (the old build has persisted every acknowledged change - each mutating request awaits its temp-then-rename write - and SIGTERM drains its in-flight requests within the default 10 s grace; the new one imports the file at boot). Every later release
finds an `overlap` label and overlaps. Pinned by `deploy-replace.test.sh` (a stub CLI: an exclusive-labelled
replica gets a plain `up`, an overlap-labelled one a sibling, a service outside the list always overlaps;
mutated by emptying `HANDOVER_SERVICES`). The cost is one short gap on that first release, the one the label
flip was meant to end, taken once.

**Costs.** In-flight resumable upload sessions of the pre-Postgres build are LOST at the first release: they
lived on the `media_upload_sessions` volume, no longer mounted, so the client's resume answers 404 and it
re-sends from the start; so are the replays in flight (above). A rollback to a build before slice 5 reads a JSON
file that is stale (nothing has written it since). After that first release nothing pre-Postgres runs beside
the new build, which closes the erasure window a pre-Postgres rollback left.

**Proof and what is not proven.** `media-index.spec.ts` plants a snapshot pair and asserts the file is
never written (re-adding a write fails it); `deploy-replace.test.sh` asserts the read-only named volume,
the side-service wiring in both nginx configs and that no frontend location keeps a fixed address. The
integration specs, `test:boot` and `deploy-rolling.test.sh` need Docker and run in CI. The reading is on
dev: the resolver report no longer names the gap, the old replica drains across a deploy, and an upload
and a live segment complete across it.

### The slices after it, in order

Each is its own pull request, deployable alone, and changes nothing an earlier one relies on. The
service stayed `exclusive` until slice 5 (built).

1. **The index** - built above.
2. **The process-local ledgers** - built above (2026-12-06): the two daily budgets' reservations and
   the uploads in flight are ledger rows written in the section of the check, released by the
   liveness lock of the boot that wrote them when its process dies.
3. **The upload sessions** - built above (2026-12-06). Not as S3 multipart parts, as first written
   here: S3 refuses a multipart part under 5 MiB except the last, and a chat reel's parts are 1 MiB
   (`REEL_UPLOAD_PART_BYTES`); one object per part attempt has no such floor and makes a re-sent part
   a switch of rows instead of a rewrite.
   - **3b. The legacy chunk route** - built above (2026-12-07). It could not be retired, because the CURRENT
     client still calls it (`encryptAndUpload` in `frontend/src/lib/media.ts` sends every blob over the 8 MiB
     request budget through `upload/chunk/*`), so it moved onto the session store.
4. **The live segments** - built above (2026-12-07): to a second Garage node, `garage-live`, that the
   backup never names.
5. **The flip** - built above (2026-12-07): the label is `overlap`, the JSON is no longer written.

### call-service

Handled on 2026-12-02 and not part of this move: it is `overlap` under the contract that a release
ends the calls it carries ([call-service](call-service.md#a-release-replaces-this-service-beside-the-old-one-2026-12-02)),
because a room holds live peer connections that cannot move between processes.

### The migration rules every slice follows

- **Additive only in the slice that ships the code reading it.** A new table or a new nullable
  column; the old build ignores it, so the release can be rolled back with no schema step.
- **`SET lock_timeout = '5s'` at the top of every file**, and nothing that takes a lock on an
  existing busy table for long (no `ALTER ... SET NOT NULL` on a populated table, no index built
  without `CONCURRENTLY` on one).
- **Idempotent** (`IF NOT EXISTS`, upserts): the deploy ledger replays a file whose predecessor
  failed mid-run, and the local estate replays every replayable file at each start
  (`infrastructure/local/migrations-local-replay.txt`, regenerated by
  `bun infrastructure/local/migration-class.mjs --write`).
- **Anything destructive is HELD** ([cicd](../cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)):
  a `DROP`, a `DELETE` of rows, a type change ships only with its approval line merged by the owner
  or by the lead under the 2026-11-03 delegation, after an adversarial review and a pass on dev, and
  in a LATER release than the code that stopped reading what it drops. Slice 1 drops nothing.

## The test suite runs each file in a temporary directory (2026-11-09)

The service resolves `chunks_temp`, `media_meta` and the default `upload_sessions` from
`process.cwd()`, and so do the specs that touch the real filesystem (the legacy chunk specs wrote `chunks_temp/<id>.done`, until slice 3b, in
a spec file since removed). Run from `apps/media-service`, the suite wrote into a
`chunks_temp` that had been COMMITTED with eight `.done` sidecars, so every local run deleted tracked
files; and all the files of a run shared that one directory, which is how the chat-holds spec's
orphan purge once wiped another file's staged upload. `jest.temp-cwd.cjs`, loaded by
`setupFilesAfterEnv` in both jest configs (`package.json`, `jest-boot.json`), makes a fresh
`mkdtemp` directory the working directory of each test FILE before it is required, and removes it
after. The runtime directories are ignored by `.gitignore`, never tracked: the service makes them at
boot (`ensureDirSync`).

## The daily upload bound per member (2026-11-13)

One member uploads at most 2 GB per rolling 24 hours, every class and route together
(`MEDIA_MEMBER_DAILY_UPLOAD_BYTES`, below; decided by the lead under the owner's delegation,
reversible). **Chosen from** one read-only aggregate of production's media index over the 60 days
before 2026-11-13: 853 uploads by 123 members on 351 member-days, uploads per member per day p50 1,
p95 8, p99 13, max 22; with the 100 MB per-file ceiling the busiest day stays under the bound unless
its files averaged more than 90 MB. **It reports itself**: a refusal is one `[MEMBER_UPLOAD_BUDGET]`
WARN naming the member's uploads and bytes, and the thread says why the message failed, so a value
that is too low surfaces without a watch. **Read 2026-11-14** (read-only): 0 such lines on
production since the `1.6.12` deploy and 0 on dev. A line on an ordinary day of use raises the value
through the variable.

## Environment variables

| Variable                                | Required | Description                                                                                                                                                                                                  |
| --------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `JWT_SECRET`                            | yes      | HS256 secret (shared with all services)                                                                                                                                                                      |
| `GARAGE_ENDPOINT`                       | yes      | Garage host (`garage` in Compose)                                                                                                                                                                            |
| `GARAGE_PORT`                           | yes      | Garage S3 API port (`3900`)                                                                                                                                                                                  |
| `GARAGE_REGION`                         | yes      | Must match `s3_region` in `infrastructure/garage/garage.toml` (`garage`). Its absence is a crash loop, not a degradation: the S3 client signs for `us-east-1` and `bucketExists` fails inside `onModuleInit` |
| `GARAGE_ACCESS_KEY_ID`                  | yes      | The key Garage provisions on first boot - the only S3 identity in the stack                                                                                                                                  |
| `GARAGE_SECRET_ACCESS_KEY`              | yes      | Its secret                                                                                                                                                                                                   |
| `GARAGE_BUCKET`                         | yes      | Bucket name for media blobs (default `canari-media`), **also used for public assets**                                                                                                                        |
| `MEDIA_CHAT_REEL_RETENTION_MS`          | no       | The `chat-reel` age window (default 30 days); a bench shortens it to cross it in seconds                                                                                                                     |
| `MEDIA_PENDING_REEL_TTL_MS`             | no       | How long an unclaimed `reel-pending` upload lives (default 24 h). Milliseconds; under 1 h (3600000) the service REFUSES TO START, and the effective value is logged at boot                                  |
| `MEDIA_CHAT_REEL_DAILY_BYTES`           | no       | Per-member `chat-reel` upload budget per rolling 24 h (default 500 MB)                                                                                                                                       |
| `MEDIA_MEMBER_DAILY_UPLOAD_BYTES`       | no       | Per-member bound per rolling 24 h on every class and every MEMBER upload route together (plain, legacy chunked, resumable sessions; default 2 GB). Outside it on purpose: public assets (no owner), and the server-to-server routes `internal/form-file` and `internal/live`, which have their own caps; a refusal is a 422 with `code: member-upload-over-budget` (a 422 because an app older than the code retries an attachment's 429 each minute and fails a 422 for good) and one `[MEMBER_UPLOAD_BUDGET]` WARN line Chosen from 60 days of production's index read on 2026-11-13 (853 uploads by 123 members; per member per day p50 1, p95 8, max 22 uploads, 100 MB a file at most). The refusal is a 422 carrying `code: member-upload-over-budget`, not a 429, because an app released before the code retries a 429 without end and fails a 422 for good. Read on production on 2026-11-14, three hours after the `1.6.12` deploy that carries it: no `[MEMBER_UPLOAD_BUDGET]` line, and the largest total one member had uploaded with a recorded size was 0.7 MB. A refusal writes that WARN line with the member's uploads and bytes of the day; one for an ordinary day of use means the value is too low. |
| `MEDIA_ORPHAN_RECLAIM_APPLY`            | no       | `1` lets the orphan reconciler DELETE (see [reclaiming](#reclaiming-stored-media-reliable-deletes-and-two-reconcilers-owner-2026-12-09)); anything else is a dry-run that only logs counts. Flipped by the lead after the dev reading |
| `MEDIA_RECLAIM_APPLY`                   | no       | Read by social-service: `1` lets its daily public-image reclaim queue deletes; anything else is a dry-run |
| `MEDIA_CLASSIFY_APPLY`                  | no       | Read by social-service: `1` lets the classification pass write classes; anything else runs an `apply` request as a dry run |
| `MEDIA_DELETE_OUTBOX_APPLY`             | no       | Read by social-service: `1` lets the hourly drain delete; anything else only reports |
| `MEDIA_RETENTION_SWEEP_MS`              | no       | Retention sweep interval (default 1 h); also the upload-session sweep's                                                                                                                                      |
| `MEDIA_UPLOAD_SESSION_DIR`              | no       | Where sessions stage (default `./upload_sessions`, NOT a volume: see the residuals of [sessions](#upload-sessions-streamed-resumable-every-body-under-8-mib-wp-s1-2026-10-10))                               |
| `MEDIA_UPLOAD_SESSION_TTL_MS`           | no       | The resume window, from the opening (default 24 h)                                                                                                                                                           |
| `MEDIA_UPLOAD_SESSION_MAX_OPEN`         | no       | Open sessions per member (default 4)                                                                                                                                                                         |
| `MEDIA_UPLOAD_SESSION_MAX_STAGED_BYTES` | no       | Total declared size of open sessions (default 2 GiB)                                                                                                                                                         |
| `LIVE_SEGMENTS_DIR`                     | no       | LEGACY: the directory the boot imports old live segments from (default `./live_segments`), then empties; removed with the mount in slice 5 |
| `GARAGE_LIVE_ENDPOINT`, `GARAGE_LIVE_PORT`, `GARAGE_LIVE_BUCKET` | no | The live segments' own Garage node (defaults `localhost`, `3900`, `canari-live`); never backed up ([live-replays](../live-replays.md#wp-r3-as-built-the-segments-outside-the-backup)) |
| `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_DATABASE` | yes | The estate's Postgres (`auth_db`), where the index lives since 2026-12-05: the same variables core-service reads, no new secret. One missing refuses the boot |
| `TYPEORM_SYNCHRONIZE`                   | no       | `1` on the local estate and the CI boot only: the boot applies this service's own `src/migrations` files (refused next to `NODE_ENV=production`, `typeorm-synchronize.ts`); every deployed estate gets them from the deploy's migration step |
| `LIVE_ENABLED`                          | no       | `true` opens the two live segment routes; anything else is a 404. Rendered `true` on both estates since 2026-10-30; `lives_mode` closes the routes at runtime ([lives](lives.md)) |

**Every one of these was named `MINIO_*` until 2026-08-18**, four days after the store itself
stopped being MinIO. Renamed rather than kept: a name that lies about what it configures is read
by the next person as evidence about what is running.

`MINIO_PUBLIC_BUCKET` used to be listed here and is **not read anywhere** in
`apps/media-service/src` - `storage.service.ts` puts private and public objects in the single
`GARAGE_BUCKET`. Removed 2026-08-07.

## Group and community images are public assets (2026-10-02)

`uploadRaw` (frontend `media.ts`) used to post to `/api/media/upload` with class `archive`, so a
group avatar or community image was stored WITHOUT the `publicAsset` flag. The app drew it fine
(`GroupAvatar` reads `GET /api/media/:id` with a JWT), but the invite card (`/c/join/:token`), the
link preview and the SEO head read the unauthenticated `GET /api/media/public/:id`, which refuses
anything not flagged - and answered 404 once #507 removed the lazy fallback that had been flagging
such blobs on first request. It now posts to `/api/media/upload/public` (JPEG/PNG/WebP, resized to
256px WebP), which also exempts it from the idle sweep. `GroupAvatar` reads that public URL directly, allowing the browser's immutable HTTP cache to serve repeated mounts without an authenticated fetch or blob conversion.

**Repair of the images stored before:** `POST /api/media/internal/promote-public`
(`X-Internal-Secret`, body `{ mediaIds }`, at most the retention-class batch size). The caller names
the ids (`channel_workspaces."imageMediaId"` and the groups' `imageMediaId`); the service promotes
only blobs that DECODE as JPEG, PNG or WebP, under the content type the decoder reports, so a wrong
id cannot publish ciphertext. Refused ids are returned and logged.

## The one-off classification pass, and the download that minted entries (2026-12-08)

**Measured on production 2026-12-08**: 436 live entries with no `retentionClass` (created 2026-05-24
to 2026-12-03), 234 of them not read for 90 days, **none carrying a `size`**. Every upload path records
`ownerId` and `size` through `setAccess`, so none of the 436 came from an upload. The path that
creates an entry with neither was `recordAccess`: a served download called `setAccess` even when the
entry was gone, re-creating it with no class, owner or size (an index loss, or an upload that never
recorded). **That is an inference from the shape of the entries, not a measurement of the writer.**

- **Source, fixed**: `recordAccess` no longer creates an entry for an object that has none. The bytes
  are still served, and the line is an ERROR (`[INDEX] ... served from storage with NO index entry`),
  because it means the index lost something. Pinned by `media.service.retention-class.spec.ts`.
- **Left as is, on purpose**: an upload from an old client that sends no class is still stored
  unclassified (kept, never swept). Defaulting it to `ephemeral` would put a feed photo on the sweep
  before social-service's backfills claimed it (charter principle 2); every current client sends a class.
- **The pass** (social-service, shared database): `POST /api/internal/media/classify-unclassified`,
  `X-Internal-Secret`, body `{"apply": true}`; **dry-run is the default** and writes nothing. It pages
  the entries from `GET /api/media/internal/unclassified`, finds what cites each id by reading every
  text, uuid and json column of every table but `media_*` (no list of known columns: the column nobody
  thought of is the one that loses a file; one unreadable table aborts the pass), then: cited by
  `association_documents` -> `association`; cited by a reel post -> left to the reel claim; cited by
  anything else -> `archive`; cited by nothing and under 7 days old -> left alone; cited by nothing ->
  `ephemeral`. **It never deletes**: `ephemeral` joins the existing sweep and its idle window. It logs
  per-class counts and how many `ephemeral` entries are already idle past the window (the sweep takes
  those at its next run). Idempotent: it lists only what is still unclassified.
- **Scope**: only the entries with no `size` are listed (the re-created population). An old client's
  upload left unclassified on purpose has a size and is not this pass's to touch. Each write carries
  `onlyIfUnclassified`: media-service skips an entry classified since the listing (it logs how many).
- **Other services' columns** (audited 2026-12-08): core-service, call-service and chat-gateway hold no
  media-id column. chat-delivery holds one, `groups.imageMediaId` (a group avatar), in a database
  that production shares with social-service (auth_db) but another stack may not, so the pass asks it over `POST /api/internal/media-references`
  (internal secret, 500 ids a call); a cited id is `archive`, never `ephemeral`. If that call fails the
  pass refuses, like an unreadable table.
- **Load**: each table scan runs under `SET LOCAL statement_timeout` (60 s) and logs its duration.
  Run it off-peak (the scan reads every column of every table but `bytea`, cast to text).
- **Chat attachments** are inside MLS ciphertext, so no row can cite them: they come out `ephemeral`,
  as an upload from a current client already is.
- **Running it** (nginx routes no `/api/internal`, so inside the social-service container):
  `docker exec <social-service> bun -e "const r=await fetch('http://localhost:3014/api/internal/media/classify-unclassified',{method:'POST',headers:{'content-type':'application/json','x-internal-secret':process.env.INTERNAL_SECRET},body:JSON.stringify({apply:false})});console.log(await r.text())"`,
  then the same with `apply:true` once the counts are read.

## Reclaiming stored media: reliable deletes and two reconcilers (owner, 2026-12-09)

Seven decisions, one file each in [decisions/2026-12-09/](../decisions/2026-12-09/) (public images, vault documents and reliable deletes, the orphan reconciler, old unclassified objects, message deletion, backup retention, device caches).
Every destructive step has an allowlist, durable state, a dry-run, a log line and a test that a
referenced object survives and a failed delete is retried.

- **The outbox** (social-service, `media_delete_outbox`, migration 205). Code that makes a stored image
  or vault document useless calls `queueMediaDeletes` (`src/internal/media-delete-outbox.ts`): an
  idempotent insert, inside the caller's transaction when there is one. `MediaDeleteOutbox.drain` runs
  hourly (:41), oldest-attempt first with a per-row backoff by attempts. It acts only when
  `MEDIA_DELETE_OUTBOX_APPLY=1`; otherwise it reports what it would do and touches no row. Per row it
  takes an advisory lock on the id, re-reads the references (the classification pass's scan, per-table
  timing recorded, plus chat-delivery's group avatars) INSIDE that lock, and drops the row when the id
  is cited again; otherwise it calls `POST /api/media/internal/public-asset-delete` and drops the row
  only on confirmation. A table that cannot be read decides nothing (the batch is left for the next
  run). A failure keeps the row (`attempts + 1`, `lastError`) and logs a warn. The table is named `media_*` on purpose: the
  scanner skips those tables, so a queued id never counts as cited. Callers: logo, event, product,
  partner and form image replace or clear, association remove, product and event delete, workspace image
  replace and delete, vault document delete.
- **The media-service allowlist.** `removePublicAssets` deletes only an entry with `publicAsset === true`,
  or class `association` when the row carries `includeVault`. No entry, or anything else, is `refused`.
- **Group avatars** (chat-delivery): chat-delivery never deletes. After the change commits it hands the
  replaced id to social-service's queue (`POST /api/internal/media/queue-delete`, queue only,
  `utils/group-avatar-media.ts`), and the drain decides, so the release goes through the
  reference-checked queue. A new avatar must be an object the caller uploaded (media
  `POST internal/owned-public`, backed by `publicUploadedBy` on the index entry, which is not an
  owner for the daily upload budget and is stripped on erasure). A deleted group sets `imageMediaId`
  to null, so its avatar is cited by nothing and the daily reclaim finds it.
- **Vault documents**: a document is created only from an object the caller uploaded, checked before
  the `association` class is applied; the delete path then releases that id through the queue.
- **The public-image reclaim** (social-service, daily 03:27): lists `GET /api/media/internal/public-images`,
  keeps what a row cites, skips images under 7 days, queues the rest. Dry-run unless `MEDIA_RECLAIM_APPLY=1`.
- **The delete ordering protocol** (ordering and hardening; the media-service index section is the ONE
  ordering point, because no database transaction can span an HTTP call). The drain, per chunk: (1) RESERVE
  the ids with a fresh token (`POST internal/public-asset-reservation`, action `reserve`; stored as
  `deleteReservation` on the index entry, distinct from the existing `deletePending`); an id already
  tombstoned answers `gone` and its row is dropped. (2) RESCAN the references under the per-id advisory locks
  in a short transaction that ends BEFORE any HTTP delete; an id cited again is released
  (`release`) and its row dropped. (3) DELETE with the token (`internal/public-asset-delete`, outside any
  transaction). The tokened delete refuses (`reservationLost`) when the reservation was cleared or replaced,
  writes the tombstone (`deletePending: true`) BEFORE `storage.delete`, and a store failure stays owed to
  `retryPendingDeletes`, never resurrected. A CITATION CLEARS THE RESERVATION: `internal/owned` and
  `internal/owned-public` are the citation calls every writer makes, so a writer that cites after the
  reservation always wins, and one that cites before it is seen by the rescan.
  Writers come in two orders. **Lock-holding writers** (social-service: community image, vault document,
  association and tier logos) take `lockMediaReferences` (one SORTED batch per transaction, enforced by a
  guard in code, so two writers can never lock in opposite orders), then make the citation call, then write,
  then commit. **Lock-free writers** (chat-delivery group avatar) go CITE, WRITE, CITE AGAIN, and take the
  write back (only while the row still names the new id) if the second citation is refused. The helper
  drops no queue row; the drain drops a row itself when its scan sees the committed citation. The
  dry-run drain pages through the whole queue with a keyset cursor, does one scan and a forecast, and
  reserves and drops nothing.
- **The orphan reconciler** (media-service, end of every sweep, `POST /api/media/internal/reclaim-orphans`
  for a manual run): objects with no index entry, or tombstoned and still present. Allowlist: UUID-shaped
  key, older than the grace (twice the upload-session TTL, 24 h by default). Only a SETTLED `tombstone`
  is deleted. An object with no index entry is never deleted: it is registered as a plain unclassified entry
  (so the normal rules and the classification pass see it) with its retention clock starting at the
  re-registration. A file signature never makes an object public: only a promotion (which refuses a
  form file) or the classification from a row that cites it does. Each delete is re-judged in the index
  section right before it. At most 500 a run. Dry-run unless `MEDIA_ORPHAN_RECLAIM_APPLY=1`; the manual
  route refuses `apply:true` while the switch is off. Each run logs one report line; each delete a warn.
- **Classification, measured first**: `POST /api/internal/media/classify-unclassified` with
  `{"scope":"all"}` also lists entries that carry a `size` (the old and ownerless ones) and reports counts
  per inferred class and bytes. Run it with `apply:false`, read it, then apply as a separate step.
- **A queued delete is only RECORDED until `MEDIA_DELETE_OUTBOX_APPLY=1`**: until then nothing is deleted by the outbox,
  whatever a caller queued. An ended group's `imageMediaId` is never reclaimed (the group row still cites it).
- **Not measured is not zero**: an entry with no recorded size is counted in `unmeasured` (and
  `ephemeralDueNowUnmeasured`), never added as 0 bytes: `bytes` is a floor.
- **The orphan reconciler registers an ownerless object**: no owner, no class, never public, its idle clock
  starting at the registration. An account erasure cannot reach it (the owner is unknowable); only the idle
  sweep releases it once the classification pass has decided `ephemeral`. The dry runs return and log the ids
  they would register or classify `ephemeral` (the safety net of the runbook is built from them).
  `internal/owned` and `internal/owned-public` always clear a delete reservation (a citation); the
  backlog entry keeps item (f) open on whether an asking-only caller exists.
- **The switches survive a deploy**: they are `host:` rows of `infrastructure/deploy/env-manifest.tsv`, carried
  over from the previous rendered `.env` ([MIGRATION](../../../infrastructure/MIGRATION.md)).
- **Switching them on**: [runbook](../runbooks/media-reclaim-switch-on.md).
- **Unchanged**: a message deleted for everyone and a conversation left by all keep the 90-day idle rule.

**Readings owed on dev**: one drain with a failed then a recovered delete, the dry-run reports of the
public-image reclaim and the orphan reconciler (counts must look like garbage, not like the index), then
the lead flips the switches in the order of the
[runbook](../runbooks/media-reclaim-switch-on.md).
