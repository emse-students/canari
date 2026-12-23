# Lives: the server half

## Purpose

The server half of live video in Canari: the `lives` row and its key, the segment ingest, the manifest viewers poll, the end and
the deletion. A live is segmented HTTP (no transcoding): the broadcaster's client seals 2-second segments under a key it
generates, the server stores them without reading them, viewers poll a manifest and fetch segments. It is not a call (a call is a
room of peers, [call-service](call-service.md)). The client half is [live](../frontend/modules/live.md).

The area is split by subject:

| Page | Subject |
| --- | --- |
| this page | switches, numbers, API, watch rule, key, ingest, end, deletion |
| [lives-viewers](lives-viewers.md) | the segment cache, seats and the cap, count, arrivals |
| [lives-preview](lives-preview.md) | titles, the preview image, the follower push |
| [lives-chat](lives-chat.md) | chat, reactions, mentions |
| [lives-moderation](lives-moderation.md) | the cut, the strike ladder, reports, first-live rules |

## Where it lives

| What | Where |
| --- | --- |
| Row, key, manifest, ingest, sweep | `apps/social-service/src/lives/` (`lives.service.ts`, `lives.controller.ts`, `live-retention.scheduler.ts`, `live.constants.ts`, `live-key-at-rest.ts`, `live-segment-store.ts`) |
| Bytes of segments | `apps/media-service/src/media/live-segments.service.ts`, `live-segment-store.ts` (the `garage-live` node) |
| Switches | `live-enabled.guard.ts`, `lives-mode.ts` (both services), core-service migration `015_platform_config_lives_mode.sql` |
| Nginx segment cache | `infrastructure/local/Dockerfile.frontend` |
| Migrations (social-service) | `091_lives`, `094_live_announced_at`, `097_live_moderation`, `098_live_chat`, `099_live_strikes_and_reported_chat_lines`, `110_live_key_at_rest`, `139`, `140`, `141`, `154`, `156_live_replays`, `194_live_ended_by_its_association` |
| Tables | `lives`, `live_segments`, `live_removed_viewers`, `live_starts`, `live_cuts`, `live_rules_acceptances`, `live_broadcast_withdrawals`, `live_chat_messages`, `live_reaction_bursts`, `live_chat_reported_lines` |

## How it works today

### The two switches

Every `/api/lives` route and the media routes that serve or store segments answer **404 unless BOTH switches are open**, the same
answer whichever is closed (the nginx segment location included: what it caches is media-service's answer).

- **The deploy lock `LIVE_ENABLED`** (`live-enabled.guard.ts`, `isLiveEnabled` in media-service): open only when exactly `true`. It is
  `true` on both estates (a `literal:true` row of `infrastructure/deploy/env-manifest.tsv`, asserted by `deploy-env.test.sh`); the
  compose default stays `false`, so a render that lost the key fails closed.
- **The runtime switch `platform_config.lives_mode`** (`off`/`on`, default `off` on every row, a global admin moves it at
  `/admin/platform`, logged `livesMode off -> on by=<8 chars>`). It is read, never cached, on every request: social-service's
  `LiveEnabledGuard` asks `LIVE_ENABLED` first (a closed estate never reads the database), then `readLivesMode`; media-service has no
  database and asks social-service's internal `GET /api/internal/lives/mode` (`X-Internal-Secret`) on each segment route AFTER its own
  cheap refusals. The relay logs its answer only when it differs from the last one it gave.
- **Fail closed everywhere**: a missing row reads `off` (error), a value outside the two or a failed read is a 500, an unreachable or
  refusing relay is a `503` on media-service.
- A flip to `off` takes effect on the next request: no start, manifest, key, chat, ingest or staff route (cut, hide) answers, and an
  on-air live ends through the 60 s sweep. A segment nginx ALREADY cached stays servable for up to its two minutes. A flip to `on`
  waits out at most the 10 s of a cached refusal. The live sweep, the media purge and `live-list` routes and the report alarm run
  whatever either switch says, so a live started while open is still ended and deleted.
- The client hides what the server would refuse: `GET /api/version` carries `lives: { mode }`; `livesAvailable(serverLivesMode())` is the
  build's `LIVE_ENABLED` AND `on`. What must hold before production opens lives: [live production](../frontend/modules/live-production.md).

### The numbers (one copy each, in `live.constants.ts`, served by `GET /api/lives/limits`)

| Number | Value |
| --- | --- |
| Largest segment | 4 MiB of ciphertext (`LIVE_SEGMENT_MAX_BYTES`) |
| Reconnect window | 60 s without a segment ends the live (`LIVE_RECONNECT_WINDOW_MS`) |
| Longest live | none; a live ends by its broadcaster, by silence, by staff or by erasure, never by a clock |
| Manifest window / retained segments | 10 / 20 (`LIVE_MANIFEST_WINDOW`, `LIVE_RETAINED_SEGMENTS`), trim in batches of 50 |
| Segment rate | `index < 15 + floor(age / 1 s)` (`LIVE_SEGMENT_BURST`, `LIVE_SEGMENT_MIN_DURATION_MS`) |
| Starts | 6 per rolling hour, ONE open at a time (partial unique index) |
| Concurrent ingests per instance | 4 (`LIVE_INGEST_MAX_CONCURRENT`; the pool is 10) |
| Store timeout / reservation age | 30 s / 35 s |
| Title, preview image | 80 characters; 256 KiB sealed, one per 8 s, period 16 s ([viewers](lives-preview.md#titles-and-the-preview-image)) |
| Viewer cap (host, all lives) / seat lease | 24 / 30 s ([viewers](lives-viewers.md#the-viewer-cap)) |
| First-live rules version | 3 (`LIVE_RULES_VERSION`) |
| Cut retention and strike window | 90 days; suspension 30 days from strike 2; withdrawal from 3 cuts |
| Reported chat line kept | until handled, at most 90 days |
| Live report response commitment | 24 h of working time, `Europe/Paris` |

### The API (`/api/lives`, signed-in members)

Refusals are typed: the body's `code` is the discriminator, never the message. Every `410` is
`{ code: 'LIVE_ENDED', endedAt, endReason }` (one constructor, `liveEnded`); `endReason` is `broadcaster`, `association`, `dropped`,
`erased` or `cut` (`max_duration` is still allowed by the database check for rows of the past, and never written).

| Route | Who | Answers |
| --- | --- | --- |
| `GET /limits`, `GET /rules`, `GET /standing` | any member | the numbers; the first-live rules and the caller's acceptance; the caller's own `{cutsOnRecord, suspendedUntil, withdrawnAt}` |
| `GET /` | any member | open lives the caller may watch, newest first, at most 50, takes NO seat, `no-store` ([viewers](lives-preview.md#titles-and-the-preview-image)) |
| `POST /` `{key, associationId?, acceptedRulesVersion?, title?}` | any member | `201` with the live; `400 LIVE_KEY_INVALID` (not 64 lower-case hex), `400 LIVE_TITLE_INVALID`, `400 LIVE_ASSOCIATION_INVALID`, `403 LIVE_MUTED`, `403 LIVE_ASSOCIATION_FORBIDDEN` (no `POST_AS_ASSO`), `403 LIVE_ASSOCIATION_ARCHIVED`, `403 LIVE_RULES_NOT_ACCEPTED`, `403 LIVE_BROADCAST_WITHDRAWN`, `403 LIVE_BROADCAST_SUSPENDED`, `409 LIVE_ALREADY_OPEN`, `429 LIVE_START_RATE`, `503 LIVE_KEY_SEALING_UNAVAILABLE` |
| `PATCH /:id` `{title}`, `PUT /:id/poster` | the broadcaster, on air | title edit; preview image |
| `GET /:id` | who may watch | the live with its key; takes a SEAT; `503 LIVE_FULL`, `LIVE_SEATS_UNAVAILABLE`, `LIVE_KEY_UNAVAILABLE` |
| `GET /:id/manifest?from=` | same | `{liveId, nextIndex, lastSegmentAt, serverNow, segments: [{index, name, bytes}], viewers}`, newest 10, `no-store`, renews the seat; with `chat=1` carries the chat block ([chat](lives-chat.md)) |
| `DELETE /:id/seat` | any member | `204`, gives the caller's seat back now; idempotent |
| `PUT /:id/segments/:index` | the broadcaster | `{index, name, nextIndex}`; `409 LIVE_SEGMENT_OUT_OF_ORDER` / `LIVE_SEGMENT_CONFLICT` / `LIVE_SEGMENT_IN_PROGRESS` / `LIVE_SEGMENT_RESERVATION_LOST`, `413` over 4 MiB, `429 LIVE_SEGMENT_TOO_FAST`, `400 LIVE_SEGMENT_EMPTY`, `503 LIVE_STORE_UNAVAILABLE` / `LIVE_INGEST_BUSY` |
| `POST /:id/end` | whoever speaks for the live: the broadcaster, or a holder of `POST_AS_ASSO` in its association (`endReason: association`, no cut, no strike) | `{id, endedAt, endReason, keepsReplay}`, idempotent while the row exists; after the purge a repeat is `404 LIVE_NOT_FOUND`, read by the client as "ended and deleted" |
| `POST /:id/removed-viewers` `{viewerId}` | whoever speaks for the live | idempotent; `400 LIVE_VIEWER_IS_SELF` / `LIVE_VIEWER_IS_BROADCASTER` |
| `GET/DELETE /:id/replay` | see [live replays](../live-replays.md) | |
| `POST /:id/cut`, `.../broadcasters/...` | content moderators | [moderation](lives-moderation.md) |

### Who may watch: the rule of a post

A live respects spaces like a post. `liveVisibleToUserSql` in `spaces/reader-spaces.ts` states it once from the same fragments as
`postVisibleToUserSql`: the broadcaster; a member's live, a reader sharing at least one space with the broadcaster; a live AS an
association, a reader who sees that association (a member, its rules reaching one of their spaces, or on the watch paths a nominative
read grant). It gates the list, the key and manifest (`assertMayWatch`, `liveVisibleToViewerSql`), and the push audience
(`liveAudienceSql`, the plain predicate: a named reader is never notified).

Answers on the key and manifest: absent, not visible, or blocked with the broadcaster either way is `404 LIVE_NOT_FOUND`, asked BEFORE the
end, so an outsider never reads a `410`; an ended live is `410` to everybody else, the broadcaster included; a removed viewer is `403
LIVE_VIEWER_REMOVED`. A write on another member's live (segment, end, removal) is `404`, never `403`, because a `403` would tell any
account which live ids are real.

A reader who sees an association's live only through a read grant (no per-person switch since 2026-12-23: the chat is withheld, FIXED - lead decision, parked in [open-questions](../open-questions.md#should-a-named-reader-see-the-chat-of-a-grant-only-live-lead-decision-2026-12-23-reversible)) watches it but its chat is withheld
(`liveChatWithheldFromViewerSql`, asked in the same statement as visibility, so every poll answers on one snapshot): `chatWithheld` on
open and `{messages: [], messagesCursor, ..., withheld: true}` on each poll, `403 LIVE_CHAT_WITHHELD` on send, and the client draws no
chat area, no explanation and no toggle. The withheld branch logs nothing per poll.

### The key

The 32-byte key is generated by the broadcaster's client and sent at `POST /api/lives` as 64 hex characters; every member who may watch
reads it through the seated `GET /:id`, the ONLY place it leaves the server. It protects the segments against the store, a cache and anybody
without an account, not against a viewer the broadcaster removed, who already read it. Rotation is not the mechanism: the server refuses a
removed account the key, manifest and listing, and segment names are random uuids chosen at ingest and learned only from the manifest.

### The live key at rest

(`live-key-at-rest.ts`, `common/secret-box.ts`): the row keeps only `"liveKeyCiphertext"` + `"liveKeyVersion"` (AES-256-GCM, fresh IV,
key derived by HKDF from `LIVE_KEY_ENCRYPTION_SECRET` of 32+ characters, AAD `live:<liveId>:v<version>`); its own secret, not the Lydia one. ONE reader
(`openLiveKey`/`openLiveKeyOr503`) serves `GET /:id` and the report check; a failure is a `LiveKeyUnavailableError` with a reason code,
logged at ERROR and answered `503 LIVE_KEY_UNAVAILABLE`, never a null and never a report mismatch. A start with no secret answers `503
LIVE_KEY_SEALING_UNAVAILABLE` before writing. The deploy refuses a missing or short secret (`env-manifest.tsv` required, 32-character floor).
The sweep's step 0 (`sealPlaintextKeys`, every 30 s) seals any row still holding the old plaintext column in one conditional `UPDATE`, and
`openLiveKey` reads that plaintext at WARN until it does; CHECKs `lives_key_one_form` and `lives_key_version` hold. Only version 1 opens today;
rotating the secret in place makes every open live answer 503, so do it with no live on air. social-service still holds the key: the seal
protects against the store and the database's readers, not against social-service, and a database copy taken with the environment opens
everything.

### Ingest and the end are the row's state

`endedAt` and `endReason` are written ONCE together (a CHECK ties them) by whichever comes first: the broadcaster's `end`, the sweep (`dropped`,
when `COALESCE(lastSegmentAt, startedAt)` is 60 s old), the association's end, the account erasure (`erased`), a moderator's cut (`cut`).
`lastSegmentAt` is written by the ingest only; "reconnecting" is the client's to show from `lastSegmentAt` and `serverNow` (the database's clock).

**The ingest is three steps and never holds the row lock across the network**: (1) RESERVE in one short transaction (every check under the row
lock: owner, end, order, repeat, rate; `pendingName`/`pendingSha256`/`pendingAt` committed); (2) STORE with no transaction open; (3) CONFIRM in one
short transaction under the row lock (insert the segment, advance `nextIndex`, add to `storedBytes`, clear the reservation; a failed store clears
it instead). Consequences: only `nextIndex` can be reserved (gapless); a repeat of an index below `nextIndex` is answered from `live_segments.sha256`
(same bytes idempotent); an end waits at most for a reserve or confirm, and a confirm that follows an end records nothing (`410`); the purge reads the
row first and is `kept` while a reservation younger than the TTL stands; a reservation whose ingest died is taken over with a warn. At most 4
ingests store at once per instance (`503 LIVE_INGEST_BUSY` beyond).

**What one broadcaster may store.** A running live keeps only its newest 20 segments: after each confirmed segment `LivesService.trim` selects
`live_segments` rows with `index < nextIndex - 20` (at most 50 a pass), media-service deletes the named objects
(`internal/live-segments-delete`, idempotent), then one transaction deletes the rows and lowers `storedBytes` by exactly their bytes. It runs AFTER
the answer, one per live at a time (`trimInBackground`), and a crash or refusal leaves the rows for the next segment's pass (idempotence is durable
state, not a clock). So a live stores at most 20 x 4 MiB whatever its duration. A retry of a segment more than 20 behind meets a trimmed row (`409
LIVE_SEGMENT_CONFLICT`); a manifest asked `from` an older index answers from the oldest kept. A start by an account ENDS its own open live in the
same transaction (reason `broadcaster`, replay verdict frozen as `end` does, purged after the commit), so a crash or reload does not lock the member
out; two racing starts leave one open live and `409 LIVE_ALREADY_OPEN` for the loser; starts are counted in `live_starts` (the live row is deleted
at its end) and pruned after the hour. At the edge, nginx limits `PUT` to 2 r/s burst 20 per address (`lives_ingest`) and bodies to 5 MB.

### Deletion

At the broadcaster's end the segments and the row are deleted at once unless a viewer still holds a seat; every other end, and any purge that failed
or waited, is finished by `LiveRetentionScheduler` every 30 s. A live started while `live_replays_mode` is `on` keeps its last 3 hours and publishes a
`replay` post instead ([live replays](../live-replays.md)); the rest of this section is the no-replay path (`keepsReplay = false`). Every `[LIVE]` end
line carries `duration=`, `segments=`, `stored=`, `replay=`.

`purgeEnded` decides whether to drain from durable facts, never from `endReason`: a `live_cuts` row or a `DELETED_ACCOUNT` broadcaster releases every
seat and deletes at once; an `endedAt` older than the seat lease (database clock) means every seat has lapsed, Redis is not asked; otherwise the seats
are read and one held keeps the live for at most the lease (a count that cannot be read keeps it too). So an ordinary end's segments outlive it by at
most the lease plus one sweep. The viewer's player gives its seat back on the end's `410`.

The sweep: (1) end every open live past the reconnect window; (2) for every ended live, media-service deletes everything under `live/<liveId>/` and LISTS
the prefix again, and the row is deleted (segments and removed viewers cascade) only when that listing is empty and no delete failed, a `try` per live;
(3) the orphan reaper lists the `live/` folders (`internal/live-list`) and purges and proves empty any folder with no live row behind it (a row-state
rule, not a clock: a folder with no row was written after its purge by a store that outlived its timeout); (4) prune `live_starts` older than the hour,
`live_cuts` past 90 days, and reported chat lines handled or 90 days old, each in its own `try`. Observed by `[LIVE]` and `[LIVE_GC]` lines and the storage
panel's `liveSegmentCount`/`liveSegmentBytes`; a count that does not fall back to zero between lives means the sweep stopped.

### A deleted account

`LIVES_ERASURE_STATEMENTS` (`account-erasure.ts`): a live the account broadcast is ENDED (`erased`) and its broadcaster becomes `[deleted]` in one
statement (an open live never carries the tombstone, the one-open index never sees two); the sweep removes its segments and row. The account's place on
other lives' removed lists, its `live_starts`, chat messages and reaction bursts, the cuts of its lives, its withdrawal row and rules acceptance are
deleted; a cut or withdrawal it MADE as moderator is anonymised; a reported chat line it wrote is anonymised and kept until handled or 90 days. Lock order:
`lives` first, then `live_cuts`.

## Rules in force

- Every write on a live takes its row lock first and none holds it across a network call, because a slow store would otherwise park the pool.
- Termination of a purge is a proof (the prefix listing is empty), never a call that returned, because a failed delete must keep the row.
- A rate is a COUNT of durable rows against the database clock, never a device clock, because retries must not change the rate.
- Moving the lock to `off` closes every route including staff, because one guard keeps the behaviour simple and nothing is left on air to cut.
- A switch that cannot be read is never read as open.
- Another member's live answers `404`, because `403` is an existence oracle.
- The key leaves the server only through the seated `GET /:id`, because the list serves a derived poster key instead.
- `LIVE_RULES_VERSION` is raised whenever the rules text changes, because every member must accept again.
- The erased broadcaster's live is ended and never cut, because every erased account shares `DELETED_ACCOUNT` and a recorded cut would pool them.
- A migration already applied is never edited, because the deploy warns on a changed checksum.

## How to verify

- `lives.integration.spec.ts` (real PostgreSQL: spaces, reservation/lock races, cut, purge, erasure; two applications of each migration, `synchronize` changing
  nothing), `lives.controller.spec.ts`, `live-seats.spec.ts` (real Redis, `SOCIAL_IT_REDIS_URL`), `live.constants.spec.ts`, `live-key-at-rest.spec.ts`,
  media-service `live-segments.service.spec.ts`, `live-segment-store.spec.ts`; `.github/scripts/tests/live-segments-route.test.mjs` (nginx).
- Logs: `[LIVE]`, `[LIVE_GC]` (only when something was done), `[LIVE_KEY]`, `[LIVE_TRIM]`.

## See also

[live (client and plan)](../frontend/modules/live.md) - [live production](../frontend/modules/live-production.md) -
[live replays](../live-replays.md) - [media-service](media-service.md) - [moderation and blocking](../moderation-and-blocking.md) -
[account erasure](../account-erasure.md) - [register of processing](../compliance/register-of-processing.md)

## No seat is taken on a closed live (2026-11-15)

See [viewers and seats](lives-viewers.md).

## Where the sections went

Migration files cite sections of this page by their old names and cannot be edited (the ledger checksums the whole file). Each moved:

| Old section | Now in |
| --- | --- |
| Moderation; Decisions of 2026-10-20; The strike ladder | [moderation](lives-moderation.md) |
| Live chat and floating reactions; Mentions in the live chat | [chat](lives-chat.md) |
| Titles and the preview; the previous poster survives | [preview](lives-preview.md) |
