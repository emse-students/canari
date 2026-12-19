# Lives: titles, preview image and the follower push

## Purpose

What a live shows before anyone is seated (an optional title and a refreshed still of the stream) and who is told when it starts. The seat cap, count and cache are in
[lives-viewers](lives-viewers.md); the row, key and ingest in [lives](lives.md).

## Where it lives

| What | Where |
| --- | --- |
| Title, poster storage | `apps/social-service/src/lives/lives.service.ts`; migrations `140_live_title_and_poster.sql`, `141` |
| Poster key | `apps/social-service/src/lives/live-poster-key.ts`; client `frontend/src/lib/live/livePosterCrypto.ts`, `livePosterView.ts` |
| Follower push | `apps/social-service/src/lives/live-announcer.ts` |
| nginx poster path and zones | `infrastructure/local/Dockerfile.frontend` |

## How it works today

### Titles and the preview image

A live carries an optional title and the feed shows a refreshed still of the stream; the preview takes no seat and adds no per-viewer poll.

- **Title**: `lives."title"` (`varchar(80)`, NULL for none). `parseLiveTitle` is the one rule: absent or `null` is none, a non-string is `400
  LIVE_TITLE_INVALID`, the string is trimmed, blank is none, a control character (a line break included) or more than 80 code points is refused; the
  `lives_title_length` CHECK repeats it. The server sees it in clear (the card, the list and the push show it to people who are not seated); logged by
  length only. `PATCH /:id` takes the row `FOR UPDATE`, refuses a muted account, another member's live (`404`) and an ended one (`410`). Only the
  BROADCASTER edits it, an association's live included. An erasure sets it to NULL.
- **Poster storage**: an object `live/<liveId>/<uuid>` beside the segments, so the end-of-live purge and the orphan reaper cover it. The row names the current
  (`"posterName"`, `"posterAt"`) and the previous (`"posterPreviousName"`, migration 141); the confirm swaps the two names in the SAME `UPDATE` and deletes only
  the poster two rounds back, so every name a list returned before the latest PUT still resolves. A failed delete logs a `warn` naming the object. A poster is
  stored like a segment: `"posterPendingName"`/`"posterPendingAt"` reserve under the row lock, the bytes go outside any transaction, the confirm re-locks and
  either names it, finds the live ended (`410`, object deleted) or finds the reservation taken over (`409 LIVE_POSTER_RESERVATION_LOST`). `purgeEnded` waits
  for a pending poster like a segment in flight. A poster shares the ingest semaphore with segments, so it never adds a fifth concurrent store.
- **One period**: `LIVE_PREVIEW_PERIOD_MS` = 16 s, served as `previewPeriodMs`; the broadcaster sends a poster every 8 segments (the cadence is the durable segment
  index, never a timer), a card on screen re-reads the list once per period, and the server refuses a second poster under `LIVE_POSTER_MIN_INTERVAL_MS` (8 s,
  database clock, `429 LIVE_POSTER_TOO_FAST`). JPEG only, at most 256 KiB sealed.
- **The key without a seat**: `GET /api/lives` serves a DERIVED poster key, `HKDF-SHA256(ikm = live key, salt = the live id's 16 bytes, info =
  "canari-live-poster-v1")`, only when a poster exists, because the seated `GET /:id` is the ONLY place the live key leaves the server. HKDF is one-way and
  the AEAD labels of segment, chat line and poster differ, so a segment or a chat line does not open under it (`livePosterCrypto.test.ts` asserts it; both
  sides pin one test vector). The count for the whole page is one Redis script (`watchingMany`, `COUNT_MANY_LIVE_SEATS_LUA`), `null` per item if Redis does
  not answer. `poster.ageMs` is computed by PostgreSQL. The list is `Cache-Control: no-store` (keys and a per-reader audience). A stored key that does not open
  (`LiveKeyUnavailableError`) leaves that item without a picture and logs `[LIVE_KEY] <liveId>: the key does not open` at error once per live per outage per
  replica (an in-memory de-duplicator, `posterKeyOutages`), once more when it opens, and the purge reports one still open.
- **Reading it**: `/api/media/public/live-poster/<liveId>/<name>` is an nginx mapping onto the same upstream object and the same `live_segments` cache, counted in
  its own zones: `lives_posters` 25 r/s burst 50, `lives_posters_conn` 4 connections, `limit_rate 250000`, all keyed on `$binary_remote_addr`. One address pulls at
  most 8 Mb/s (`LIVE_POSTER_EGRESS_PER_ADDRESS_BPS`); a card reader over its bound gets `429`, a staler picture and never a seated viewer's refusal. Nothing in
  nginx caps posters host-wide (a size and period bound them); `live-segments-route.test.mjs` asserts the per-address product and that the live share plus one
  address's bound fits under the host egress.
- **Cost**: a 480 px JPEG at quality 0.7 seals to about `LIVE_POSTER_TYPICAL_BYTES` (48 KiB), one per 16 s fetched once per new name, so about 24.6 kb/s per card
  on screen and nothing when it is off screen. The card keeps the newest still by NAME in memory (`livePosterView.ts`). A card whose poster meets a `404` (live
  purged) is expected: `fetchLivePoster` declares `not-found` expected and `liveRefusal` logs it at debug.
- Migration `140_live_title_and_poster.sql` adds the five columns and three CHECKs (`NOT VALID`, then validated, `lock_timeout` 5 s). Its header comment is
  stale on purpose (an applied migration is never edited): the poster is sealed under the derived key and read through `live-poster`, not the segment path.

### The push to followers

`LiveAnnouncer` (`live-announcer.ts`) sends "X est en live".

- **When**: at the first STORED segment, not at `POST /api/lives`, so an abandoned start never rings anyone. **Once per live**: segment 0's confirm stamps
  `lives."announcedAt"` (migration 094) in the same transaction, `WHERE "announcedAt" IS NULL`, and the push follows the commit. Stamp before send: a crash
  between loses one announcement, the other order could repeat it. A failing announcement never fails the segment, and it is started, not awaited
  (`announcementsSettled()` resolves when they have; awaited at shutdown and by the spec).
- **Once per association per 6 hours**: the same claim transaction takes `associations."lastLiveAnnouncedAt"` (migration 139) by a conditional `UPDATE ...
  RETURNING` (`LIVE_ASSOCIATION_ANNOUNCE_INTERVAL_HOURS` = 6); without the slot the live is stamped and not pushed, one log line. An archived association takes no
  slot. Segment 0's confirm locks the association (`FOR NO KEY UPDATE`) BEFORE the live (the erasure's order), so they never deadlock. A member's live has no
  such limit.
- **Only an open live is announced**: the live and its audience are read from ONE `REPEATABLE READ` snapshot; if the end committed first it logs `not
  announced: ended before its announcement was read` and pushes nothing (never decided by how far the purge got).
- **Who**: `liveAudienceSql`: one visibility predicate (`liveVisibleToUserSql`) over two candidate sets. A member's live: the ACCEPTED `user_follows` of the
  broadcaster. An association's live: every account, so everyone its rules or membership reach is told (`announceRecipientsSql(false)`); minus the broadcaster,
  minus anyone not visible to, minus either side of a block with the broadcaster, minus a removed viewer. Read grants never notify.
- **The name**: the association's name or `PostNotificationsService.resolveDisplayName`; a member with no name is NOT announced (warn) rather than titled with
  the 64-hex id; a failed lookup is a different warn carrying the cause. The claim is committed either way.
- **Bells and levels**: `live_started` is in `BELL_PUSH_KINDS` as a LIVE (`account_bells`: withheld at `none`, pushed at `lives` and default); the `contentKey`
  `social_live_started` is filed under the reader's `posts` category in chat-delivery (`push-category.ts`).
- **Pipeline**: `PostNotificationsService.pushNotice` shares `fanOutPush` with `createNotifications` but writes NO `post_notifications` row (a live is deleted
  at its end, a bell row would be a dead link).
- **Language**: composed on the device from `contentKey` (`notif_social_live_started_*` on Android, `notif.social.live_started.*` on iOS app and NSE); the body is
  the live's TITLE when it has one (`contentArg`); the server's French `title`/`body` ride along for older builds. Pinned by `push-content.spec.ts`,
  `nativeStrings.test.ts`.
- **Payload**: `{ type: 'social', liveId, associationId?, deepLink: 'fr.emse.canari://live/<liveId>', contentKey, actorName, contentArg, iconUserId or iconMediaId }`.
  `appRouteForDeepLink` (`deepLinkRoutes.ts`) owns the `live` host; `tauri.conf.json` and the Android manifest declare it (`deepLinkHostsDeclared.test.ts`).
- **Switch**: nothing is sent unless `LIVE_ENABLED` is `true` (the announcer checks it itself).
- Observed by `[LIVE_ANNOUNCE] <liveId> by <broadcaster> kind=member or association followers=<n> titled=<true or false>`; `followers=` keeps its name because
  `tools/cross-client-harness/srvlog.mjs` reads the line.

## Rules in force

- The live key leaves only through the seated `GET /:id`, because the list serves a derived poster key that opens the picture and nothing else.
- One preview period serves both ends, because the broadcaster's cadence and the card's re-read must agree for no still to be fetched twice.
- Idempotence of the announcement is a durable stamp, never a timer, because a clock deciding "already sent" repeats or loses a push.
- Only an open live is announced, decided by one snapshot read, because how far a purge got is not a fact about the end.
- A member with no name to show is not announced, because a 64-hex id is not a name.

## How to verify

`livePosterCrypto.test.ts`, `lives.integration.spec.ts` (poster rotation, announcement claim, snapshot), `live-segments-route.test.mjs` (poster zones), `push-content.spec.ts`,
`nativeStrings.test.ts`, `deepLinkHostsDeclared.test.ts`. Logs: `[LIVE_KEY]`, `[LIVE_ANNOUNCE]`.

## See also

[lives](lives.md) - [lives-viewers](lives-viewers.md) - [lives-chat](lives-chat.md) - [lives-moderation](lives-moderation.md) - [engagement](../engagement.md)
