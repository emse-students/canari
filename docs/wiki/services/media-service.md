# media-service

## Purpose

The encrypted blob store of Canari: it keeps opaque ciphertext uploaded by clients (chat media,
post media, reels, vault documents) plus a few public images, and answers who may read it and when
it is deleted. It never decrypts anything and never holds a content key.

This page is the entry point: routes, limits, settings and the rules that hold everywhere. The rest of
the area is split by subject (see [See also](#see-also)).

## Where it lives

| What                                    | Where                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------- |
| Service (NestJS, port 3011)             | `apps/media-service/src/` (`main.ts`, `app.module.ts`, `media/`)                            |
| Routes, guards, headers                 | `src/media/media.controller.ts`                                                             |
| Index, retention, holds, budgets, sweep | `src/media/media.service.ts`                                                                |
| Object store client (Garage, S3)        | `src/media/storage.service.ts`                                                              |
| Bearer token check                      | `src/media/access-token.ts`                                                                 |
| Internal-secret check                   | `src/media/internal-secret.util.ts`                                                         |
| Upload ceiling relay                    | `src/media/media-limit.ts`, `src/media/single-request-limit.ts`                             |
| Client side                             | `frontend/src/lib/media.ts` (upload), `frontend/src/lib/utils/mediaBlobCache.ts` (download) |
| Migrations                              | `src/migrations/001` to `004` (index, ledger, sessions, chunk uploads)                      |

Objects live in ONE Garage bucket (`GARAGE_BUCKET`, private and public objects together); the live
segments live on a second Garage node ([lives](lives.md)).

## How it works today

**Encryption model.** The client draws a random AES-256-GCM key (the CEK), encrypts the file, uploads
the ciphertext, and sends the key inside the MLS message (or the post/ref it travels in). The server
stores bytes and returns a `mediaId`. Two blob formats exist and the REF says which
([segmented format](media-segmented-format.md)): a single AES-GCM block, or `segmented-v1`.

**Authentication.** Member routes take a bearer access token: HS256 signature, an `exp` that is present
and ahead, `type` absent or `access`, a non-empty `sub` (`subjectOfAccessToken`, the same checks
chat-gateway makes on a socket). A refusal is a 401 logged once by the controller
(`[auth] request refused, 401: <check>`), never with the token. `internal/*` routes take
`X-Internal-Secret` (`INTERNAL_SECRET`). The two public reads (`public/:id`, `public/live/...`) take no
credential.

**Ids.** A media id, chunk-session id and upload-session id are checked against a version-4 uuid
pattern before any lookup or path is built (malformed: `400`, unknown: `404`, purged: `410`). Every
path parameter is declared `opaque` for `route-params.coverage.spec.ts` (the guard is
[social-service's](social-service.md)); a parameter that is a database key must be declared `uuid`.

### Routes

| Method              | Path                                                                                                                                                          | Auth          | Purpose                                                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET                 | `/api/media/limits`                                                                                                                                           | none          | `{ maxBytes }`, the upload ceiling the client asks for                                                                                                                                                                                                               |
| POST                | `/api/media/upload`                                                                                                                                           | JWT           | one ciphertext blob (<= 8 MiB from the client), returns `mediaId`; body guard `SINGLE_REQUEST_MAX_BYTES` (10 MiB)                                                                                                                                                    |
| POST                | `/api/media/upload/public`                                                                                                                                    | JWT           | public image re-encoded to WebP (EXIF dropped, orientation applied): 256 px, or 1600 px with multipart field `size=content`                                                                                                                                          |
| POST/DELETE         | `/api/media/upload/chunk/init`, `chunk/:id`, `chunk/:id/complete`, `chunk/:id`                                                                                | JWT           | legacy append-only chunk upload (still called for blobs over 8 MiB that are not queued)                                                                                                                                                                              |
| POST/PUT/GET/DELETE | `/api/media/upload/session`, `session/:id/parts/:index`, `session/:id`, `session/:id/complete`, `session/:id`                                                 | JWT           | resumable streamed upload ([streaming upload](media-streaming-upload.md))                                                                                                                                                                                            |
| GET                 | `/api/media/public/:id[.webp\|.png\|.jpg]`                                                                                                                    | none          | a public asset (cached one year). The bare id is the old address; the TRUE name (`<id>.webp`) is what clients emit, same object and headers, a wrong extension is a 301 to the true one ([decision](../decisions/2026-12-18/public-images-carry-their-true-name.md)) |
| GET                 | `/api/media/:id`                                                                                                                                              | JWT           | ciphertext, streamed; one `Range` answers `206`/`416`                                                                                                                                                                                                                |
| POST                | `/api/media/touch`                                                                                                                                            | JWT           | refresh the retention clock of media the device holds locally                                                                                                                                                                                                        |
| POST                | `/api/media/chat-reel/:id/hold`, DELETE `/api/media/chat-reel/:id`                                                                                            | JWT           | place / release the sender's chat hold on a reel ([holds](media-retention.md#reel-files-and-holds))                                                                                                                                                                  |
| DELETE              | `/api/media/:id`                                                                                                                                              | secret        | delete one blob, server-to-server only                                                                                                                                                                                                                               |
| DELETE              | `/api/media/internal/users/:userId`                                                                                                                           | secret        | account erasure ([erased owner](media-reclaim-and-erasure.md#an-erased-owner-registers-nothing-2026-11-24))                                                                                                                                                          |
| GET                 | `/api/media/internal/:id`, `internal/form-file/:id`                                                                                                           | secret        | internal read (never a form file on the first); the form-file read serves nothing else                                                                                                                                                                               |
| POST                | `internal/retention-class`, `retention-changed`, GET `internal/retention`                                                                                     | secret        | class changes and the retention durations ([retention-settings](../retention-settings.md#media-service-holds-the-durations-it-stamps))                                                                                                                               |
| POST/GET            | `internal/reel-claim`, `reel-purge`, `chat-reel-purge`, `own-archive-delete`                                                                                  | secret        | reel and archive lifecycle ([retention](media-retention.md))                                                                                                                                                                                                         |
| POST/GET            | `internal/poster-claim`, `poster-release`, `poster-list`, `calendar-sheet-claim`, `calendar-sheet-release`, `calendar-sheet-list`                             | secret        | the two claim families                                                                                                                                                                                                                                               |
| POST/GET            | `internal/form-file`, `form-file-purge`, `form-file/:id`                                                                                                      | secret        | form files ([retention](media-retention.md#the-form-file-class))                                                                                                                                                                                                     |
| POST                | `internal/public-asset-delete`, `public-asset-reservation`, `owned`, `owned-public`, `reclaim-orphans`; GET `internal/unclassified`, `internal/public-images` | secret        | reclaim and classification ([reclaim](media-reclaim-and-erasure.md))                                                                                                                                                                                                 |
| GET                 | `internal/storage-stats`                                                                                                                                      | secret        | counts and bytes per class for `/admin/storage`                                                                                                                                                                                                                      |
| POST                | `internal/live/:liveId/:name`, `live-purge`, `live-segments-delete`, `live-list`; GET `public/live/:liveId/:name`                                             | secret / none | live segments ([lives](lives.md))                                                                                                                                                                                                                                    |
| GET                 | `/health`                                                                                                                                                     | none          | liveness                                                                                                                                                                                                                                                             |

The two `DELETE` routes by id are not reachable by a client: `DELETE /:id` is called by social-service
(logos, event images, documents, form banners) and `internal/users/:userId` by core-service's erasure
queue, which retries until a 2xx, so that route answers 503 while any delete failed. It carries no JWT
because the account is already being destroyed. Both are declared before the catch-all `:id` route.

### Limits

- **Upload ceiling.** The platform setting `media_max_mb` (default 200, bounds 10 to 1000, edited at
  `/admin/platform`), read per request through social-service's `GET /api/internal/media-limit` relay
  (`media-limit.ts`): a relay failure is a `503`, there is no default and no cache. Sessions enforce it
  per request. `GET /api/media/limits` publishes it; the client compares a plaintext file against
  `maxPlaintextBytes` (the ceiling minus the format's worst-case overhead) and says `maxBytes` to the
  member. When the limit cannot be fetched the client refuses nothing and the server's `413` decides.
- **Request body.** At most 8 MiB from the client (the host WAF drops bodies over 10 MiB); the single
  upload route additionally refuses a larger `Content-Length` before buffering.
- **Daily bounds per member**, counted over a rolling 24 h from durable ledger rows: 2 GB on every
  member upload route together (`MEDIA_MEMBER_DAILY_UPLOAD_BYTES`; refusal `422` with
  `code: member-upload-over-budget` and one `[MEMBER_UPLOAD_BUDGET]` warn), and 500 MB for `chat-reel`
  (`MEDIA_CHAT_REEL_DAILY_BYTES`; refusal `429` with `code: chat-reel-over-budget`).
- **Image decode.** Every decode of a member image (form file, `upload/public`) is bounded to 40 Mpx
  (`boundedSharp`, read from the header).

### Settings

| Variable                                                                                                                                 | Meaning                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `JWT_SECRET` (required)                                                                                                                  | verifies tokens; the erased-owner and ledger keys derive from it; unset refuses the boot                            |
| `INTERNAL_SECRET`                                                                                                                        | the `internal/*` secret                                                                                             |
| `GARAGE_ENDPOINT`, `GARAGE_PORT`, `GARAGE_REGION`, `GARAGE_USE_SSL`, `GARAGE_ACCESS_KEY_ID`, `GARAGE_SECRET_ACCESS_KEY`, `GARAGE_BUCKET` | the media store; `GARAGE_REGION` must match the store's `s3_region`, an absent one is a crash loop                  |
| `GARAGE_LIVE_ENDPOINT`, `GARAGE_LIVE_PORT`, `GARAGE_LIVE_BUCKET`                                                                         | the live segment node (defaults `localhost`, `3900`, `canari-live`)                                                 |
| `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_DATABASE`                                                                        | the estate's Postgres (`auth_db`) holding the index; one missing refuses the boot                                   |
| `TYPEORM_SYNCHRONIZE=1`                                                                                                                  | local estate and CI boot only: the service applies its own `src/migrations` (refused next to `NODE_ENV=production`) |
| `SOCIAL_SERVICE_URL`                                                                                                                     | the relays (ceiling, lives mode)                                                                                    |
| `LIVE_ENABLED`                                                                                                                           | `true` opens the live segment routes, else `404`                                                                    |
| `MEDIA_RETENTION_SWEEP_MS`                                                                                                               | sweep interval (default 1 h), also the session sweep's                                                              |
| `MEDIA_CHAT_REEL_RETENTION_MS`                                                                                                           | the `chat-reel` window override (a bench)                                                                           |
| `MEDIA_PENDING_REEL_TTL_MS`                                                                                                              | unclaimed `reel-pending` life (default 24 h); under 1 h the service refuses to start                                |
| `MEDIA_CHAT_REEL_DAILY_BYTES`, `MEDIA_MEMBER_DAILY_UPLOAD_BYTES`                                                                         | the two daily bounds                                                                                                |
| `MEDIA_UPLOAD_SESSION_*`, `MEDIA_CHUNK_SESSION_MAX_OPEN`, `MEDIA_UPLOAD_PART_BUFFER_BYTES`, `MEDIA_STORE_STALL_MS`                       | session windows and caps ([streaming upload](media-streaming-upload.md#settings))                                   |
| `MEDIA_ORPHAN_RECLAIM_APPLY`                                                                                                             | `1` lets the orphan reconciler delete; else dry run                                                                 |
| `MEDIA_RECLAIM_APPLY`, `MEDIA_CLASSIFY_APPLY`, `MEDIA_DELETE_OUTBOX_APPLY`                                                               | read by social-service: same dry-run-unless-`1` switches ([reclaim](media-reclaim-and-erasure.md))                  |

## Rules in force

- The service never decrypts and never stores a key, because the content key travels only inside the
  end-to-end message.
- A blob's format is declared by its ref, never guessed from its bytes, because a single-block blob is
  raw GCM and a coincidence would decrypt as the wrong thing ([segmented format](media-segmented-format.md)).
- A bearer token with no `exp`, or a refresh token, is refused, because a token naming no expiry must
  not read as one that never expires.
- A `410` means purged (tombstone kept 90 days) and a `404` means never existed or past the tombstone;
  clients treat both as permanent and never retry them, because retrying a purge is a loop.
- The client's upload ceiling is never a built-in number, because an installed app cannot be kept in
  step with the box; only the box answers.
- A refused status that must be final for old apps is a `422` (a `429` is retried by apps that predate
  the code), because the daily member bound must not become a retry storm.
- Every decode of a member image is pixel-bounded, because this process carries every chat medium and an
  out-of-memory kill takes all of them down.
- A `DELETE` route reachable from a client does not exist; nothing in the chat or channel paths deletes
  an ordinary blob (retention does), because a `MediaRef` is copied on forward and the server cannot
  count its citations.
- Public images (group avatars, community images, logos) are uploaded through `upload/public`, because
  the invite card, link preview and SEO head read the unauthenticated `public/:id` route, which refuses
  anything not flagged public; a stored blob is made public only by the upload route that says so
  (the one-off `internal/promote-public` repair was removed 2026-12-23).
- Each test file runs in its own temporary working directory (`jest.temp-cwd.cjs`), because the service
  resolves its runtime directories from `process.cwd()`.

## How to verify

- `cd apps/media-service && bun run test` (unit specs over an in-memory index and a stub store), and
  the boot specs (`test:boot`, a real Postgres) run by CI.
- Logs: `[auth] request refused`, `[MEMBER_UPLOAD_BUDGET]`, `[ERASED_OWNER]`, `[LEDGER]`, `[INDEX]`,
  `[MEDIA_CAP]` (client) and the sweep summary `Purged N expired media object(s) [by class]`.
- `GET /api/media/limits` answers the current ceiling.

## See also

- [Retention, classes, holds](media-retention.md)
- [Reclaiming stored media, the erased owner](media-reclaim-and-erasure.md)
- [State in Postgres and the rolling deploy](media-state-postgres.md)
- [Streaming and resumable upload](media-streaming-upload.md)
- [Segmented format, ranges, streamed download](media-segmented-format.md)
- [Client download, gate and cache](media-client-download.md)
- [Lives (segments)](lives.md), [reels](reels.md), [account erasure](../account-erasure.md),
  [retention settings](../retention-settings.md), [docker](../infrastructure/docker.md)

## Slice 5, the flip built (2026-12-07)

See [the state in Postgres](media-state-postgres.md).

## Moving the state to Postgres (owner, 2026-12-05)

See [the state in Postgres](media-state-postgres.md).

## Where the sections went

Migration files cite sections of this page by their old names and cannot be edited (the ledger checksums the whole file). Each moved:

| Old section                                  | Now in                                       |
| -------------------------------------------- | -------------------------------------------- |
| Moving the state to Postgres, slices 1 to 3b | [state in Postgres](media-state-postgres.md) |
