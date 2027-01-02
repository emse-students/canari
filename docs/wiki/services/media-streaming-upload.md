# Streaming and resumable upload

## Purpose

How a blob larger than one request body reaches media-service: resumable upload sessions made of parts under
8 MiB, plus the older append-only chunk route. It is what keeps every request body under the production host's
10 MiB wall and every memory footprint bounded by a part, not by the file. It is not the download side
([segmented format](media-segmented-format.md)) and not the daily budgets ([media-service](media-service.md#limits)).

## Where it lives

| What | Where |
| --- | --- |
| Session state machine, caps, part intake, `complete` | `apps/media-service/src/media/upload-session.service.ts` |
| Pure geometry, header check, constants | `upload-session.ts` (`PART_MAX_BYTES`, `PART_MIN_BYTES`, `MAX_PARTS`, `declaredBlobShape`, `UPLOAD_COMPLETING`) |
| Session rows and staged objects | `upload-session-store.ts`, `upload-session-store-postgres.ts` ([state](media-state-postgres.md)) |
| Concatenation into the media object | `storage.service.ts` `putConcatenated`, `STORE_PART_BYTES` (5 MiB), `storeStallMs` |
| Part-memory bound | `byte-budget.ts` |
| Routes | `media.controller.ts` (NO `FileInterceptor` on the session routes; a spec reads the route metadata) |
| Client writer | `frontend/src/lib/utils/resumableUpload.ts` (protocol), `frontend/src/lib/media.ts` (`uploadResumably`, `resumableEncodingFor`, legacy chunks), `utils/uploadXhr.ts` (part transport), `utils/mediaRequestLimits.ts` (`MEDIA_REQUEST_BODY_BUDGET_BYTES`) |

## How it works today

### Routing on the client

A blob whose ciphertext fits one 8 MiB request (`MEDIA_REQUEST_BODY_BUDGET_BYTES`) is one `POST /api/media/upload`.
A larger queued chat or post attachment goes through a resumable session (`resumableEncodingFor`): `segmented-v1`
for what `writesSegmented` names (video), `single-block` for everything else (a photo, whose push thumbnail and link
preview depend on the single-block format). Other callers over 8 MiB use the legacy `upload/chunk/*` route
(8 MiB chunks, append only, a failed chunk restarts the whole upload under a new id).
The state `{uploadId, CEK, IV}` is persisted in the encrypted outbox row, with the SHA-256 of the plaintext it was opened
for: a state whose digest differs is discarded (fresh key, fresh session), because a re-prepared file is not bit-exact and
would otherwise be sealed under a used nonce. Parts are 1 MiB (`REEL_UPLOAD_PART_BYTES`), two in flight, sent with the
WebView's own XHR on every shell (`uploadXhr.ts`; an unanswered part ends in `UploadAnswerTimeoutError`). Sealing a part
again gives the same bytes (same key, IV, plaintext), so a re-send never reuses a nonce on different data.

### Routes

| Route | Behaviour |
| --- | --- |
| `POST /api/media/upload/session` `{retentionClass?, totalBytes, partBytes, header}` or `{encoding: 'single-block', ...}` | Validates `partBytes` 1 KiB to 8 MiB (`400`/`413`), at most 4096 parts, and either the 20 public `segmented-v1` header bytes (40 hex digits: magic, version, `20 + plaintext + segments x 16 == totalBytes`, a keyless check) or the single-block shape (`totalBytes > 16`; a body with both, or an unknown encoding, is `400`). Then in order: `413` over the ceiling (`media_max_mb`), `429` past 4 open sessions per member, 256 MiB declared per member, or 2 GiB declared in total, `429` past the daily `chat-reel` budget (reserved ONCE here), `422` past the member daily bound. Answers `{uploadId, partBytes, totalParts, expiresAt}` |
| `PUT .../session/:id/parts/:index` | Raw `application/octet-stream`; `Content-Length` REQUIRED (`411`), over 8 MiB is `413` before a byte is read, more than the part's exact length `413`, fewer `400`. The body is buffered whole under the part-buffer budget and stored as its own object; a re-send switches the part's row to a new object. An interrupted part is `408` (temporary), `409` after `complete` started or when the session ended. Only a part whose every byte landed is recorded |
| `GET .../session/:id` | `{received: [indexes], totalParts, partBytes, expiresAt}`, plus `mediaId` once completed: the server's fact, the resume point |
| `POST .../session/:id/complete` | Every part present, none in flight (`409`), staged size exact, first 20 bytes equal to the declared header (`422`); concatenates the parts in order into the media object, registers it, writes the `uploadId -> mediaId` memo, deletes the parts. The `mediaId` is chosen and persisted BEFORE the store write, so a retry after a crash targets the same key. Idempotent for 24 h |
| `DELETE .../session/:id` | Cancel: removes the staging, releases the budget now; under the `complete` lock it answers `409` when completed meanwhile |

Another member is `403` on every route, an unknown or expired id `404`. Expiry is absolute: `MEDIA_UPLOAD_SESSION_TTL_MS`
(24 h) from opening, never extended; a session with no part ever started (and none in flight) lives only
`MEDIA_UPLOAD_SESSION_EMPTY_TTL_MS` (15 min). Expiry is enforced on access and by the hourly sweep. An open session
counts per member and in total; a refused `init` registers nothing. Expired sessions are disposed at `init` too, not awaited.
Concurrent `complete`s, claims and takeovers are described on [state](media-state-postgres.md).

### Memory and store behaviour

- A part is at most 8 MiB and the S3 client holds a body whole to sign it. The bound on how many parts are buffered is a
  `ByteBudget` (`MEDIA_UPLOAD_PART_BUFFER_BYTES`, default 128 MiB, counting a part twice for the instant its chunks are
  joined): a part over the budget waits unread (TCP holds the sender back) and is woken by a release, in arrival order.
  A slow client keeps its share until its body ends or Node's request timeout closes it.
- `complete` concatenates through a second S3 client with 5 MiB parts (`putConcatenated`; the default client would buffer
  a whole object up to 64 MiB). On failure it destroys its streams and calls `removeIncompleteUpload`, logging both, and
  rethrows. A progress watchdog (`MEDIA_STORE_STALL_MS`, default 60 s, re-armed by every chunk read and every uploader
  pull) fails a `complete` that stopped progressing (retryable, claim given back).
- The legacy chunk route keeps its wire contract; its chunks are staged as objects too, appended in the order recorded,
  and a `chat-reel` declares `totalBytes` at init.

### Settings

| Variable | Default |
| --- | --- |
| `MEDIA_UPLOAD_SESSION_TTL_MS` | 24 h |
| `MEDIA_UPLOAD_SESSION_EMPTY_TTL_MS` | 15 min |
| `MEDIA_UPLOAD_SESSION_MAX_OPEN` | 4 per member |
| `MEDIA_UPLOAD_SESSION_MAX_OWNER_BYTES` | 256 MiB declared per member |
| `MEDIA_UPLOAD_SESSION_MAX_STAGED_BYTES` | 2 GiB declared in total |
| `MEDIA_CHUNK_SESSION_MAX_OPEN` | 8 per member |
| `MEDIA_UPLOAD_PART_BUFFER_BYTES` | 128 MiB |
| `MEDIA_STORE_STALL_MS` | 60 s |

## Rules in force

- No request body over 8 MiB, at the client and the server, because the host's WAF drops any body over 10 MiB and the
  host's rule cannot be read, exempted or tested by us.
- The session routes declare no multipart interceptor, because a raw part is piped by length and a buffered form would
  defeat the bound.
- A re-sent part replaces the part, never appends, because the legacy append route doubled a chunk whose answer was lost.
- `Content-Length` is required on a part and an interrupted part is `408`, never `400`, because the client treats a `400`
  as a refusal for good and would drop the file.
- The session header is checked keylessly at `init` and against the first part at `complete`, because the server must
  not store a blob whose declared shape is false and cannot read the key.
- The budget is reserved once at `init` and released by every ending, never counted per part, because a resumed part must
  not be charged twice.
- The segmented writer is `video/*` only (`writesSegmented`), because a photo's native push thumbnail and the post link
  preview read single-block and withhold the key when `encoding != 0`.
- Every surface that persists a media ref must carry `encoding`, because a ref that forgets it is a segmented blob
  decrypted as one block, which reads as "corrupt".
- The erasure ends a member's open sessions first, because no device of a deleted account holds a token to release them.

Parts leave through `uploadXhr`, never the Tauri-patched `window.fetch` (`hooks.client.ts`): the plugin path buffers a body several times over, so two 4 MiB parts in flight would double that footprint on a phone.

## A 2xx that is not the API stored nothing (captive portal, 2026-12-25)

Every upload route answers JSON (the session routes, the legacy chunk routes, the single request). A
captive portal or a rewriting proxy answers ANY request `200 text/html`, and that 200 is not the
server's verdict: nothing reached media-service. The client used to count it as success: a part
answered by a portal was recorded as held (`received.add`), a chunk likewise, so `complete` was
asked over parts the server never saw, and a portal's page on `init` or `complete` died as a
`SyntaxError` that no predicate reads as a transport failure.

Now `uploadResumable` and the legacy path in `media.ts` read the answer through `apiJson.ts`:
`readApiJson` on init, status, complete and the single request, `assertAnsweredByApi` on a part and
a chunk (whose body is not needed). The result is `NotFromApiError`, a transport failure: the part
is not held, the session is kept, the next attempt re-reads the server's list and sends the part
again. Tests: `resumableUpload.test.ts` (captive portal block) and `media.chunkLifecycle.test.ts`;
each fails without the change. No clock is involved: the discriminator is the content type.

## The upload ticket: parts sent while the app is away (owner, 2027-01-01)

The access token lives in memory only and expires within minutes, so a native uploader cannot show
it once the app is left. A session opened with `ticket: true` answers a `ticket`: 32 random bytes,
of which only the SHA-256 is kept, on the session row (migration 005; no new secret).

| | |
| --- | --- |
| Header | `X-Upload-Ticket` (never the URL: an access log records URLs) |
| Opens | `PUT upload/ticket/session/:id/parts/:index` and `GET upload/ticket/session/:id`, of that session only |
| Never opens | `init`, `complete`, `DELETE`: publishing stays with the account's token |
| Lifetime | the session's window, capped at 24 h from its opening; the ticket goes with the row |
| Refusals | 401 missing, wrong or lapsed ticket; 404 session gone |
| Edge | nginx `^~ /api/media/upload/ticket/`: no `auth_request`, GET and PUT only, identity headers cleared, 10m body |

A ticket buys no longer window: a session that never received a part lapses after 15 min, by token
or ticket, so a lost opening answer frees its caps. A phone with no network for that long is refused
and the app reopens when it returns.
A suspended account's ticket can still add parts to its own open session; it cannot publish them.

## The hand-off to the phone when the app is left (2027-01-02, reversible)

The ticket is what the decided order ([2026-12-29](../decisions/2026-12-29/slow-links-native-send-while-away-android-first.md))
needed a contract for. The one chosen, in `awayUpload.ts` and `resumableUpload.ts`:

1. The page asks for a ticket only where the shell can take over (`window.canariUpload`, a
   [page bridge](../frontend/mobile.md)), and keeps it in the row that already holds the CEK.
2. When the app leaves the screen it seals every part the server does not hold, parts in flight
   included (the page may be killed before they land), and gives them to the shell with the ticket, one at
   a time, each acknowledged once on disk. It starts no new part while away.
3. The shell writes the ciphertext to `cacheDir/upload-away/<session>/` and runs
   `AwayUploadWorker` (connected network, expedited from Android 12; no notification). A part file is
   deleted once the API says it is held; a refusal from the API deletes them all. Any other end of a
   try is counted beside the part (`<index>.tries`); the part is given up after 30 tries, or when the
   next run would start after the ticket's 24 h (counted from the part file's write), as on iOS.
   **At most one run waits behind the running one** (`needsAwayRun`): a part queues a run only when
   none is waiting to list the directory, and a running one may be past its listing, so one follow-up
   goes behind it. Appending a run per part gave 22 runs for 22 parts, 21 of them empty (Mi 9T,
   1.12.6-alpha.5).
4. On return the page cancels that work, then reads the session: the server is the only authority on
   what is held. A part in flight on both sides is the same bytes and replaces itself.

A sign-out or a device revoke ends every worker and deletes every part (`canariUpload.cancelAll`).

What the shell cannot do: `complete`. A video whose parts all left while the app was away is
published when the app is next opened. Only the file being uploaded is handed off; files queued
behind it wait for the app.

### iOS: a background `URLSession`

The page is the same; the shell is `webkit.messageHandlers.canariUpload` (`CanariAwayUpload.mm`), which
writes each part to `Library/Caches/upload-away/<session>/` and gives it to a background
`URLSession` as one upload task. The system runs the tasks with the app suspended or ended and wakes it
through `handleEventsForBackgroundURLSession`; a task names its session, part, failed tries and ticket
end in its description. The verdict, ids, address and retry delay are Rust's (`mobile::away_upload`,
covered by `cargo test`): the ticket goes over https to one of our estates only. A `RETRY` is a new
task that begins after 30 s, doubled up to one hour; the part is given up after 30 tries or when the
ticket's 24 h (counted from the hand-off) are over, so an answer that is never the API's (a proxy's
error page) ends too. A background-time request keeps the page running while it hands over, and ends
when the page says `done`. The first activation of a process deletes the directories no task will
send.

Two limits of the platform, neither measured: the system **cancels the tasks when the user swipes the
app away** (the page resumes on the next open), and it may treat a task created while the app is
already in the background as discretionary, which can delay it on cellular. The reading tells both.

## How to verify

- `upload-session.service.spec.ts` (two replicas over one store, caps, claims, expiry, chunk routes, erasure),
  `byte-budget.spec.ts`, `storage.service.spec.ts` (concatenation order, stall), `media.controller.chunk-abort.spec.ts`,
  `media-index.integration.spec.ts` (real Postgres).
- Client: `resumableUpload.test.ts`, `media.bodyBudget.test.ts`, `media.chunkLifecycle.test.ts`, `uploadXhr.test.ts`.
- Cross-client harness: a body-size wall proxy that answers `403` over 10,485,760 bytes in front of a real media-service
  is the gate unit specs over stubs cannot replace (see [cross-client harness](../../../tools/cross-client-harness/README.md)).

## See also

[media-service](media-service.md) - [state](media-state-postgres.md) - [segmented format](media-segmented-format.md) -
[host WAF body limit](../infrastructure/host-waf-body-limit.md) -
[reels in chat](../frontend/modules/reels-in-chat.md) -
[offline and weak network](../frontend/offline-and-weak-network.md)
