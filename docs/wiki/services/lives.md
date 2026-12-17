# Lives - the server half (WP-L2, WP-L3, WP-L4, WP-L6, WP-L7's push, WP-L8's moderation)

The server half of the live chantier planned on [live](../frontend/modules/live.md): the `lives` row
and its key (WP-L2), the segment ingest, the manifest viewers poll and the deletion at the end
(WP-L3), the segments served from Canari's nginx cache and the host's viewer cap (WP-L4, built
2026-10-19), and the push to the broadcaster's followers when a live goes on air (WP-L7's server
half, [below](#the-push-to-the-followers-wp-l7-server-half), 2026-10-19), and the live chat and
floating reactions ([WP-L6](#live-chat-and-floating-reactions-wp-l6), 2026-10-19, draft). The moderation of a live - a report, a staff
cut, the first-live rules - is WP-L8's server half ([below](#moderation-wp-l8-server-half), 2026-10-19), and the strike ladder and the reported chat line are WP-L8b's ([below](#the-strike-ladder-wp-l8b), 2026-10-21). WP-L2 and WP-L3 were built 2026-10-18 on the plan's RECOMMENDATIONS, which the user said to take ("take the
decisions"): architecture **C** (segmented HTTP, no transcoding), key design **Q4**, durable end
**Q5**, retention **Q10**. The client (WP-L5) is built, and **since the production flip of
2026-10-30 the deploy lock is open on both estates**: production serves lives from the stable that
carries it, whenever `platform_config.lives_mode` says `on` (below).

Code: `apps/social-service/src/lives/` (row, key, manifest, ingest, sweep, `live-seats.ts`,
`live-announcer.ts`, `live-chat.service.ts`, `live-chat.controller.ts`, `live-report-age.scheduler.ts`), migrations `091_lives.sql`,
`094_live_announced_at.sql`, `097_live_moderation.sql`, `098_live_chat.sql` and
`099_live_strikes_and_reported_chat_lines.sql`,
`apps/media-service/src/media/live-segments.service.ts` (the bytes), the runtime kill switch
(`lives-mode.ts` in both services, core-service's `015_platform_config_lives_mode.sql`), and the `live_segments` cache in
`infrastructure/local/Dockerfile.frontend` (Canari's nginx).

## The two switches: `LIVE_ENABLED` and `lives_mode`

Every `/api/lives` route and the two media routes that serve or store segments answer **404 unless
BOTH switches are open** - the nginx segment location included, since what it caches is
media-service's answer (a 404, kept 10 s). The answer is the same whichever switch is closed.

**The deploy lock, `LIVE_ENABLED`** (`live-enabled.guard.ts`, `isLiveEnabled` in media-service):
open only when exactly `true`. **The literal `true` on both estates since the production flip
(owner, 2026-10-30)** - a `literal:true` row of `infrastructure/deploy/env-manifest.tsv` that
`render-env.sh` writes into each estate's `.env` and both services read (the compose default stays
`false`, so a render that lost the key fails closed); asserted on the rendered files by
`deploy-env.test.sh`. Until then it was computed per estate, `true` on dev and `false` on production.
The local compose defaults it to `true`. Moving it takes a deploy, which is why the runtime switch
below is what closes lives now.

**Turning lives on in production, as it was done.** One pull request moved both deploy-time locks
(this variable and the client's `LIVE_ENABLED` in `features.ts`) and the camera and microphone
purpose strings; the release that carries it opens the routes the moment it deploys, so **what decides
whether production members see lives is `lives_mode` at that moment** - `on` in production, and
kept on by the owner's decision of 2026-10-30, so lives open discreetly with the `1.5.2` stable. The gates, the readings and
the order are on [live-production](../frontend/modules/live-production.md), the only copy.

**The runtime kill switch, `platform_config.lives_mode`** (owner, 2026-10-21: lives get a switch
the server holds BEFORE they open in production, exactly like calls - once the client lock is in a
store binary, closing lives again would otherwise take a stable store release). `off` / `on`,
core-service migration `015_platform_config_lives_mode.sql`, **default `off` on every row, dev's
included** (the dev seed writes `on`). A global admin moves it at `/admin/platform`
(`PATCH /api/users/admin/platform`, `GlobalAdminGuard`, a `warn` line `livesMode off -> on by=<8
chars>`). Read, never cached, on every request:

- social-service: `LiveEnabledGuard` asks `LIVE_ENABLED` first (a closed estate never reads the
  database), then `readLivesMode` (`lives/lives-mode.ts`, one primary-key read of `auth_db`'s
  one-row table, as chat-delivery reads `calls_mode`). Both live controllers sit behind that guard.
- media-service has no database: each segment route asks social-service's internal
  `GET /api/internal/lives/mode` (`InternalLivesModeController`, `X-Internal-Secret`; `fetchLivesMode`
  in `media/lives-mode.ts`) AFTER its own cheap refusals (the secret, the canonical path), so a
  caller refused anyway never costs the hop. No cache on media-service's side: nginx's
  `live_segments` cache already makes it one hop per segment per cache miss.

**FAIL CLOSED everywhere.** A missing row reads `off` (logged at `error`); a value outside the two
throws (500), as does a failed read; an unreachable or refusing relay is a 503 on media-service. A
switch that cannot be read is never read as open.

**What a flip to `off` does, and its one bound.** From the next request: no live starts, no
manifest, no key, no chat, no ingest - an on-air broadcaster's next segment is a 404 (its own end
route too), and the live is ended by the sweep after 60 s without a segment. **A segment nginx ALREADY cached stays servable for up to its two minutes**
(`proxy_cache_valid 200 2m`) to a caller holding its URL: ciphertext under a key no new viewer can be
handed, learned only from a manifest that now answers 404. A flip to `on` waits out at most the
10 s of a cached refusal on a segment URL fetched while closed. **The staff routes close with it**
(cut, withdrawal, chat hide sit behind the same guard): a live on air at the flip ends through the
60 s sweep, but staff cannot cut it until lives reopen. Intended, as the simplest consistent
behaviour - one guard, nothing live answers while closed, and nothing is left on air to cut - and
open to revisiting if a closed estate ever needs a staff path.

**The client hides what the server would refuse.** `GET /api/version` carries `lives: { mode }`;
the client's `livesAvailable(serverLivesMode())` (`utils/livesAvailability.ts`) is the build's
`LIVE_ENABLED` AND `on`, and gates the live card, the viewer and the composer's Live chip
([live](../frontend/modules/live.md)). Absent or unknown reads `off`.

Three things run whatever either switch says, on purpose: the live sweep and the media purge and
live-list routes, so a live started while the switches were open is still ended and deleted after
they close. What must be true before lives open in production, and in what order:
[live-production](../frontend/modules/live-production.md).

**The relay log (2026-11-23).** media-service asks `GET /api/internal/lives/mode` on every live segment, so social-service logs the answer only when it differs from the last one it gave (the first answer of a process counts), never per request.

## The numbers, and where each is the ONE copy

| Number | Value | Lives in | Clients read it from |
| --- | --- | --- | --- |
| Largest segment | 4 MiB of ciphertext | `LIVE_SEGMENT_MAX_BYTES`, `lives/live.constants.ts` (and the store's own refusal in media-service) | `GET /api/lives/limits` |
| Reconnect window (Q5) | 60 s without a segment ends the live | `LIVE_RECONNECT_WINDOW_MS`, same file | same route |
| Longest live (L4) | **NONE (owner, 2026-10-31).** A live ends by its broadcaster, by 60 s without a segment, by staff or by an erasure - never by a clock. `maxDurationMs` is no longer served and no shim stands in for it: lives are OFF in production until `1.5.4`, the first build that does not read it (a `1.5.1`-`1.5.3` sheet would print `NaN minutes` against the new answer, see [live-production](../frontend/modules/live-production.md)) | - | - |
| Manifest window | 10 segments | `LIVE_MANIFEST_WINDOW`, same file | same route |
| Stored bytes per live | **No total budget (owner, 2026-10-31); a running live keeps its newest `LIVE_RETAINED_SEGMENTS` = 20 segments only** (trim, [below](#what-one-broadcaster-may-store)): at most 20 x 4 MiB = 80 MiB whatever its duration. `lives."storedBytes"` counts the retained bytes | `LIVE_RETAINED_SEGMENTS`, `LIVE_TRIM_BATCH`, same file | `byteBudget` is no longer served |
| Segment rate | segment `index` accepted only while `index < 15 + floor(age / 1 s)` | `LIVE_SEGMENT_BURST`, `LIVE_SEGMENT_MIN_DURATION_MS` | same route |
| Starts per account | 6 in a rolling hour; ONE open at a time (the partial unique index) | `LIVE_STARTS_PER_HOUR`, `LIVE_START_WINDOW_MS` | same route (`startsPerHour`) |
| Ingests storing at once, per instance | 4 (the database pool is 10), a preview image counted with the segments | `LIVE_INGEST_MAX_CONCURRENT` | - |
| A live's title (owner, 2026-11-07) | optional, 1-80 characters (code points), one line | `LIVE_TITLE_MAX_CHARS` (and the `lives_title_length` CHECK) | same route (`titleMaxChars`) |
| A preview image | at most 256 KiB sealed (about 48 KiB typical), at most one per 8 s (database clock) | `LIVE_POSTER_MAX_BYTES`, `LIVE_POSTER_MIN_INTERVAL_MS`, `LIVE_POSTER_TYPICAL_BYTES` | same route (`posterMaxBytes`) |
| The preview period: the broadcaster sends one still per period (8 segments), a card on screen re-reads the list once per period | 16 s | `LIVE_PREVIEW_PERIOD_MS` | same route (`previewPeriodMs`) |
| The preview's egress per ADDRESS (its own nginx zones, apart from the segments; no host-wide cap, [why](#what-the-preview-costs)) | 8 Mb/s (4 connections x 250 kB/s) | `LIVE_POSTER_EGRESS_PER_ADDRESS_BPS` | - (nginx, asserted by `live-segments-route.test.mjs`) |
| Store timeout / reservation age | 30 s / 35 s | `LIVE_STORE_TIMEOUT_MS`, `LIVE_RESERVATION_TTL_MS` | - |
| Viewer cap of the HOST, all lives together (**the user wants NO cap, 2026-10-20; the cap stays until the [plan](../frontend/modules/live.md#uncapped-audience---the-plan-2026-10-20) is measured; no VISIBLE ceiling, 2026-10-21: [live-scaling](../frontend/modules/live-scaling.md)**) | 24 = floor(90 Mb/s `LIVE_HOST_EGRESS_BPS` x 0.8 `LIVE_EGRESS_SHARE` / 3 Mb/s `LIVE_VIEWER_BITRATE_BPS`) | `LIVE_VIEWER_CAP`, same file | same route (`viewerCap`) |
| Seat lease | 30 s after the last key read or manifest poll | `LIVE_SEAT_LEASE_MS` | same route (`seatLeaseMs`) |
| First-live rules version (L11) | **3** (raised 2026-11-19, WP-R6: the sheet and the terms name the replay, [live-replays](../live-replays.md); 2 on 2026-10-21: the posts' publication rules) | `LIVE_RULES_VERSION` | same route (`rulesVersion`), and `GET /api/lives/rules` |
| How long a staff cut is kept, and the strike window | **90 days** (decided 2026-10-20) - the ladder counts the cuts still on record | `LIVE_CUT_RETENTION_MS`, `LIVE_STRIKE_WINDOW_MS` (the same value) | same route (`strikeWindowMs`) |
| A suspension of broadcasting | 30 days from the cut that set it (strike 2 and later) | `LIVE_SUSPENSION_FROM_STRIKE`, `LIVE_SUSPENSION_MS` | same route (`suspensionMs`) |
| A withdrawal may be taken from | 3 cuts on record | `LIVE_WITHDRAWAL_FROM_CUTS` | - |
| Longest a reported chat line is kept | 90 days from `keptAt`, or the report handled, whichever is first | `LIVE_CHAT_REPORT_MAX_KEEP_MS` | - |
| Response commitment to a live report | 24 h of WORKING time (Monday to Friday, `Europe/Paris`) - past it, the [hourly alarm](#the-24-h-alarm-on-the-live-report-queue-wp-l8b-item-e) is an `error` | `LIVE_REPORT_RESPONSE_WORKING_MS`, `LIVE_REPORT_WORKING_ZONE` | - |

**Read against the WP-L1 bench on dev (2026-10-19,
[live](../frontend/modules/live.md#wp-l1---measured-2026-10-19)), every bound held with no change:**
0 refusals in ~2 200 segments (the only `409`s came after an index the bench itself gave up on, during a background test). An Android broadcaster sends 3.1 Mb/s for a 2.5 Mb/s target (0.83 of
the 3.75 Mb/s the budget allows over an hour), an iPhone 2.3 Mb/s; the largest 2 s segment was
1.58 MB (two merged fragments), under the 4 MiB bound (a 4 s segment reached 3.1 MB the same way - one more reason for 2 s); 2 s segments sit well inside the one-per-second
floor, and 1 s segments (1.03 s p50 apart) drew no `429`; a broadcaster that stopped was ended 77 s after
its last segment (the 60 s window plus the sweep).

## The API contract (`/api/lives`, signed-in members, social-service)

Refusals are typed: the body's `code` is the discriminator, never the message.

| Route | Who | Answers |
| --- | --- | --- |
| `GET /api/lives/limits` | any member | the numbers above |
| `GET /api/lives` | any member | the open lives the caller may watch ([the rule of a post](#who-may-watch-the-rule-of-a-post)), newest first, at most 50, **takes NO seat**. Each item: `{ id, broadcasterId, associationId, startedAt, title, viewers, poster, posterKey }` - `viewers` the seat count (null when Redis does not answer), `poster` `{ name, ageMs }` or null (its bytes at `/api/media/public/live-poster/<id>/<name>`), and `posterKey` - a key DERIVED from the live key that opens the poster and nothing else, never the live key - served ONLY with a poster ([titles and the preview](#titles-and-the-preview-image-owner-2026-11-07)). `Cache-Control: no-store` |
| `PATCH /api/lives/:id` `{ title }` | the broadcaster, on air | `{ id, title }`. `400 LIVE_TITLE_INVALID` (with `maxChars`; also a missing field), `403 LIVE_MUTED`, `404 LIVE_NOT_FOUND` (another member's live too), `410 LIVE_ENDED` |
| `PUT /api/lives/:id/poster` raw `application/octet-stream` | the broadcaster, on air | `{ name, posterAt }`. `413 LIVE_POSTER_TOO_LARGE` (over 256 KiB), `400 LIVE_POSTER_EMPTY`, `429 LIVE_POSTER_TOO_FAST` (under 8 s since the last), `409 LIVE_POSTER_IN_PROGRESS` / `LIVE_POSTER_RESERVATION_LOST`, `503 LIVE_STORE_UNAVAILABLE`, `503 LIVE_INGEST_BUSY`, `410 LIVE_ENDED` |
| `GET /api/lives/rules` | any member | `{ version, acceptedVersion, acceptedAt }`: the first-live rules the caller must have accepted, and what they did accept ([moderation](#moderation-wp-l8-server-half)) |
| `GET /api/lives/standing` | any member | the CALLER's own `{ cutsOnRecord, suspendedUntil, withdrawnAt }` ([the ladder](#the-strike-ladder-wp-l8b)), so the pre-live screen can say why a start would be refused before it is pressed |
| `POST /api/lives` `{ key, associationId?, acceptedRulesVersion?, title? }` | any member (L1) | `201` the live with its key and title. `400 LIVE_KEY_INVALID` (not 64 lower-case hex), `400 LIVE_TITLE_INVALID` (with `maxChars`, checked before anything is written), `400 LIVE_ASSOCIATION_INVALID`, `403 LIVE_MUTED`, `403 LIVE_ASSOCIATION_FORBIDDEN` (no `POST_AS_ASSO` there), `403 LIVE_ASSOCIATION_ARCHIVED` (the association is archived: it no longer acts, and its live would ring its whole former audience - review of #3119), `403 LIVE_RULES_NOT_ACCEPTED` (with `rulesVersion`), `403 LIVE_BROADCAST_WITHDRAWN`, `403 LIVE_BROADCAST_SUSPENDED` (with `suspendedUntil`), `409 LIVE_ALREADY_OPEN`, `429 LIVE_START_RATE` (6 starts in the hour), `503 LIVE_KEY_SEALING_UNAVAILABLE` (no secret to seal the key: nothing written, [the key at rest](#the-live-key-at-rest)) |
| `GET /api/lives/:id` | a member who may watch | `{ id, broadcasterId, associationId, startedAt, lastSegmentAt, nextIndex, key }`, `no-store`. Takes a SEAT ([below](#the-viewer-cap-wp-l4)): `503 LIVE_FULL` (with `viewerCap`) past the cap, `503 LIVE_SEATS_UNAVAILABLE` when the seat count does not answer, `503 LIVE_KEY_UNAVAILABLE` when the stored key does not open ([the key at rest](#the-live-key-at-rest)) |
| `GET /api/lives/:id/manifest?from=<index>` | same | `{ liveId, nextIndex, lastSegmentAt, serverNow, segments: [{ index, name, bytes }], viewers }` - the newest 10, or from `from` on; `viewers` is [how many watch](#the-viewer-count-2026-10-21), a number and never a name; `no-store` (the live edge: the shortest cache is none, and the answer is per viewer); renews the seat, same two 503s |
| `DELETE /api/lives/:id/seat` | any member | `204`: the caller's seat on that live goes back to the cap now. Idempotent, no watch check (a viewer may always give back what it holds); `503 LIVE_SEATS_UNAVAILABLE` |
| `PUT /api/lives/:id/segments/:index` raw `application/octet-stream` | the broadcaster | `{ index, name, nextIndex }`. `409 LIVE_SEGMENT_OUT_OF_ORDER` (with `nextIndex`), `409 LIVE_SEGMENT_CONFLICT` (a stored index sent with other bytes), `409 LIVE_SEGMENT_IN_PROGRESS` (that index is still storing: retry, the repeat then answers), `409 LIVE_SEGMENT_RESERVATION_LOST` (its reservation was taken over as abandoned), `413` over 4 MiB, `429 LIVE_SEGMENT_TOO_FAST`, `429` from nginx (no `code`), `400 LIVE_SEGMENT_EMPTY`, `503 LIVE_STORE_UNAVAILABLE` (nothing recorded, the index released), `503 LIVE_INGEST_BUSY` |
| `POST /api/lives/:id/end` | whoever speaks for the live: the broadcaster, or a holder of `POST_AS_ASSO` in its association (`endReason` then `association`, no cut, no strike - [moderation-authority](../moderation-authority.md#lives-their-chat-cuts-and-replays), L2) | `{ id, endedAt, endReason, keepsReplay }` (`keepsReplay`: the replay verdict, decided on the database clock from what was received and written into the row by this end - **on an ENDED row the column `lives."keepsReplay"` means the final verdict**: written by every end (this route and the sweep's `endDue` by the 30 s rule, a cut and an erasure `false`), read as is by a repeated end and by the publication - [live-replays](../live-replays.md#the-end-texts-say-the-servers-verdict)), idempotent while the row exists; once the end's purge deleted it, a repeat is `404 LIVE_NOT_FOUND`, which the client reads as "ended and deleted" - nothing keeps a deleted live's end to answer with (no replay, L3) |
| `POST /api/lives/:id/removed-viewers` `{ viewerId }` | whoever speaks for the live (the broadcaster, or a holder of its association) | `{ liveId, viewerId }`, idempotent; `400 LIVE_VIEWER_IS_SELF`, `400 LIVE_VIEWER_IS_BROADCASTER` |
| `POST /api/lives/:id/cut` `{ reason, details? }` | a content moderator (`isContentModerator`) | `{ liveId, broadcasterId, reason, cutAt, endReason, newlyCut, priorCuts, strike, consequence, standing }`, idempotent ([the ladder](#the-strike-ladder-wp-l8b)). `403 LIVE_CUT_FORBIDDEN` (asked before the live is read), `400 LIVE_CUT_REASON_INVALID` (`spam`/`harassment`/`inappropriate`/`other`), `400 LIVE_CUT_DETAILS_INVALID` (over 500 characters), `404 LIVE_NOT_FOUND` ([moderation](#moderation-wp-l8-server-half)) |
| `POST /api/lives/broadcasters/:userId/withdrawal` `{ reason, details? }` | a content moderator | `{ userId, reason, withdrawnAt, newlyWithdrawn, cutsOnRecord }`, idempotent. `403 LIVE_WITHDRAWAL_FORBIDDEN` (asked first), `400 LIVE_ACCOUNT_INVALID`, the cut's two `400`s, `409 LIVE_WITHDRAWAL_NOT_DUE` (with `cutsOnRecord`, `required: 3`) |
| `DELETE /api/lives/broadcasters/:userId/withdrawal` | a content moderator | `{ userId, lifted }`, idempotent; `403 LIVE_WITHDRAWAL_FORBIDDEN`, `400 LIVE_ACCOUNT_INVALID`. A real lift (`lifted: true`) writes the member's `live_reinstated` notice and push ([below](#the-three-pushes-a-broadcaster-gets-wp-l8b)) |
| `GET /api/lives/broadcasters/withdrawn` | a content moderator | the accounts whose right is withdrawn, newest first (at most 500 read), each `{ userId, displayName, cutsOnRecord, suspendedUntil, withdrawnAt, withdrawalDue, withdrawalReason }`, **narrowed to the people the caller may act on** (`moderatedUserIds`: all for a platform admin, the people of its own spaces for a BDE holder, none for an institution holder) so the list never offers a lift the server would refuse. Reads `live_broadcast_withdrawals`, never a report. `no-store`; `403 LIVE_WITHDRAWAL_FORBIDDEN` |
| `GET /api/lives/broadcasters/:userId/standing` | a content moderator, in scope | the same row for ONE account, with no report in between; `403 LIVE_WITHDRAWAL_FORBIDDEN`, `403 MODERATION_OUT_OF_SCOPE` (the withdrawal's own door and scope), `404 LIVE_BROADCASTER_NOT_FOUND` (an id that is no account: never a clean standing). `no-store` |

**Every `410` is `{ code: 'LIVE_ENDED', endedAt, endReason }`** (one constructor, `liveEnded`): `endReason` is `broadcaster`, `dropped`, `erased` or `cut` (`max_duration` is no longer written: no live has a longest duration, and the database check still allows it for rows of the past), and a screen branches on it, never on a message.

### Who may watch: the rule of a post

**A live respects spaces like a post** (decided by the lead on review, 2026-10-19 - a safe default,
reversible; it narrows L2's "the whole network"). `liveVisibleToUserSql` in
`spaces/reader-spaces.ts` states it ONCE, built from the same fragments as `postVisibleToUserSql`:
the broadcaster; a member's live, a reader sharing at least one space with the broadcaster; a live AS
an association, a reader who sees that association (a member, its rules reaching one of their spaces,
or - on the watch paths only - a nominative read grant). A live has no republication, the one
disjunct of the post rule it lacks. An admin is a reader like any other, as when browsing posts.

It gates the four paths together: `GET /api/lives` (the list), the key and the manifest
(`assertMayWatch`, `liveVisibleToViewerSql`, read grants counted as on every post READ path), and the
push's audience (`liveAudienceSql`, the PLAIN predicate - a named reader is never notified for their
perimeter, as for a post's announcement). Pinned on a real PostgreSQL by `lives.integration.spec.ts`
(a follower with no shared space, a follower sharing one, an association reached by its rules or its
membership, a read grant that watches without a push).

**The answers** (the key and the manifest, the same rule): absent, NOT VISIBLE to the viewer, or a
block between the viewer and the broadcaster in either direction, is `404 LIVE_NOT_FOUND` (invisible,
as the feed hides a post it does not show) - asked BEFORE the end, so an outsider never reads a `410`
that would say a live existed; an ended live is `410 LIVE_ENDED` to everybody else, the broadcaster
included; a viewer the broadcaster removed is `403 LIVE_VIEWER_REMOVED`. **A write on another
member's live** (a segment, the end, a removal) **is `404 LIVE_NOT_FOUND`**, the answer to a live that
does not exist - a `403` there would tell any signed-in account which live ids are real (review,
2026-10-19).

**A named reader watches; the chat is the switch's (owner, 2026-11-04).** A reader who sees an
association's live ONLY through a read grant, with "voit les commentaires" off, watches it - the
video, the viewer count, the floating reactions - but its chat is WITHHELD:
`liveChatWithheldFromViewerSql`, the lives' half of the ONE definition of "withheld" the comments
also use (`withheldFromGrantOnlyReaderSql`, [profiles-and-access](../profiles-and-access.md#nominative-read-grants-as-built-wp-c-2026-10-08)).
`assertMayWatch` asks it IN ITS OWN STATEMENT, beside the visibility, so the open (`chatWithheld` on
`GET /api/lives/:id`) and every manifest poll answer it on one snapshot: the poll's chat block is then
`{ messages: [], messagesCursor: <newest seq>, reactions, reactionsCursor, withheld: true }` and no
message row is read; `POST .../messages` is `403 LIVE_CHAT_WITHHELD` (`LivesService.mayChat`; a
403 and not a 404, because the live is visible to them and a 404 tells the client it is gone); a
line's report is the `404 LIVE_NOT_FOUND` of a hidden line. A switch flipped in the read-access grid
holds from the NEXT poll on, both ways, with no reopen: the poll is the stream, and every poll asks
the predicate again - no cache, no timer. A chat line notifies nobody, so there is no notification to
withhold. Proof: `lives.integration.spec.ts`, "a named reader and the chat of an association live".

**The live follows the comments rule EXACTLY on the reader's side (lead decision, 2026-11-04,
applying the owner's "same rule as comments")**: no dead control and nothing hinting at a hidden
discussion. While the chat is withheld the viewer draws NO chat area, no line explaining why, and no
chat show/hide toggle (`LiveViewer.svelte`, `chatWithheld`); the video, the viewer count and the
reaction bar stay. **What the withheld block still says, accepted**: its `messagesCursor` is the
live's newest seq, so a reader of the raw API learns how many chat events (lines and hides) there
were - an activity count, never a line, an author or a text; the client does not even keep it. **Not
logged per poll**: the withheld branch of the chat read runs once a second per viewer and the server
keeps no state to log a transition only, so it writes nothing; the 403 of a send is logged. **One
case is not asserted**: a BDE `MODERATE` holder whose moderating scope holds the live but who
reaches it ONLY through a grant would get `viewerModerates` and a withheld chat - so no line to
moderate. Nobody is known to be in that position (a BDE moderator is a student of the spaces they
govern, so reaches the live natively); it is named here, not tested.

**A segment is read WITHOUT A TOKEN**, `GET /api/media/public/live/<liveId>/<name>`, by the `name`
the manifest gives, and it is answered by Canari's own nginx from the second viewer on (below).

## Serving a segment from the nginx cache (WP-L4)

Built 2026-10-19. **The plan's C9 model**: a segment is ciphertext under the live key, readable by
anyone holding the URL and decryptable only by a holder of the key from the row; the URL is two
uuids, the second chosen at random by the server at ingest and learned only from the manifest. So
what protects a live is the KEY and the MANIFEST, both served by social-service under the watch rule ([the rule of a post](#who-may-watch-the-rule-of-a-post): spaces respected, so an outsider never learns a name) -
not the segment fetch. That is what lets the fetch be the SAME request for every viewer, and
a same request is one a cache answers.

| Where | What it does |
| --- | --- |
| media-service `GET /media/public/live/:liveId/:name` | streams the object `live/<liveId>/<name>` from the live segment store (the `garage-live` node, bucket `canari-live`, since slice 4 of the media-service gap; NOT the backed-up Garage since live replays WP-R3: never backed up, [live-replays](../live-replays.md#wp-r3-as-built-the-segments-outside-the-backup)); no token, `LIVE_ENABLED` checked, no Cache-Control of its own. **Answers the CANONICAL path only** (`LiveSegmentsService.isCanonicalSegmentPath`: both uuids lower case, the raw path exactly `/api/media/public/live/<liveId>/<name>`, no trailing slash, no query, no percent-encoding) and 404s anything else before the store is asked - Express 5 matches any case and a trailing slash, and `/api/media/PUBLIC/live/...` reaches the route through the authenticated `/api/media` location. Replaces the JWT route `GET /media/live/...` of WP-L3, which no client ever called |
| nginx `proxy_cache_path ... keys_zone=live_segments` | http level: 512 MB, `inactive=2m`, written in place (`use_temp_path=off`) |
| nginx `location ^~ /api/media/public/live/` | **owns the whole prefix**: `^~` stops the regex search, so nothing under it can fall into `/api/media/public/` (no cache, no limit) or the `~* \.mjs$` location. Inside, ONE nested regex `"^/api/media/public/live/<uuid>/<uuid>\z"` (lower case, and `\z`, never `$`: see below) is the cached location below; everything else under the prefix is a JSON `404` from the guard itself, before any upstream |

**The rules of that location, each one a line whose loss turns the cache off silently**
(`.github/scripts/tests/live-segments-route.test.mjs` asserts every one):

- `proxy_buffering on` IN the location - it is off server-wide, and nginx never caches an
  unbuffered response.
- `proxy_cache_key $uri` and `proxy_pass http://$target_media_service$uri`: a query string is neither
  in the key nor forwarded, so `?x=<random>` cannot bust the cache of an unauthenticated route.
- `proxy_cache_lock on` (10 s): viewers arriving together wait for the FIRST fetch instead of each
  reaching media-service.
- The cookie, `Authorization`, `Origin`, `Range` and `If-Range` are cleared, and the four trust
  headers reset: the upstream request is the same for every viewer. A range is answered by nginx
  from the cached whole (`206`) **because of `proxy_force_ranges on`**: media-service sends no
  `Accept-Ranges`, and without it nginx answers every `Range` with the whole `200` (the first
  version of this page claimed the `206` without it; the stub it was read against was an nginx, which
  sends `Accept-Ranges` itself). Re-read with a stub sending the real route's headers only
  (`Content-Type`, `Content-Length`): `Range: bytes=0-99` -> `206`, `Content-Range: bytes 0-99/3000000`.
- **The regex ends in `\z`, not `$`** (second review of #2105): PCRE's `$` also matches BEFORE A
  FINAL NEWLINE, and `$uri` is decoded, so `<name>%0A` matched the cached location and
  `proxy_pass ...$uri` wrote a raw LF into the upstream request line. Bun refused it with a 400, which
  nginx does not cache - so every such request reached media-service's socket. With `\z` it is the
  guard's 404. In the Dockerfile's `printf` body it is written `\\z`; the generated
  `/etc/nginx/conf.d/default.conf` was read back from the built image and holds `\z`. `%0D%0A` was
  refused either way; `%00` is nginx's own `400` before any location.
- `proxy_cache_valid 200 2m` / `404 10s` with `inactive=2m`: a cached segment stays on this disk
  **until two minutes after it was last fetched** (`inactive`), and is served for at most two minutes
  after it was cached (`proxy_cache_valid`) - so the ciphertext of an ended live is gone here at most
  two minutes after its last viewer fetched it, never later. A miss (absent, or the switch off) costs
  one upstream call per 10 s per URL.
- Upstream `Cache-Control`, `Expires`, `Set-Cookie`, `Vary` are ignored for the cache and hidden from
  the client; the ONE policy the client sees is **`private, max-age=120`**: **`private` so no shared
  cache between here and the viewer (the host proxy, a CDN on a legacy name) keeps a segment**, and
  two minutes - this cache's own bound - so the viewer's HTTP cache does not keep the ciphertext of a
  live for an hour after it ended (register C16, C19). A player reads a segment once, inside the
  manifest window, so nothing longer is needed. Until the review of #2105 it was `max-age=3600,
  immutable`: `immutable` is true of the bytes, but it told the device to keep them.
- CORS as nginx's own API errors: the three WebView origins (`$api_error_cors_origin`),
  credentials allowed, `Vary: Origin`; the web app is same-origin. The CSP and the two security
  headers are restated (`add_header` replaces the inherited set). The app's CSP already allows it:
  `connect-src 'self'` on the web; on Tauri the WebView's `connect-src` names every backend a
  store build may bake ([cloudflare-edge](../infrastructure/cloudflare-edge.md#no-script-runs-unless-the-policy-names-it-2026-10-22)).
- `limit_except GET` (HEAD included), and `lives_segments`: 30 r/s burst 60 per client address,
  answering the JSON `@api_error_429`. 30 r/s is the whole cap below fetching a segment a second
  from ONE campus address.
- **The BYTES per address, because `limit_req` counts requests** (30 r/s of 4 MiB segments is ~1 Gb/s
  from one address): `limit_conn lives_segments_conn 24` - THE VIEWER CAP, so a full audience behind
  ONE campus address, each with a fetch in flight, is never refused - and `limit_rate 750000`
  (bytes/s, so 6 Mb/s per fetch, twice a viewer's 3 Mb/s: a 3 s segment arrives in 1.5 s and a player
  can catch up). **THE TRADE-OFF, stated:** both cannot fit the live share of the uplink
  (`LIVE_HOST_EGRESS_BPS` x `LIVE_EGRESS_SHARE` = 72 Mb/s): 24 fetches at 2x need 144 Mb/s, and 24 at
  1x leave a player no room to catch up. Honest viewers are not throttled, so **one address is bounded
  at 24 x 6 Mb/s = 144 Mb/s - twice the live share and above the measured link: a COARSE protection**
  (against ~1 Gb/s unbounded), not the uplink budget, which is the seat cap for an honest client. The
  first version sized `limit_conn` at 12, the AVERAGE in flight (24 viewers x half the time), and a
  full audience behind one address got 429s at every peak (second review: 20 parallel -> 12 x 200).
  `live-segments-route.test.mjs` asserts `limit_conn` = the cap, `limit_rate` >= 2 x the bitrate and
  the product <= twice the share, from `live.constants.ts`. **A refusal logs at `warn`**
  (`limit_conn_log_level`, `limit_req_log_level`): it is the limit doing its job, not an `[error]`.
  nginx grants each response one second of head start, so a single short fetch runs a little above
  the rate (3 MB in ~3 s instead of 4); a long one converges on it.
- `X-Canari-Cache: HIT|MISS` on every answer, and the access log shows `urt=- ust=-` on a hit.

**Read on a running container, 2026-10-19** (the image built from this Dockerfile, a stub nginx
standing in for media-service on a Docker network): a 1 MiB segment fetched three times with a
different `?bust=` each time - `MISS`, `HIT`, `HIT`, and ONE request in the upstream's log, without
its query; 20 concurrent fetches of a fresh 3 MB segment - 20 x `200`, ONE upstream request; a range
`206` from the cache; an absent name twice - one upstream request; an upper-case name and a
`/live/x` - 404 without the cache; `POST` - 403; a foreign `Origin` - no `Access-Control-Allow-Origin`;
the stub's `Set-Cookie`, `Cache-Control: no-store` and its own CORS header never reached the client.
**Not read: against the real media-service and Garage, through the host proxy, on a phone.**

**Re-read after the review of #2105, 2026-10-19, same rig** (the final image, a 3 MB stub segment):
the canonical path `200` `MISS` then `HIT`, `Cache-Control: private, max-age=120`; `?x=1` and
`//` (normalised) `HIT`; an upper-case live id, an upper-case name, a trailing slash, `/<name>/x`,
`/live/x` and `/live/` - a JSON `404` from the `^~` guard, none of them in the upstream's log;
`POST` `403`; 30 parallel fetches from one address - 12 x `200` at ~750 000 B/s each, 18 x the JSON
`429`; **ONE upstream request for all of it.** Before the fix the same spellings reached
`/api/media/public/`, and the test's location simulator reproduces that on the old config (every
probe answered by `location /api/media/public/` or `~* \.mjs$`).

**Re-read after the SECOND review of #2105, 2026-10-19, on the real `nginx/1.30.6` image** (a Bun stub
sending the real route's header set, no `Accept-Ranges`): canonical `200`; `%0A`, `%0A` + `x`,
`%0D%0A` and a trailing `/` - `404`; `%00` - nginx's `400`; `Range: bytes=0-99` - `206` from the
cache; 24 parallel fetches from one address - 24 x `200`; 30 parallel - 24 x `200`, 6 x `429`, each
refusal ONE `[warn]` line and no `[error]`; **one upstream request for everything.**

**The gate RUNS nginx's location selection, it does not grep for the fix.**
`live-segments-route.test.mjs` parses the `server` block into its location tree and applies
`ngx_http_core_find_location`'s order (exact, longest prefix, `^~` stops the regexes, nested
locations before the level's regexes, regexes in file order) to a set of spellings: the canonical
path must land in the cached location, every other one under the prefix in the `^~` guard. The
location regex is matched with PCRE's `$` semantics (end, or before a final newline), so the `%0A`
probes fail on a `$`-anchored location - checked by mutation.

**What the cache saves, and what it does not.** It saves media-service, Garage and the database
(which the segment route never touched anyway): one store read per segment per two minutes, whatever
the audience. **It does not save a byte of the uplink** - nginx still sends one copy per viewer,
which is what the cap below is for.

## The viewer cap (WP-L4)

**THE OWNER'S STANDING WISH (2026-10-20, restated 2026-10-21): NO VISIBLE AUDIENCE CEILING FOR A
LIVE - "the technique must follow".** The cap of 24 below is a TEMPORARY TECHNICAL BOUND (the host's
uplink, as measured), never a product rule. The "live complet" screen is not a product feature: it
exists only until the cap goes ([the plan](../frontend/modules/live.md#uncapped-audience---the-plan-2026-10-20)),
and nothing may be built on it or around it (no waiting list, no "full" badge, no messaging that
treats a ceiling as intended). Lifting the cap is a separate design.

L8 asked for no cap; the plan's answer was "a cap set by the host's uplink, to be MEASURED". The
measurement exists ([realtime-media-feasibility](../infrastructure/realtime-media-feasibility.md)
section 4 and 2a: ~90-107 Mb/s out of production on 443, two separate hours, one outside client),
and so does the per-viewer cost ([bench readings](../device-readings-calls-live-2026-10-18.md): the
Chrome/Android encoder averages 2.89-3.06 Mb/s against a 2.5 Mb/s target, Safari 1.45). So:

```
cap = floor(LIVE_HOST_EGRESS_BPS x LIVE_EGRESS_SHARE / LIVE_VIEWER_BITRATE_BPS)
    = floor(90 Mb/s x 0.8 / 3 Mb/s) = 24 viewers, across EVERY live at once
```

The floor of the measured range, a fifth left to everything else on the link (production's own
traffic, dev, Le Cercle, the co-tenant sites), and the heavier of the two encoders. All three are
constants in `live.constants.ts`, served by `/limits`; **the figure to replace first is the egress,
by the DSI's answer (Q3) or a campus-side measurement** - campus viewers may not cross the border at
all, and nobody has measured that path.

**How a seat works** (`lives/live-seats.ts`):

- ONE Redis sorted set per estate, `live:seats`; a member is `<liveId>:<viewerId>`, its score the
  Redis clock of its last renewal. One set for all lives, because they share one link.
- The key read (`GET /:id`) TAKES a seat and every manifest poll RENEWS it, in ONE Lua script: sweep
  the seats older than the lease, then grant if the viewer already holds one or the count is under
  the cap. The check and the write cannot interleave across instances (a rolling deploy runs two),
  and the clock is Redis's own (`TIME`), so no instance's clock is compared with another's. Proven
  against a real Redis: 40 simultaneous takes at a cap of 5 grant exactly 5
  (`live-seats.spec.ts`, gated on `SOCIAL_IT_REDIS_URL`, run in CI by `test-social-integration`
  since 2026-10-21 - [cicd](../cicd.md)).
- The seat is taken AFTER the watch rule, so a blocked, removed or ended answer is never masked as
  "full"; the broadcaster takes none. The rule is a read, so the take itself
  [refuses a closed live and a removed viewer](#no-seat-is-taken-on-a-closed-live-2026-11-15).
- **Given back by a proof first**: `DELETE /api/lives/:id/seat` when the viewer leaves, the
  broadcaster's removal of a viewer frees that viewer's seat at once (`bar`), and **a live CUT or
  ERASED frees all of its seats** (`close`, one Lua script over the set, called by `purgeEnded`). An
  ORDINARY end (broadcaster, silence) keeps them: they are what its purge
  [waits for](#deletion-at-the-end-plus-a-sweep-q10-l3), and each viewer gives its own back on the
  end's `410` (or lets it lapse within the lease - no renewal is possible after the end).
  The member's live id is LOWER-CASED (`seatMember`): the take is keyed by the row's id, while a
  leave or a removal carries the id as the URL spelled it, which `ParseUUIDPipe` accepts in upper
  case - and a release naming another member would free nothing.
- **A seat is per ACCOUNT, not per device - a choice.** The request carries no device id, and an
  account is what a removal or a block names. So one device leaving (`DELETE .../seat`) frees the
  seat of an account watching on two; the other device takes it again at its next manifest poll, or
  is told `LIVE_FULL` if somebody took it meanwhile. Two devices of one account cost two copies of
  the uplink for one seat, which the cap does not count. **The 30 s lease is only the
  bound on a viewer that could not say it left** (a crash, a lost network). If it were wrong too
  short, a watching viewer would lose its seat - so it is ten polls long; too long, a departed
  viewer would hold a seat that long, which costs a refusal and never a byte. The set itself expires
  with the lease once nobody renews it.

**The refusal is typed, never prose** - the client's "live complet" screen reads the code:

| Answer | Means | The client shows |
| --- | --- | --- |
| `503 { code: 'LIVE_FULL', viewerCap }` | every seat is held | "live complet", and may retry later; `viewerCap` is the number to name |
| `503 { code: 'LIVE_SEATS_UNAVAILABLE' }` | Redis did not answer (an `error` line) | a failure to retry - **never** "complet": Redis down refuses rather than seats everybody, because an uncounted audience is the overrun the cap prevents |
| `503 { code: 'LIVE_KEY_UNAVAILABLE' }` | the stored key does not open ([the key at rest](#the-live-key-at-rest), an ERROR line naming the reason) | a failure to retry (`unavailable`), never "complet" and never terminal |
| `503 { code: 'LIVE_KEY_SEALING_UNAVAILABLE' }` | on a START: no secret to seal the key with, nothing written | a failure to retry (`unavailable`) |

**THE CAP HOLDS FOR AN HONEST CLIENT ONLY.** A seat is taken by the key read and the manifest poll;
the segment fetch is unauthenticated and checks no seat (that is what lets nginx cache it). So a
client that kept a live's key and polls nothing can go on fetching segment names it already learned,
and a second account can share a manifest with a client that has no seat. **What protects the
CONTENT is the key and the manifest**, both behind the watch rule; **what protects the UPLINK from a
dishonest client is nginx's per-address bound above** (24 fetches x 6 Mb/s, coarse), not the seat
count.

**For the client (WP-L5), four things this server half decides:**

- **Fetch a segment with a plain `fetch` and no custom header.** The location allows `GET`/`HEAD`
  only, so a CORS PREFLIGHT (`OPTIONS`, which any custom header or a non-simple content type
  triggers from a WebView origin) is answered `403` and the fetch fails as a CORS error. A
  credentialed fetch is allowed (the three WebView origins, `Allow-Credentials: true`) but not
  needed.
- **`LIVE_FULL` is a `503`**, and a 503 is what intermediaries and HTTP stacks may retry on their
  own. The client must read the CODE, show "live complet", and back off - never treat the status
  alone as a transient failure to hammer.
- **A Redis outage stops playback for EVERY viewer**: the key read and every manifest poll answer
  `503 LIVE_SEATS_UNAVAILABLE` within a second (social-service's Redis `commandTimeout`), so open lives freeze
  until Redis answers. That is the deliberate fail-closed cost of the cap (an uncounted audience is
  the overrun it prevents), not a defect to route around.
- **A `429` on a segment fetch is nginx's per-address bound** (more than 24 fetches at once, or past
  30 r/s burst 60, from one address). It is a JSON `{ statusCode: 429 }` with the CORS headers, never
  a transport failure. The client keeps ONE segment fetch in flight per player, retries the same
  segment after a short backoff (it is still in the manifest window), and never fans out parallel
  retries - a burst of retries is exactly what the limit counts.

**The connection budget, and why nothing is raised.** The host proxy is the DSI's: a host-wide
proxy connection budget set by the DSI and shared by EVERY site on the host (two per proxied
connection; [realtime-media-feasibility](../infrastructure/realtime-media-feasibility.md) section 5),
and raising it is their file and their decision. Canari keeps its share under a quarter of it. A seated viewer holds at most four: its app
connection (HTTP/2, the API calls ride it too), its WebSocket and that socket's upstream leg (both
held by every signed-in member already), and one segment fetch in flight (short: the host buffers it).
**24 x 4 = 96, well inside that quarter** - the cap is set by bandwidth long before
connections. Our own nginx keeps the image default (`worker_connections` is not set in
`Dockerfile.frontend`), and the edge's 4 096 is untouched, as are its `pid /var/run/nginx.pid` and
`listen 80`, which its healthcheck reads (#2099). `live-segments-route.test.mjs` fails if the cap
times four ever passes a quarter of the budget.

**WAF.** The host runs CrowdSec inside its nginx. Up to 24 viewers behind one campus address
polling a manifest and fetching a segment every few seconds is ~10-20 requests a second from that
address, which a crawl scenario could read as abuse. **Unknown, and a question for the DSI before
the first public live** (not a change: a question).

### No seat is taken on a closed live (2026-11-15)

An end, a cut, an erasure and a viewer's removal are written in PostgreSQL, and the seats live in
Redis. The watch rule is a read: until 2026-11-15 one of those writes could commit, and free the
seats, between a viewer's check and its take. The seat taken then belonged to a live that was over
(or to a removed viewer) and counted against the host's cap until its 30 s lease lapsed. A clock
was deciding a count.

**The fact is now where the decision is made.** PostgreSQL stays the truth; Redis carries three
sets derived from it, beside the seats and in their slot (`live-seats.ts`):

| Set | Holds | Written by |
| --- | --- | --- |
| `{live:seats}:open` | the lives a seat may be taken on | the broadcaster's side: the start, and every segment while its reservation stands |
| `{live:seats}:closed` | the lives that ended and are not purged yet | every end, through `purgeEnded` |
| `{live:seats}:barred` | `<liveId>:<viewerId>` for each removed viewer | a removal; and the open, from the database |

- **The take refuses in the evaluation that grants.** `TAKE_SEAT_LUA` answers `{2}` when the live
  is not in `open` and `{3}` when the viewer is barred, and writes nothing for either: no seat
  exists even for an instant, so a refused take can never push another viewer over the cap.
- **An end closes first.** `purgeEnded`, which every end reaches after its commit, begins with
  `CLOSE_LIVE_LUA`: the live goes into `closed`, then out of `open`, its bars go, and - for a cut, an
  erasure or a row-less folder - its seats, all in one script. An ordinary end keeps the seats: they
  are what the drain waits for. The script is idempotent and every sweep sends it again.
- **A removal bars first.** `BAR_VIEWER_LUA` writes the bar, then frees the seat, in one script.
- **An open cannot undo a close, and cannot follow a purge.** `OPEN_LIVE_LUA` refuses a live found
  in `closed`. So the broadcaster's write needs no lock and no transaction around Redis: a segment
  that read the live open and then lost to an end reopens nothing, whatever order the two reach
  Redis in. The ingest sends it between the reservation and the confirm, beside the store and
  awaited before the reservation is given up: while a reservation stands the purge keeps the row,
  and with it the tombstone. It never fails a segment. Its cost is one indexed read of the live's
  removals and one Redis write per segment, run beside the store: the ingest slot is held longer
  only when Redis answers slower than the store, and a Redis that does not answer lengthens every
  segment (and a start) by up to the command timeout and its retries.

**Redis says THAT it refused; the row says why.** On `{2}` or `{3}` the service asks the watch rule
again, which throws the typed refusal: `410`, `403`, `404`. If the row still allows the viewer, the
live is open and Redis does not know it: `503 LIVE_SEATS_UNAVAILABLE` - never "full". The FIRST
such refusal of a live is logged as an error; the ones after it, every poll of every viewer until
a segment lands, are counted, and the first seat granted again says how many.

**A Redis that lost its data seats nobody, then heals by the broadcaster.** Absence refuses: an
unknown live is never admitted, because that would be the uncounted seat the cap exists to prevent.
The broadcaster's next segment (the client cuts one every two seconds) sends the open again, with
the removals re-read from `live_removed_viewers`, and viewers are seated from their next poll. A
live whose broadcaster has stalled stays closed to new viewers until a segment lands or the silence
sweep ends it. An eviction of one of the three sets is the same state as a wipe; none of them has
an expiry.

**Two builds side by side, across the 2026-11-15 boundary.** A build older than 2026-11-15 writes
none of the three sets. While the instances are being replaced, a live whose start and segments all
reached an old instance is refused (`503`) to the viewers a new instance serves, until one of its
segments reaches a new instance; the bound is the duration of the rolling replace, plus one segment.
Every later build writes the sets, so two later versions side by side agree: the window exists only
when a deployment crosses THIS boundary. That is the first deployment that ships the sets - and
again a rollback to the older build followed by its re-deployment, each crossing with the same
bound. A rollback ignores the sets and takes seats as before. What it leaves behind is harmless and
is not all cleaned: a live started on the new build and ended and purged by the old one keeps its
`open` entry (and bars) for good, since the old build closes and forgets nothing; nobody is seated
on it, the watch rule refusing a live whose row is gone before any take is asked.

**The tombstone's lifetime is the ended row's.** `closed` is forgotten when the purge deletes the
row (`FORGET_LIVE_LUA`, which also takes the live out of `open` and `barred`), because from then on
the watch rule refuses the live in PostgreSQL (`404`, or the cut's `410`) before any take is asked.
No entry of the three sets expires on a timer.

**What is not closed.**

1. A take whose check passed before an end and which reaches Redis BEFORE that end's close is
   seated, as a poll a moment earlier would have been. The close follows the commit at once for a
   broadcaster's end and a cut; for an end the sweep writes (silence, the hour) and for an erasure
   it comes with the sweep's next pass, 30 s at most. A cut's or an erasure's close then frees that
   seat; an ordinary end's purge waits for it like any other, for at most the lease.
2. An open can follow a purge only if its reservation was abandoned first: the request stalled past
   `LIVE_RESERVATION_TTL_MS` (35 s) between its reservation and its Redis write, and the live ended
   and was purged meanwhile. It then leaves an `open` entry (and bars) nobody removes, for a live
   whose row is gone - so nobody is seated on it, the watch rule refusing first.
3. When a close or a bar fails (Redis not answering), a warning says so and the old behaviour is
   what is left: a late seat lasts its lease. When the FORGET fails, the row is already deleted
   and nothing sends it again: the live's tombstone stays, one entry, read by nobody.
4. `CLOSE_LIVE_LUA` and `FORGET_LIVE_LUA` read the barred set whole; it holds the viewers removed
   from the lives now open, which nothing caps.
5. The START's open follows its commit with no reservation standing. A live ended AND purged
   inside that one Redis round trip (an account erasure, in practice) would be opened after its
   forget, leaving the same entry as item 2, as harmless.
6. The outage counts (`unknownToRedis`, and `barredWithoutRow` of item 7) are per instance: the purge reports and forgets them on
   the instance that runs it, and another instance keeps one number per such live until it stops.
7. A bar outlives its row in ONE case, and it is WANTED BEHAVIOUR, not a defect. No route lifts a
   removal; the only delete of a `live_removed_viewers` row while its live is open is the removed
   VIEWER's own account erasure. If that person completes the erasure, signs in again (the same
   id, the OIDC subject) and comes back to the same live before it ends, PostgreSQL allows them
   and Redis still bars them: `503 LIVE_SEATS_UNAVAILABLE` for that person on that live until it
   closes. The broadcaster removed that person from that live, and the removal holds for it. The
   line `Redis bars a viewer the row allows` is nevertheless logged at ERROR, once per live PER INSTANCE (then
   counted, the count said at the purge): the service cannot tell this case from a bar a defect
   wrote - the row that would say so is the one the erasure deleted, and social-service keeps no
   record of an erasure - so the level is not lowered on an inference.

**Proven.** Against a real Redis (`live-seats.spec.ts`): an unknown live and a wiped one refuse and
write nothing; after a close no take is granted, renewal included; an open after the close reopens
nothing; a bar frees the seat, survives a reopen and goes with the close; a forget takes one live
out of the three sets and no other. On PostgreSQL (`lives.integration.spec.ts`, "a take that lands
after an end, a removal, or a loss of Redis"): a request is stalled between its check and its take
while a cut, an ordinary end or a removal runs to completion, and is then refused `410` or `403`
with no seat; with the ingest's open stalled, the reservation still stands once the store has
answered and the ingest has not, on a stored segment and on a store that failed; a late reopen of an ended
live is refused; a purged live reopened late seats nobody because the take is never asked; a wipe
refuses with `503` until the next segment, which also restores the bar.

## The viewer count (2026-10-21)

**The owner's decision (2026-10-21): the viewers of a live see HOW MANY watch it, like Instagram,
and so does its broadcaster.** The number is EXACT, not rounded - confirmed by the owner
2026-10-21 ([below](#exact-not-rounded---confirmed-by-the-owner-2026-10-21)). Before it, nobody saw a number and the broadcaster had no list
either: no route answers viewer ids (the broadcaster learns an account id only from a chat line's
author, which is how a removal names one). ~~That stays true - **a COUNT, never an identity and never a
list, to anybody: the broadcaster, a viewer, staff.**~~ **REVERSED ON 2026-11-07 for ARRIVALS, by the
owner** ([below](#arrival-lines-owner-2026-11-07)): the count itself is still a count, and no route
lists who is watching at a given moment, but an arrival is now named in the chat.

**A viewer is a SEAT** - an account holding one on this live (above): taken by the key read, renewed
by every manifest poll, gone on `DELETE .../seat`, a removal, the live's end, or 30 s without a poll.
So the count is accounts, not devices (a seat is the account's), the broadcaster is never counted (it
takes none), and the caller is counted in its own answer. **A blocked account is counted**: a block
between the broadcaster and a member keeps that member from watching (no seat, so not counted), but a
block between two VIEWERS hides neither from the other's count - the same stance as online presence,
which a block does not hide either (register C18, [moderation-and-blocking](../moderation-and-blocking.md#what-a-block-does-not-do)).
A number names nobody, so there is nothing for a block to withhold. **No second tracker and no new state**: the
count is read from the seats, in Redis, by the scripts of `live-seats.ts`:

- **a viewer's poll**: `TAKE_SEAT_LUA` answers `{1, seated, watching}`, `watching` counted in the
  SAME script as the grant, after the sweep - so it never disagrees with the cap, and a lapsed seat is
  gone from it before it is counted (`ZCARD` of the live's own set, see below);
- **the broadcaster's poll** (its chat loop, `chat=1`, the one request it already makes):
  `COUNT_LIVE_SEATS_LUA`, read-only, one `ZCOUNT` of the live's own set over the seats renewed within
  the lease on Redis's clock - exactly the ones the next sweep keeps. Its KEY read (`GET /:id`, on a return from the background) shows no
  count and runs none (`viewerCount` is asked by the manifest only).

**The members are read INSIDE the script** and only a number leaves Redis, so no viewer's id reaches
social-service for this, let alone a response. `lives.integration.spec.ts` asserts that neither a
viewer's nor the broadcaster's manifest carries another viewer's id; `live-seats.spec.ts` proves the
count against a real Redis (two lives, a renewal not counted twice, a leave, a lapsed lease, a
refusal carrying no count).

**It rides the poll both sides already make** - the manifest, at the pace the server tells
(`pollAfterMs`, [below](#the-poll-interval-the-server-tells-2026-12-17)); no new loop, no new route.
**ONE SET PER LIVE (2026-12-17, live-scaling F1).** Every seat is written twice by the same script:
into `live:seats`, the host's set that keeps the cap (`ZCARD`, O(1)), and into the live's OWN set
`{live:seats}:live:<liveId>` (`liveSeatsKey`), same member and score, which carries a `PEXPIRE` of one
lease. A live's count is `ZCARD` (take) or `ZCOUNT` over the lease (reads) of ITS set, O(log n): the
walk of every seat of the estate per poll (N viewers x S seats a second) is gone. The release, the bar
and the releasing close remove the member from both sets, the close deletes the live's set, the purge's
forget deletes it as well; a lapsed seat leaves the host's set at the next take of ANY live and the
live's set at the next take of THAT live, and the read-only counts never see it either way (they count
within the lease). `live-seats.spec.ts` proves the two sets stay in step against a real Redis.
During a rolling deploy (one lease) an old replica writes only the host's set, so displayed counts are off for that window; the end's purge counts with `COUNT_LIVE_SEATS_PURGE_LUA` (the larger of both views) and a releasing close walks the host's set by prefix, so neither frees or deletes anything under an old replica's viewers ([decision](../decisions/2026-12-17/lives-poll-interval-and-seat-sets.md)).

### The poll interval the server tells (2026-12-17)

The manifest carries `pollAfterMs` (`livePollAfterMs`, a pure function of the viewer count,
`LIVE_POLL_TIERS`): 1 s up to 100 viewers, 2 s up to 300, 3 s above. The client waits that long
(clamped to 0.5-5 s, `liveManifestPoll.ts`) and gives the number to its buffer policy, whose target
grows with the poll; a server that sends none (an installed 1.8.6 app talking to a newer server, or a
new app to an older one) leaves the 1 s default, so no installed client changes behaviour. The chat and
the reactions ride the poll, so above 100 viewers they arrive up to 2-3 s later: a reversible choice (the
table is one constant), taken for the cost curve and not measured - the first many-viewer run re-reads it
([live-scaling](../frontend/modules/live-scaling.md#4-the-follow-ups-this-design-writes-and-does-not-build)).
A broadcaster's own chat loop follows the same field.

**If the count does not answer.** A viewer's take fails closed as it always did (`503
LIVE_SEATS_UNAVAILABLE`; no count is ever made up). The broadcaster's read is its CHAT poll too, which
a display number must not take down: `watching` answers `null`, logged as an `error` (`[LIVE_SEAT]
... the viewer count did not answer`), and the screen shows no number. Every viewer's poll is failing
on the same outage at that moment, so the line is not alone.

### Exact, not rounded - confirmed by the owner 2026-10-21

**EXACT, CONFIRMED BY THE OWNER 2026-10-21.** The implementer proposed it from the "like Instagram"
reference, and the owner accepted it on being asked. The reasoning, kept so it is not re-opened: the
plan had proposed a rounded count for viewers. With at most 24 seats an exact small number can tell someone who already suspects it that a
particular person just arrived (the count went from 3 to 4 when a friend said "I'm opening it"). Rounding
was weighed and refused: at this size any bucket wide enough to hide one arrival (say 1-5, 6-10)
makes the number useless as "how many are here", and it only moves the tell to the bucket's edge. The
count carries no identity, the chat already shows its writers' names to the same audience, and an
arrival is otherwise invisible. So "like Instagram" was taken literally: the exact number, to the
broadcaster and the viewers alike, with no asymmetry between them.

## Arrival lines (owner, 2026-11-07)

**The decision, and the rule it reverses.** The owner decided on 2026-11-07 that "X a rejoint" lines are
VISIBLE TO EVERY VIEWER, rate-limited (decision 12 of the owner's list of that day,
`docs/wiki/decisions/owner-decisions-of-2026-11-07.md`), answering knowing it shows everyone who
joined. It deliberately reverses "a count, never an identity" for ARRIVALS ([above](#the-viewer-count-2026-10-21)),
and the reasoning of [exact, not rounded](#exact-not-rounded---confirmed-by-the-owner-2026-10-21) ("an
arrival is otherwise invisible") no longer holds: an arrival is now the one thing shown. What stays:
no route answers the list of who watches NOW, and the count is unchanged.

**What is recorded, where.** Redis, no table, no migration: per live, a set of who arrived
(`live:{<id>}:arrived`, the dedupe), a counter and a log of the newest 100 (`live:{<id>}:arrivalseq`,
`live:{<id>}:arrivals`) - the live id is a HASH TAG, so on a cluster the three keys of one script share
a slot; on the single node run today the braces are ordinary characters, no cost. `NOTE_ARRIVAL_LUA` is
ONE script: `SADD` is the dedupe, so a seat that lapsed and was taken again, or a flapping network,
announces nobody twice; the counter orders the log. Every key expires 6 h after its last take (every
take, fresh or not, refreshes the TTL - proven through the real `RedisService`), and `purgeEnded`
deletes them with the live (an account erasure leaves an id in them only for the live's life - the
register, C19).

**Who is announced, and to whom.** The note is written by `LivesService.takeSeat`, the one place a seat
is taken, AFTER the watch rule - so a removed, blocked or hidden-from viewer never reaches it:
- a reader the chat is WITHHELD from (a named reader, owner 2026-11-04) is NEVER noted, and is served no
  arrival fields on their own poll either - they take no part in the chat, so nobody is told they are
  here and they are shown none;
- a PLATFORM ADMIN who opens a reported review-cohort live passes the watch rule through the cohort
  exception (`adminSeesCohort`) but is NOT in the live's audience: the watch statement also selects
  the same visibility WITHOUT that exception (`inAudience`), and only an in-audience viewer is
  noted - so the admin is announced to nobody across the cohort wall;
- the BROADCASTER takes no seat and is never announced; a reader is never shown their own arrival;
- at READ (`LivesService.readArrivals`, per reader): an account blocked in EITHER direction
  (`blockedUserIdsFor`) is dropped, and so is a viewer the broadcaster removed (`live_removed_viewers`),
  whenever the removal came - a removal after the arrival hides the line from later polls.

**The rate rule is a count, never a clock.** A poll names at most `LIVE_ARRIVALS_PER_POLL` (3) arrivals
and folds the rest of what it read into `arrivalsMore` (the client's "et N autres ont rejoint"); the
cursor (`arrivalsAfter` / `arrivalsCursor`) passes EVERYTHING read, filtered or folded, so nothing is
served twice. One poll reads at most 50 (above the viewer cap). A first poll (no cursor) reads only the
log's top: **a joiner is told no history.**

**How it rides.** The manifest poll's `chat` block, next to the messages, behind the same `chat=1`:
`arrivals: [{ userId, seq }]`, `arrivalsMore`, `arrivalsCursor`. NOT SEALED, unlike a chat line: the
message is sealed by the author's client because the server cannot read what a client wrote, but an
arrival is observed by the server itself, which holds the live key anyway; sealing it would hide it
from nobody. The client resolves each name as it does a chat author's (`resolveUserDisplayName`), so
the server carries an id and no display name. If Redis does not answer, the fields are OMITTED (logged
`[LIVE_ARRIVAL]`, an error) and the client keeps its cursor: an outage costs lines, never the poll; a
failed note never fails the seat. THE FIRST FAILURE OF AN OUTAGE is logged at ERROR and the later ones,
on every poll of every viewer, are only counted: an open outage (durable state, no timer) exists PER
OPERATION (the note and the read fail for different reasons) and PER LIVE, opens at the first failure,
and is closed only by the SAME operation's next success on that live, which logs ONE recovery line
carrying its own count; a live's purge reports one still open (WARN, with its count) and forgets it,
so a later live's first failure always accuses. The block list is read ONCE per
poll, by the controller, and handed to the chat's reader and the arrivals' reader.

**Tests.** `live-seats.spec.ts` (the scripts against a real Redis: once per viewer, order, a first poll,
trimming, expiry, per-live), `lives.integration.spec.ts` "the arrival lines" (once, never the
broadcaster or oneself, the 3 + N rule, a block either way, a removal, an outage, the purge, a withheld
reader), `lives.controller.spec.ts` (the fields ride the block and never reach a withheld reader).
Client: [live](../frontend/modules/live.md#the-chat-readable-over-the-video-and-the-host-mark-2026-11-07).

## Titles and the preview image (owner, 2026-11-07)

**The decisions** (owner, 2026-11-07): a live
carries an optional title (at most 80 characters, entered before the start, editable on air; none
reads "X est en live"); the feed shows a refreshed still of the stream, sealed under a key derived from the live key,
with the EN DIRECT badge, the viewer count and the title, as ONE large card or a carousel of cards;
the preview takes no viewer seat and adds no per-viewer poll; the follower push carries the title.

**Decided by the lead, all reversible:** JPEG only (WebKit has no WebP encoder); the card badge
reads "EN DIRECT" where the viewer keeps "LIVE"; the title is the push's BODY (the notification's
title stays "X est en live"); at most 256 KiB per preview; a preview shares the ingest concurrency
bound with segments; a muted account cannot edit a title; an account erasure clears the title.

**Decided at the review of #3135 (coordinator, 2026-11-07, all reversible):** the list serves a
POSTER key, `HKDF-SHA256(live key, salt = live id, info = "canari-live-poster-v1")`, only with a
poster - never the live key, which leaves only through the seated `GET /api/lives/:id`; ONE preview
period, 16 s, served as `previewPeriodMs`: the broadcaster sends one every 8 segments, a card on
screen re-reads the list once per period, the server refuses a second preview under 8 s; a poster
is fetched once per name; the poster has its own nginx path and zones, 8 Mb/s per address; the list
is `no-store`; a key that does not open logs once per outage; the title is edited by the
broadcaster ONLY, an association's live included.

**The title.** `lives."title"` (`varchar(80)`, NULL for none). `parseLiveTitle` is the one rule:
absent or `null` is none; a non-string is `400 LIVE_TITLE_INVALID`; the string is trimmed, blank is
none, and a control character (a line break included) or more than 80 CODE POINTS is refused - the
`lives_title_length` CHECK (`char_length` 1-80) says the same, so a write that skipped the parser
still could not store an empty or longer title. The server sees it in clear, like a post's text:
it is what the card, the list and the push show to people who are not seated. Logged by length only.
The edit (`PATCH`) takes the row `FOR UPDATE` (the same lock the end and a segment take), refuses
a muted account, another member's live (`404`, as for a segment) and an ended one (`410`). An
erasure of the broadcaster sets it to NULL with the rest of the row's identity.

**The preview image: where it lives.** An object under the live's own prefix, `live/<liveId>/<uuid>`,
beside the segments - so it is deleted by the same end-of-live purge (a CUT live is purged like any
ended one, so its preview goes with it) and swept by the same orphan reaper. Media-service did not
change. The row names the current one (`"posterName"`, `"posterAt"`) AND the one it replaced
(`"posterPreviousName"`, migration 141). **The previous poster survives one round** (observed on dev,
`v1.6.7-alpha.4`: a viewer's `GET /api/lives` named poster N, the broadcaster's PUT confirmed N+1 and
deleted N, and the viewer's fetch of N met a 404). The confirm swaps the two names in the SAME `UPDATE`
that names the new poster and deletes only the poster TWO rounds back, so every name a list returned before
the LATEST PUT still resolves after it (a list read before the PUT before it, whose fetch lands after
this one, still 404s: that window is at least `LIVE_POSTER_MIN_INTERVAL_MS`, 8 s, wide, and the rare 404
is the expected gateway not-found below); a live holds at most two poster objects, and the
end-of-live purge deletes the whole `live/<id>/` prefix, so it takes both (and any pending one). The
delete is best effort: a failure logs a `warn` NAMING the object (a real leak until the purge) and
does not fail the PUT. A card whose poster still meets a 404 (its live was purged) is an expected
outcome: `fetchLivePoster` declares `not-found` expected, so `liveRefusal` logs it at debug and keeps
the warn for every other refusal (a segment's 404 included).
**It is READ through its own public path**, `/api/media/public/live-poster/<liveId>/<name>`, which
nginx maps onto the same upstream object and the same `live_segments` cache (the cache key is the
upstream path), but counts in its OWN zones - see [what the preview costs](#what-the-preview-costs).

**Storing it** follows a segment's reserve / store / confirm: `"posterPendingName"` and
`"posterPendingAt"` reserve the slot under the row lock, the bytes go to the store outside any
transaction, and the confirm re-takes the lock and either names the new poster, finds the live ended
(the object is deleted, `410`), or finds its reservation taken over as abandoned (`409
LIVE_POSTER_RESERVATION_LOST`). `purgeEnded` treats a live `"posterPendingAt"` like a segment in
flight and waits. The rate bound reads `"posterAt"` against `now()` - the DATABASE clock, never the
device's: under `LIVE_POSTER_MIN_INTERVAL_MS` (8 s, half the preview period) since the last poster
is `429 LIVE_POSTER_TOO_FAST`. A poster shares the ingest semaphore with segments, so a preview can
never add a fifth concurrent store.

**ONE period** (review of #3135). `LIVE_PREVIEW_PERIOD_MS` = 16 s, served as `previewPeriodMs` in
`GET /api/lives/limits`, drives BOTH ends: the broadcaster sends a poster every
`round(previewPeriodMs / 2 s)` = 8 segments (the cadence stays on the durable segment index, never a
timer), and a card on screen re-reads the list once per period. So each list read can name a new
still and no still is fetched twice; the server's 8 s floor only refuses a client that ignores it.

**The key without a seat - a key that opens the picture and nothing else** (review of #3135).
`GET /api/lives` already answers exactly the audience that may watch (the post rule, blocks both
ways, the live's removed viewers - the same predicate as the seated `GET /api/lives/:id`). It must
still never hand out a key that opens the STREAM or the CHAT: the seated `GET /api/lives/:id` is the
ONLY place the live key leaves the server. So the poster is sealed under a DERIVED key,
`posterKey = HKDF-SHA256(ikm = live key, salt = the live id's 16 bytes, info = "canari-live-poster-v1")`,
32 bytes - computed by the broadcaster with WebCrypto to seal (`deriveLivePosterKey` in
`livePosterCrypto.ts`) and by the server in `listOpen` (`derivePosterKey` in `live-poster-key.ts`)
to serve, ONLY when a poster exists. HKDF is one-way: holding `posterKey` tells nothing of the live
key, and the poster's AEAD label differs from the segment's and the chat line's, so a segment or a
chat line sealed under the live key does not open under it (both sides pin one test vector, and
`livePosterCrypto.test.ts` asserts a segment and a chat line are refused). No seat is taken, so the
24-seat cap is untouched. The viewer count is ONE Redis script for the whole page (`watchingMany`,
`COUNT_MANY_LIVE_SEATS_LUA`): one round trip, and `null` for every item if Redis does not answer
(the list still answers). `poster.ageMs` is computed by PostgreSQL (`now() - "posterAt"`), so the
client never compares a server stamp with its own clock. The list is served `Cache-Control:
no-store`: it carries keys and a per-reader audience. **A stored key that does not open**
(`LiveKeyUnavailableError`) leaves THAT item with no picture (`posterKey: null`) and the list
answers; it logs at `error` ONCE per live per outage (`[LIVE_KEY] <liveId>: the key does not open`),
then once when it opens again (with the number of list reads it cost), and the purge reports one
still open at `warn` - never a line per list read. **That outage map is in memory, per replica**
(`posterKeyOutages`): each social-service replica reports an outage once, a restart forgets it, and
an entry is closed at purge only on the replica that runs the purge (on another it stays, one number
per live, until that replica restarts). It is a log de-duplicator, not durable state.

**Who edits the title** (decided by the review coordinator, 2026-11-07, reversible): ONLY the
broadcaster, for an association's live too - an association's admins do not edit a live they do not
run. Lifting it is one guard in `editTitle` plus a test.

### What the preview costs

**In bytes.** A 480 px JPEG at quality 0.7 seals to about `LIVE_POSTER_TYPICAL_BYTES` = 48 KiB
(256 KiB at most, refused above). One per 16 s period, fetched ONCE per new name: about
48 KiB / 16 s = 3 KiB/s, **about 24.6 kb/s per card on screen**, nothing when the card is off screen,
the page hidden or no live on air. The card keeps the newest opened still of each listed live in
memory by its NAME (`livePosterView.ts`), so a list naming the same poster, or the card drawn again,
asks the network nothing; an answered list drops the stills of the lives it no longer names.

**Against the uplink - a PER-ADDRESS bound, not a host cap** (corrected after #3135). The poster
path has its OWN nginx zones, so a card reader never spends a seated viewer's per-address quota:
`lives_posters` (25 r/s per address, burst 50), `lives_posters_conn` (4 connections per address) and
`limit_rate` 250 kB/s per connection, so ONE address pulls at most 4 x 2 Mb/s =
`LIVE_POSTER_EGRESS_PER_ADDRESS_BPS` = 8 Mb/s - about 325 readers behind one NAT at 24.6 kb/s each.
Every zone is keyed on `$binary_remote_addr`, exactly as the segments' are, so NOTHING in nginx caps
the posters host-wide: the global bound of the segments is the seat cap (24 seats x the per-viewer
rate = the live share), and a poster takes no seat. What bounds the posters host-wide is their size
and period: N readers on screen cost about N x 24.6 kb/s, so the 18 Mb/s the live share leaves is
reached near 730 readers with the card on screen AT ONCE - a planning figure on the 48 KiB typical
poster, to be replaced by the size reading owed on both phones. `live-segments-route.test.mjs` asserts the per-address product against the constant, and that
the live share plus ONE address's bound fits under the host's egress (a single flooding address
cannot crowd out the seated viewers); it asserts no host-wide poster figure, because there is none
to assert. A reader over its address's bound gets a `429` (`rate-limited`, logged at `log`): a
staler picture, never a seated viewer's refusal. A true host-wide cap (a constant-key
`limit_conn_zone`) was weighed and not taken: it would cap readers by connections, not bytes, and
turn one busy feed into stale pictures for everyone, to bound a cost the population already bounds.

**Against the manifest poll.** A seated viewer polls the manifest about once a second (60 requests
a minute, each a database read and a Redis renew). A card on screen re-reads the list once per
16 s period (under 4 a minute: one query for the whole page plus one Redis script). The broadcaster
adds one `PUT` of about 48 KiB every 16 s to the segment it already sends every 2 s (up to 4 MiB each).

`140_live_title_and_poster.sql` adds the five columns and three CHECKs (`NOT VALID`, then validated
after the commit, `lock_timeout` 5 s), additive and idempotent; applied twice by the integration spec.
**Its header comment is stale on two points, and is left so on purpose** (an applied migration is
never edited - `infrastructure/lib/migrations.sh` warns on a changed checksum): it says the poster is
sealed under the LIVE key and served from the segments' location `/api/media/public/live/<id>/<name>`.
Both changed at the review of #3135, before any release applied it: the poster is sealed under the
derived POSTER key, and read through `/api/media/public/live-poster/<id>/<name>`, its own nginx
location over the same stored object and cache. The columns it adds are unchanged.

## The key (Q4): served like a post CEK, removal enforced by the server

The key is 32 random bytes **generated by the broadcaster's client** (the client generates every
content key) and sent at `POST /api/lives` as 64 hex characters; the server checks its shape and
stores it in the row, SEALED ([below](#the-live-key-at-rest)). Every member who may watch reads it. It protects the segments against the
store, a cache and anybody without an account - **not against a viewer the broadcaster removed, who
already read it**. Rotation is deliberately NOT the mechanism (the plan's Q4): the server refuses a
removed account the key, the manifest and the listing, and **segment names are random uuids chosen
by the server at ingest**, so the address of the next segment is learned only from the manifest a
removed viewer is refused. What a removed viewer can still do is keep the segments it already
fetched, and fetch an older one whose name it already had.

### The live key at rest

Decided by the user 2026-10-22, migration 110. Until then `lives."liveKey"` held the key in the
clear, next to the chat ciphertext it opens (`live_chat_messages.sealed`) and the segment names it
opens, so **a database copy or a backup alone could open a live's chat and segments**. The row now
keeps only `"liveKeyCiphertext"` + `"liveKeyVersion"`:

- **The seal** is `common/secret-box.ts` (the one the Lydia Business keys use, migration 100):
  AES-256-GCM, a fresh 96-bit IV per seal, a key derived by HKDF-SHA256 from
  **`LIVE_KEY_ENCRYPTION_SECRET`** (32+ characters; dev: `DEV_LIVE_KEY_ENCRYPTION_SECRET`, each
  estate its own value), and the AAD `live:<liveId>:v<version>` - a ciphertext copied to another
  live's row, or relabelled with another version, does not open. Its OWN secret, not the Lydia one:
  one leaked or rotated secret never reaches the other's rows.
- **ONE reader**, `lives/live-key-at-rest.ts`: `openLiveKey` (and `openLiveKeyOr503`) serves the
  viewer's `GET /api/lives/:id` and the report check of a chat line (`ModerationService`); nothing
  else selects the columns for their value. A failure is a `LiveKeyUnavailableError` with a reason
  CODE (`secret-missing`, `unknown-version`, `does-not-open`, `malformed`, `absent`), logged at ERROR
  where it is thrown, answered `503 LIVE_KEY_UNAVAILABLE` - never a null, and never a report
  `MISMATCH` (the reporter's text was not found false, it could not be checked).
- **The start refuses before writing**: no secret, `503 LIVE_KEY_SEALING_UNAVAILABLE`, no row. The
  id is chosen by the service (not the column default) because the seal is bound to it.
- **The deploy refuses a missing or short secret** (`env-manifest.tsv` `required` on both estates,
  `render-env.sh` 32-character floor), as for the Lydia one.
- **The backfill is the live sweep's step 0** (`LivesService.sealPlaintextKeys`, every 30 s), not
  the migration: the secret is not, and must never be, in the database. One conditional `UPDATE`
  per row writes the ciphertext and NULLs the plaintext together (`WHERE "liveKey" = <the value
  read>`), so an interrupted run leaves every row wholly in one form, and a re-run or two replicas
  seal a row once. It reads a partial index (`lives_plaintext_key_idx`); the steady state is one
  empty query. Until it reaches a row, `openLiveKey` reads the plaintext at WARN - the previous
  format's reader, owed by the durable rule on at-rest envelopes. A row the sweep cannot seal is
  logged at ERROR and counted in `[LIVE_GC] keysUnsealed=`.
- **The CHECKs**: `lives_key_one_form` (exactly one of plaintext / ciphertext), `lives_key_version`
  (a ciphertext always names its version).
- **Rotation**: only `LIVE_KEY_VERSION` (1) opens today. A rotation adds the next version's secret
  beside this one, seals new lives under it, and keeps the old one until the last row of the old
  version is purged - an hour after its live's start at most, plus the purge. Rotating the secret IN
  PLACE makes every open live answer 503 until it ends; do it with no live on air.
- **The overlap deploy and a rollback**: social-service is `canari.deploy.replace: overlap`, so for
  the seconds both releases answer - and after a rollback, until the live ends - the OLD release
  reads only `"liveKey"`. For every live the new sweep has already sealed it serves **`key: null`**
  (unwatchable through it) and answers a chat-line report **`400 LIVE_CHAT_REPORT_MISMATCH`** (the
  line does not open with a null key). The new sweep seals lives ALREADY OPEN too, not only new
  ones, so this reaches a live that was on air before the deploy. Nothing to undo in the schema, and
  a plaintext is never restored. Production met none of it: `LIVE_ENABLED` was false there until the
  flip of 2026-10-30, so no live was open on production for either release to serve.
- **What it does not protect**: social-service still holds the key (C12: the seal protects against
  the store and the database's readers, never against social-service), and a database copy taken
  WITH the environment opens everything. The previous plaintext column is dropped once production
  counts 0 non-null rows ([legacy-compatibility](../legacy-compatibility.md)).

## The end is the row's state (Q5)

`endedAt` and `endReason` are written ONCE, together (a CHECK ties them), by whichever comes first:

| `endReason` | Written by |
| --- | --- |
| `broadcaster` | `POST /api/lives/:id/end` |
| `dropped` | the sweep, when `COALESCE(lastSegmentAt, startedAt)` is 60 s old |
| `max_duration` | NEVER WRITTEN since 2026-10-31 (no duration cap); kept in the database check only |
| `erased` | the account erasure (below) |
| `cut` | a content moderator, `POST /api/lives/:id/cut` ([moderation](#moderation-wp-l8-server-half)) |

`lastSegmentAt` is written by the ingest ONLY - the broadcaster's own liveness, which is the column
the drop predicate reads. "Reconnecting" on a viewer's screen is the client's to show from
`lastSegmentAt` and `serverNow` (both the database's clock); the END is never a client timer.

**Every write takes the live's row lock, and none holds it across the network.** Until the review
of 2026-10-18 the ingest held `SELECT ... FOR UPDATE` - a pooled connection - while it posted up to
4 MiB to media-service, up to the 30 s timeout: ten broadcasters on a slow Garage would have parked
every connection of the pool (10) and stalled every other route of social-service. The ingest is now
THREE steps:

1. **Reserve** - one short transaction: every check under the row lock (owner, end, order,
   repeat, rate, budget), then `pendingName` / `pendingSha256` / `pendingAt` written and COMMITTED.
2. **Store** - no transaction open, no connection held.
3. **Confirm** - one short transaction: under the row lock, insert the segment, advance `nextIndex`,
   add to `storedBytes`, clear the reservation. A failed store CLEARS it instead (the index is free at
   once).

**The lock-order argument, restated for the reservation:**

- *Only the next index, gapless*: the reservation is of `nextIndex` and nothing else; only the
  confirm that holds `pendingName` advances it, and a second ingest of a reserved index is
  `409 LIVE_SEGMENT_IN_PROGRESS` while the reservation is younger than `LIVE_RESERVATION_TTL_MS`.
- *Same bytes idempotent*: unchanged - a repeat of an index below `nextIndex` is answered from
  `live_segments`' `sha256`.
- *An end against an ingest in progress*: an end (the route, the sweep's `UPDATE`) takes the row lock
  only for its own statement, so it waits at most for a reserve or a confirm, never for a store. The
  confirm that follows an end records NOTHING (410) and clears the reservation; the drop predicate
  still reads `lastSegmentAt`, written only by a confirm, so a live that just took a segment is never
  ended by a sweep that started before it.
- *No orphan*: the purge reads the row first and is `kept` while a reservation younger than the TTL is
  set - before it touches the store - and no reservation can be taken once the end has committed (the
  reserve checks `endedAt` under the lock). So when the purge proceeds, the only store of this live
  that can still land is one past its own 30 s timeout; the confirm that met the end purges at once.
- *A reservation whose ingest died* (a crash between reserve and confirm): older than the TTL (the
  store timeout + 5 s, so the HTTP call cannot still be waiting in this process), it is taken over by
  the next ingest with a `warn`, and ignored by the purge.

On top of it, **at most 4 ingests store at once per instance** (`503 LIVE_INGEST_BUSY` beyond, a
`warn`): no connection is held across a store any more, but each holds up to 4 MiB and a
media-service request. Proven on a real PostgreSQL by `lives.integration.spec.ts`: a stalled store on
a pool of ONE connection does not block another query on it; a failed store leaves nothing pending;
an end during a stalled store answers at once, the ingest then gets 410, and nothing outlives the
purge; a purge waits for a live reservation and ignores an abandoned one.

## What one broadcaster may store

Decided 2026-10-18 on review (nothing limited it before). Four bounds, each a typed refusal:

- **NO total byte budget and NO longest duration (owner, 2026-10-31, reversing the 2026-10-18 budget) -
  and a TRIM that makes "nothing is stored" true.** The budget was 2.5 Mb/s x 60 min x 1.5, a duration
  cap in disguise. Before the trim a live stored EVERY sealed segment for its whole length (the manifest
  only LISTED the newest ten): about 1.1 GB an hour at 2.5 Mb/s, all of it until the end's purge. Now a
  running live keeps only its newest `LIVE_RETAINED_SEGMENTS` = 2 x `LIVE_MANIFEST_WINDOW` = 20
  segments, so **what one live stores is at most 20 x 4 MiB (`LIVE_SEGMENT_MAX_BYTES`) = 80 MiB, whatever
  its duration** (about 20-40 MB at the planning bitrate). `storedBytes` is the retained bytes.
  - **Why 20**: a manifest names the newest 10; the other 10 are the margin for a viewer that fetched
    its manifest just before a trim and is still downloading. A viewer polls every second and a
    segment is ~2 s, so ten more segments are ~20 s against the download of ~1 MB; a viewer further
    behind than its buffer policy jumps to the newest (`livePlayer` backlog) instead of walking the
    past, and every segment is self-contained (no init to keep).
  - **Mechanism** (`LivesService.trim`, after each confirmed segment): the segments to trim are the
    `live_segments` rows with `index < nextIndex - 20` (at most `LIVE_TRIM_BATCH` = 50 a pass);
    media-service deletes the named objects (`POST media/internal/live-segments-delete`, idempotent -
    an absent object is not a failure); THEN, in one transaction, the rows are deleted and
    `storedBytes` falls by exactly their bytes. **Idempotence is durable state, not a clock**: a
    crash between the media delete and the row delete, a refused delete or a media outage leave the
    row, which the next segment's pass finds again. Each pass logs `[LIVE_TRIM] ... trimmed n
    segment(s) (a..b), B`; a refusal or an unreachable store is a `warn` and never fails the segment
    just stored. The end's purge is unchanged (it deletes the whole prefix, trimmed or not), so
    correctness never rests on the trim; only the bound does.
  - **The trim runs AFTER the segment's answer**, one per live at a time in the process
    (`trimInBackground`): the ingest's slot (`LIVE_INGEST_MAX_CONCURRENT`) never waits for up to 50
    store deletes. A second ask while one runs is dropped and loses nothing - the rows are
    re-selected from durable state by the next segment.
  - **nginx cache**: the `live_segments` cache (`proxy_cache_valid 200 2m`) may serve a segment
    that was just trimmed for about two more minutes. The manifest window (10) sits inside the
    retained 20, so only a viewer far behind can ask for one, and it jumps to the newest anyway.
  - **Two edges**: a retry of a segment more than 20 behind the newest meets a trimmed row (409
    `LIVE_SEGMENT_CONFLICT`; the uploader only ever retries the last one); a manifest asked `from` an
    index older than the oldest kept row answers from the oldest kept.
  - **Deploy order**: media-service carries the new route; a social-service deployed before it logs
    the trim's `warn` on each segment until media catches up (nothing breaks), then converges.
- **A segment rate held as a COUNT in durable state**: `nextIndex` is the number of segments taken,
  compared with the live's age read from the database clock (`index < 15 + floor(age / 1 s)`), so
  one segment a second on average, whatever retries do, with a burst that covers a reconnect's
  backlog. `429 LIVE_SEGMENT_TOO_FAST`. The specs move `startedAt` by SQL; no wall clock is asserted.
- **Lives per account**: one OPEN at a time (the partial unique index), and **a start by the account
  ENDS its own open live in the same transaction** (reason `broadcaster`, replay verdict frozen as
  `end` does, purged after the commit; decided 2026-11-25, charter 2: the essential is never lost -
  a crash or a reload no longer locks the member out for the 60 s sweep). The old uploader's next
  segment is answered as for any ended live. Two starts racing leave one open live and a typed
  `409 LIVE_ALREADY_OPEN` for the loser. 6 STARTED in a rolling hour (`429 LIVE_START_RATE`), counted in `live_starts` because a live's own
  row is deleted at its end. The sweep deletes the rows older than the hour.
- **At the edge**: nginx's `lives_ingest` zone, 2 r/s burst 20 per client address on `PUT` only, and
  `client_max_body_size 5m` ([nginx](../infrastructure/nginx.md)).

## Deletion: at the end, plus a sweep (Q10, L3)

**Live replays (2026-11-09) change this for a live started while `live_replays_mode` is `on`**: its
`lives."keepsReplay"` is written at the start (migration 156) and, on an ENDED row, holds the final
verdict written by every end ([live-replays](../live-replays.md#the-end-texts-say-the-servers-verdict)); it keeps its last 3 hours instead of
the trim's window, and once drained it publishes a three-day `kind = 'replay'` post instead of being
purged, the purge then waiting for that post's deletion; a cut ends the replay at once, and a total
cap ends the oldest early - [live-replays](../live-replays.md#wp-r2-as-built), the one design (WP-R2).
For every live with `keepsReplay = false` - every live while the switch is off - what follows holds
unchanged. Every `[LIVE]` end
line (`ended by its broadcaster`, `ended by the sweep`) carries `duration=`, `segments=`, `stored=`
and `replay=`, the only record of a past live's length (WP-R1).

There is no replay. At the broadcaster's end the segments and the row are deleted at once **unless a
viewer still holds a seat**; every other end, and any purge that failed or waited, is finished by
`LiveRetentionScheduler` (every 30 s).

**An ordinary end drains its viewers first (LIVE-WEB-2, 2026-10-29).** The purge of an ended live
is `kept` while the live holds a seat (`LiveSeats.watching(id, 'purge')`, the seats renewed within
the lease). A seat is renewed by every manifest read and by nothing else, so a held seat is a viewer
told of segments within the lease that has not said it left: the segments its last manifest named
are still its to fetch. On `1.5.1-alpha.7` the end's purge deleted segments 5 and 6 between the
manifest that named them and their download - `404` on both viewers, then the manifest's `404`. The
order is now a FACT, not a delay: the viewer's player gives its seat back on the end's `410`
(`livePlayer.ts`), and the next sweep purges; a viewer that never does lets its seat lapse within
`LIVE_SEAT_LEASE_MS` (30 s). That `410` is the ordinary close of every viewing, so the viewer writes it as one `log` line (`logViewerStop`, by the typed stop kind), and `warn` is kept for the stops that mean something went wrong.

**Whether to drain is read from durable facts by `purgeEnded` itself, never from `endReason`** (a
cut of a live already ended keeps its earlier reason, and the erasure writes
`COALESCE("endReason", 'erased')`):

- **a `live_cuts` row, or a broadcaster that is `DELETED_ACCOUNT`**: moderation or the account's
  deletion removed it, so every seat is released and the segments go at once - a cut just after an
  ordinary end, or an erasure inside its drain, included;
- **`endedAt` older than the lease, on the database clock**: every read answers `410` from `endedAt`
  on (`assertMayWatch`), so no seat can have been renewed since and every one has lapsed; Redis is
  not asked, so its outage never holds media past the lease;
- **otherwise** the seats are read: one held keeps the live (a `debug` line), and a count that cannot
  be read keeps it too (the seat module's `error`, naming the purge) - for at most the lease.

So an ordinary end's segments outlive it by at most the lease plus one sweep, whatever Redis does.
The steps of a sweep:

1. end every open live past the reconnect window;
2. for every ended live: media-service deletes everything under `live/<liveId>/` and **lists the
   prefix again**; social-service deletes the row (segments and removed viewers cascade) **only when
   that listing is empty and no delete failed** - termination from a proof, not from a call that
   returned. A refusal keeps the row, invisible (410), for the next run; a `try` per live. A live
   with a segment still storing is kept too (above), and an OPEN live is never purged by this path;
3. **the orphan reaper**: media-service lists the `live/` folders (`POST /media/internal/live-list`,
   one entry per folder of the live segment store; a folder goes with its last segment) and every folder with NO live row behind it is purged
   and proven empty the same way. A ROW-STATE RULE, NOT A CLOCK: a folder is written only under a
   reservation, which needs the row, and a row is deleted only once its prefix proved empty with no
   reservation in flight - so a folder with no row was written after its purge, by a store that
   outlived its own timeout. The listing is read BEFORE the rows, so a live started in between is not
   in it. Reported as `orphans=` on the `[LIVE_GC]` line, each one a `warn`;
4. the `live_starts` rows older than the hour are deleted, and the `live_cuts` rows past
   `LIVE_CUT_RETENTION_MS` (90 days; `"cutAt" <= now() - retention`, so `live_cuts_cut_at_idx` serves
   it), reported as `cutsPruned=` on the `[LIVE_GC]` line; and the [reported chat lines](#a-reported-chat-line-wp-l8b)
   whose report is handled, or whose `keptAt` is 90 days old, reported as `chatLinesErased=` (an
   UNHANDLED line erased by the bound is a `warn`: a report nobody read in 90 days). Each prune in its
   own `try`, so a throw in one skips neither the others nor the report.

Observed by `[LIVE]` / `[LIVE_GC]` lines, and the storage panel's `liveSegmentCount` /
`liveSegmentBytes` (media-service `getStorageStats`): segments are outside the media metadata index
by design (a segment every few seconds would rewrite the whole JSON index every few seconds), so the
idle sweep and the account-deletion fan-out never see them, and the panel gives them their own line
instead of `untracked`. **A count that does not fall back to zero between lives is the sweep
stopped.**

## Moderation (WP-L8, server half)

Built 2026-10-19 on the user's decisions D3 (any member may broadcast, so moderation is a RELEASE
BLOCKER: no stable carries lives without it) and D6 (moderation works like posts:
[moderation-and-blocking](../moderation-and-blocking.md)). **The broadcaster's rules step is built** (below); the
report control on the viewer, the cut button in `/admin/moderation` and the "cut" screens are BUILT
(client follow-up, below).

| Control | Who | Where | What it does |
| --- | --- | --- | --- |
| **Report a chat line** | any member who may watch the live | `POST /api/moderation/reports` `{ contentType: 'live_chat', contentId: <messageId>, liveId, reason, message }` | [below](#a-reported-chat-line-wp-l8b) |
| **Report a live** | any member the live is visible to | `POST /api/moderation/reports` `{ contentType: 'live', contentId: <liveId>, reason }` | a `content_reports` row - the posts' ONE store, same reason list, same once-per-person-per-thing dedup (`409 ALREADY_REPORTED`). `reportedUserId` is the broadcaster READ FROM THE LIVE ROW, never the client's. The live must still have a row (open, or ended and not yet purged) and be visible to the reporter by [the rule of a post](#who-may-watch-the-rule-of-a-post) with no block, else `404 LIVE_NOT_FOUND`: the report route is no oracle for a live the reporter could not watch. **A viewer the broadcaster REMOVED may still report the live**: what they watched before the removal is theirs to report, and the removal bounds only [a chat line](#a-reported-chat-line-wp-l8b). No auto-hide: a live is CUT by a person, never by a count. A live already deleted (no replay) cannot be reported: the person can. **No rate limit beyond the dedup**, exactly as posts (none exists on `/api/moderation`) |
| **Read the queue** | content moderators | `GET /api/moderation/reports` | a live report carries `live: { state, broadcasterId, broadcasterName, associationId, startedAt, endedAt, endReason, cutReason, broadcasterCuts }` and `contentPreview` = the broadcaster's name. `state`: `open` (the cut button), `ended` (row not yet purged), `cut`, `gone` (ended and purged: nothing left to watch or cut; mute the person). The live's id is the link: the viewer overlay opens a live by id |
| **Cut** (staff remote cut, the live's "delete the post") | `isContentModerator` - a platform admin or a BDE member holding `MODERATE`, the predicate of the posts' moderation controls | `POST /api/lives/:id/cut` | [below](#the-cut) |
| **Remove a viewer** | whoever speaks for the live (decision 7) | `POST /api/lives/:id/removed-viewers` (since WP-L2) | a durable `live_removed_viewers` row: the key, the manifest and the listing refused (`403 LIVE_VIEWER_REMOVED`), the seat freed at once. The viewer client maps it to its "removed" screen. **Not a Redis set with a TTL**: the row IS the state and goes with the live (cascade), so no clock decides it |
| **Block** | either person | core-service `user_blocks` | the live hidden from the list and refused (`404`) both ways, and the push not sent (since WP-L2/L7) |
| **A muted member cannot broadcast** | - | `POST /api/lives` | `403 LIVE_MUTED`, the posting rule (`user_moderation.isMuted`) |
| **A suspended or withdrawn broadcaster cannot broadcast** | - | `POST /api/lives` | `403 LIVE_BROADCAST_SUSPENDED` / `LIVE_BROADCAST_WITHDRAWN` ([the ladder](#the-strike-ladder-wp-l8b)) - broadcasting only, posts and the chat untouched |
| **First-live rules** (L11) | the broadcaster | `POST /api/lives` `acceptedRulesVersion`, `GET /api/lives/rules` | [below](#the-first-live-rules-l11) |
| **Hide a chat message** | the broadcaster or staff | WP-L6, built (C14) | [the chat](#live-chat-and-floating-reactions-wp-l6) |

### The cut

ONE transaction under the live's row lock - the lock every segment, end and removal already takes,
so PostgreSQL orders a cut against them rather than anything reconciling them afterwards:

1. **recorded** in `live_cuts` (migration 097), once per live - a repeat answers the first cut with
   `newlyCut: false`;
2. an OPEN live is **ended** with `endReason = 'cut'`. A live already ended (by its broadcaster, a
   drop, the hour) KEEPS its reason and the cut is still recorded: a broadcaster ending their live as
   the moderator presses does not escape the record, but the cut rewrites nothing - the cut row
   copies the live's end (`liveEndedAt`, `liveEndReason`), so the `410` after the purge is the `410`
   before it - and the broadcaster gets no "stopped by moderators" notice: they ended it themselves;
   **an ERASED broadcaster's live is never cut** (`410 LIVE_ENDED` `endReason: 'erased'`, nothing
   recorded): every erased account shares `DELETED_ACCOUNT`, so a cut recorded under it would pool
   every deleted member into ONE repeat offender;
3. every PENDING report on it is marked `reviewed` by that moderator - the reports' own trail. There
   is no separate moderation audit log in this repository (the posts path has none either), so
   `content_reports.reviewedBy`/`reviewedAt` and `live_cuts.reviewerId`/`cutAt` ARE the trail.

After the commit: the purge (every seat released, segments and row deleted - or left to the sweep
while a segment is storing, whose confirm then purges), and an in-app notice to the broadcaster
(`post_notifications` type `live_cut`, `text` = the reason CODE, no actor) **and its push**
([the ladder's pushes](#the-three-pushes-a-broadcaster-gets-wp-l8b)). The broadcaster's own screen
learns it at once from the `410` its next segment gets.

**Why `live_cuts` outlives the live row.** The row is deleted at the end (L3), within milliseconds of
a cut. The cut row is then what answers `410 LIVE_ENDED` with the live's own end (`endReason:
'cut'` when the cut ended it, at the cut's time):

- to a VIEWER: `assertMayWatch` finds no live row, asks `live_cuts` with the same rule of a post (the
  cut keeps the live's `broadcasterId` and `associationId`, so `liveVisibleToViewerSql` reads it as
  it reads a live) and the same block check - so an outsider still reads `404`, never learning that
  a live existed;
- to the BROADCASTER: its next `PUT` segment and its `POST .../end` (`200 { endReason: 'cut' }`);
- to nobody else: another member's write stays `404`.

**Races, proven on PostgreSQL** (`lives.integration.spec.ts`): a cut during a stalled segment store
answers at once, the purge waits for the reservation, the segment then gets `410 cut` and nothing
outlives the purge; a cut, a segment and a viewer join fired together - whichever ran first, every
refusal is `410 cut` and nothing is served after it. A viewer whose key read began before the cut
committed is refused by the take itself once the cut has closed the live in Redis
([above](#no-seat-is-taken-on-a-closed-live-2026-11-15)). The same holds for every kind of end and for a viewer's removal.

**Repeat offenders: [the strike ladder](#the-strike-ladder-wp-l8b)**, built 2026-10-21 on the
decisions of 2026-10-20. Step 1 above records the cut's STRIKE, and the notice after the commit is
the ladder's.

### The strike ladder (WP-L8b)

The user's ladder (2026-10-20): **1st cut, a warning and the live cut; 2nd, the right to broadcast
SUSPENDED 30 days; 3rd, the right WITHDRAWN by staff decision**, counting the cuts still on record (a
rolling 90 days). No automatic cut: every rung starts from a person's cut. Code:
`lives/live-strikes.ts`.

- **The strike is FIXED on the cut row** (`live_cuts.strike`, migration 099): 1 + the
  broadcaster's other cuts on record when it is recorded. The standing is then DERIVED from durable
  rows, never from a flag with a clock: **suspended** = a cut with `strike >= 2` whose `cutAt + 30
  days` is still ahead (`suspendedUntil` the latest such end); **withdrawn** = a
  `live_broadcast_withdrawals` row. Fixing the strike is what makes the 90-day prune of an OLDER cut
  unable to lift a running suspension, and a suspension ends by the row aging, nothing sweeping it.
  The existing cut rows read strike 1 (the column's default): nothing they decided changes.
- **Strike 3 and later also suspend**, and the answer says `withdrawalDue` (3 cuts on record, not
  withdrawn): the withdrawal is a moderator's decision, `POST /api/lives/broadcasters/:userId/withdrawal`
  (409 `LIVE_WITHDRAWAL_NOT_DUE` below 3 cuts - the ladder is the owner's), lifted by `DELETE` on the
  same path. A withdrawal does NOT end a live already open: staff cut it, which is its own act.
- **Order**: a cut and a start both take the per-account advisory lock
  `pg_advisory_xact_lock(hashtextextended('live_standing:' || id, 0))` BEFORE the live's row lock, so
  two cuts of one broadcaster's lives are strikes 1 and 2, never 1 and 1, and a start racing a cut
  either commits first (then is cut) or reads the new standing. Proven on PostgreSQL.
- **A start** reads the standing under that lock, after the mute, the association right and the
  rules, before the hourly rate: `403 LIVE_BROADCAST_WITHDRAWN`, else `403 LIVE_BROADCAST_SUSPENDED`
  `{ suspendedUntil }`. `GET /api/lives/standing` is the caller's own standing.
- **The notice** (`post_notifications`, `text` = the reason code, no actor) **and its push**: `live_cut`
  for strike 1 when the cut ended the live (as before); **`live_suspended`** for strike 2 and later
  (whether or not the live was still open: a suspension is news either way); **`live_withdrawn`** at a
  withdrawal; **`live_reinstated`** (1.7.0, floor `1.7.0`) when a staff lift really removed the row
  (`lifted: true`; a repeat writes nothing; no actor, no text, best effort and logged). A strike-1 cut of a live the broadcaster had already ended is not notified (unchanged).
  The bell rows for all three are built (`NotificationRow`, `notif_live_*_text`, the reason label).

### The three pushes a broadcaster gets (WP-L8b)

Built 2026-10-21. The three notices above are pushed through the one pipeline
(`PostNotificationsService.createNotification` -> `pushContent`), no longer `skipPush`:

| Notice | `contentKey` | FR (EN) |
| --- | --- | --- |
| `live_cut` | `social_live_cut` | "Votre live a été interrompu" / "La modération a coupé votre live. Ceci est un avertissement." ("Your live was stopped" / "Moderators cut your live. This is a warning.") |
| `live_suspended` | `social_live_suspended` | "Lives suspendus" / "Après une nouvelle coupure par la modération, vous ne pouvez plus lancer de live pour le moment." ("Lives suspended" / "After another cut by moderators, you cannot start a live for now.") |
| `live_withdrawn` | `social_live_withdrawn` | "Droit de lancer un live retiré" / "La modération vous a retiré le droit de lancer un live." ("Right to go live withdrawn" / "Moderators have withdrawn your right to start a live.") |
| `live_reinstated` (1.7.0) | `social_live_reinstated` | "Droit de lancer un live rétabli" / "La modération vous a rendu le droit de lancer un live ; une suspension en cours reste appliquée jusqu'à sa fin." ("Right to go live restored" / "Moderators gave back your right to start a live; a running suspension still applies until it ends.") - a running suspension is NOT lifted with it, so the sentence promises nothing while one runs (charter, principle 6: a sanction lifted has the voice of the sanction) |

- **Fixed sentences, composed on the device** (`notif_social_live_*` on Android, `notif.social.live_*`
  in the iOS app and NSE, fr + en): no actor (which moderator acted is not the broadcaster's to
  read), no fragment (the reason is a WORD, worded by the bell row), **no icon** (nobody to show; an
  empty user id would be a present key with nothing to fetch). The server's French rides along as
  `title`/`body` for builds without the keys. Pinned by `push-content.spec.ts` (legacy French =
  the Android table) and `nativeStrings.test.ts` (every table, every composer).
- **The tap opens the notifications list**: `pushData.target = 'notifications'` (`NOTIFICATIONS_TARGET`,
  `push-target.ts`) wins over `postId`, which is the live's id (or the member's, for a withdrawal) -
  a `post/<id>` link would open a post that does not exist. The `notifications` host is declared in
  `tauri.conf.json` and the Android manifest (`deepLinkHostsDeclared.test.ts`) and routed by
  `appRouteForDeepLink`. What a build older than that change does with the tap is EXPECTED, not
  observed: the Android deep-link plugin should drop the undeclared host, and elsewhere the hook's
  unknown-host branch should land on the list.
- **Never muted BY CANARI**: the three keys are deliberately absent from chat-delivery's
  `push-category.ts`, so no in-app notification setting silences a sanction on the reader's own
  account (`push-category.spec.ts`). That holds on the server only: on Android they draw on the
  social notification channel (`CHANNEL_SOCIAL`), so a member who turned that channel off in the
  system settings does not see them - the in-app row on the notifications list remains.
- **The 30 days are not in any sentence**: the suspension's end is `GET /api/lives/standing`'s to
  say, so a change of `LIVE_SUSPENSION_MS` changes no table.
- **The queue** carries `live.broadcasterStanding` (`{ cutsOnRecord, suspendedUntil, withdrawnAt,
  withdrawalDue }`) beside `broadcasterCuts`, which is now the WINDOWED count.
- **Per-account start limits** are the ones that existed: 6 starts in a rolling hour and one open
  live (above). The ladder adds the suspension and the withdrawal; nothing else was asked.
- **Erasure**: the account's cuts and its withdrawal row are deleted; a withdrawal it DECIDED as a
  moderator is anonymised (the decision stays). A withdrawal holds the account's cuts `FOR SHARE`
  before counting them, so an erasure in flight (which deletes the cuts before the withdrawal rows)
  either waits for it or is waited for and leaves it nothing to count: no row outlives an erasure.

### A reported chat line (WP-L8b)

The user's decision of 2026-10-20 ([below](#a-reported-chat-line-is-kept-until-handled-reverses-c2)),
built 2026-10-21. **The live key is NOT kept**; the reporter's client hands over the plaintext it
sees, and the server CHECKS it before keeping anything.

`POST /api/moderation/reports` `{ contentType: 'live_chat', contentId: <messageId>, liveId, reason,
details?, message: <the plaintext line> }`, in ONE transaction:

1. the message row is read; its live must be `liveId` when one is given;
2. the live must still have a row and be visible to the reporter with no block (the `live` report's
   own check, `FOR SHARE`); the message must still be there, NOT hidden, and its author not blocked
   either way; for a reporter the broadcaster REMOVED, the line must be written no later than their
   `removedAt` (compared in SQL: a line written after it was never served to them, and one before
   it was seen legitimately). **Every one of these is `404 LIVE_NOT_FOUND`** - no oracle, and what
   the client reads as "close the dialog"; the server's `debug` line names which one refused;
3. the server OPENS the sealed line with the live key (`live-chat-seal.ts`, the client's v1 format,
   pinned by a known-answer vector both sides open) and compares it to `message`, byte for byte:
   **`400 LIVE_CHAT_REPORT_MISMATCH`** if they differ (a `warn` the first time per reporter and
   line, `debug` for a repeat; the set remembering it is cleared at 1000 pairs, never by a timer). So a kept line is what the author
   sealed, not what the reporter typed;
4. the `content_reports` row (the posts' ONE store and dedup, `409 ALREADY_REPORTED`;
   `reportedUserId` = the author READ FROM THE ROW). Two concurrent reports that both pass the
   dedup's read meet the unique index `content_reports_reporter_content_uniq` (migration 099,
   partial: the erased tombstone is left out, so two erased reporters never collide), mapped to the
   same `409`;
5. the kept line, `live_chat_reported_lines`: the text (as its UTF-8 BYTES, a `bytea`: a PostgreSQL
   `text` cannot hold U+0000, which a sealed line may carry, and a NUL must not make a line
   unreportable; the signature is over the decoded string), the live, the message id, its `seq`, its
   author, its `clientId`, its time, `keptAt` (read from the database clock in the same transaction,
   to the millisecond) and the SHA-256 of the sealed bytes - **not the ciphertext and not the key** -
   signed by three HMAC-SHA256 (`live-report-signature.ts`) under `LIVE_REPORT_SIGNING_KEY`: one over
   the content (`keptAt` included, since the 90-day bound counts from it), one over the report and
   the AUTHOR, one over the report and the REPORTER. The key is named by `keyId`, an HMAC of a fixed
   label under the key (never a plain hash of it).

Other answers: `400 LIVE_CHAT_REPORT_MESSAGE_INVALID` (`message` absent, empty, or over **900 UTF-8
bytes** - `LIVE_CHAT_REPORT_TEXT_MAX_BYTES`, what the largest STORED sealed line holds, so every line
a viewer can see is reportable; the composer's 300 characters bind the sender's client, not this), the DTO's `400` on a malformed `liveId`, **`503 LIVE_REPORT_SIGNING_UNAVAILABLE`** when
the key is not configured (an `error`, nothing kept - the env manifest makes it REQUIRED in both
estates).

**What staff see**: the queue's `live_chat` report carries `contentPreview` = the kept text and
`liveChat: { liveId, messageId, seq, authorId, authorName, text, messageCreatedAt, keptAt, keptUntil,
integrity: { content, author, reporter } }`. `content` is `verified`, `altered` (the row changed in
the database) or `key-rotated` (signed under another key: still readable, its proof is not);
`author` and `reporter` add `erased` - ONLY when that id is the erased tombstone, so an id rewritten
to another account reads `altered` even when the other account was erased (review of #2172). Every
verdict reads `unverifiable` while the estate has no signing key (logged at `error`).

**What the verdicts cannot tell apart, stated.** `key-rotated` means only "the stored `keyId` is not
the current key's": a row whose `keyId` was itself rewritten reads the same, and a list of retired
ids would not close it, since a writer can copy a genuinely retired id. So **`key-rotated` and
`unverifiable` are PROOF ABSENT and must be shown to a moderator with the weight of `altered`**,
never as a lesser doubt. And an account id rewritten TO the tombstone reads `erased`, exactly as a
real erasure does. A signature proves the SERVER recorded that text
after checking it against the sealed line; it is not a signature by the author.

**How long**: until the report is handled (`status` no longer `pending`), and **never more than 90
days** from `keptAt` - both erased by the live sweep (step 4 above), so within 30 s of the handling.
The line does not go with the live (no foreign key to `lives`) and goes with its report (a cascading
foreign key). A cut does not mark `live_chat` reports reviewed: a line is its own report. Nothing
hides a line automatically.

**The AUTHOR's erasure** anonymises `authorId` on the kept line and leaves it until handled or the
90 days (the user, 2026-10-20): the report stays judgeable. The REPORTER's erasure anonymises the
report's `reporterId` (the posts' rule for `content_reports`) and the line stays the same way; in
both cases that account's signature alone reads `erased`. Register row C20 states it.

### The 24 h alarm on the live report queue (WP-L8b item e)

The owner's commitment to the stores (2026-10-20): a live report is answered within **24 hours on
working days**. Until 2026-10-21 nothing measured it. `LiveReportAgeScheduler`
(`lives/live-report-age.scheduler.ts`), hourly at :53, reads every PENDING `live` and `live_chat`
report and prints ONE line:

| Queue | Level | Line |
| --- | --- | --- |
| empty | `log` | `[LIVE_REPORT_AGE] pending=0` - printed anyway, so an alarm that stopped never reads as an empty queue |
| every report inside the commitment | `log` | `pending=<n> overdue=0 oldest=<h>h working (<h>h wall), inside the 24.0h` |
| one or more past it | **`error`**, every hour until answered | `pending=<n> overdue=<k> oldest=<h>h working (<h>h wall): <k> live report(s) past the 24.0h working-day commitment to the stores - answer them in /admin/moderation` |
| the queue cannot be read | **`error`** | `could not read the live report queue - the 24 h commitment is unwatched this hour` |

- **No user data**: no report id, no account, no reason - counts and ages. The queue is where a
  moderator goes from it.
- **Working time, not wall time** (`workingMsBetween`, `lives/live-report-age.ts`): the parts of
  the age that fall Monday to Friday in `Europe/Paris`, each day cut at the zone's own midnights, so
  a report filed on a Friday evening is not late on Sunday. A span crossing a weekend that holds a
  daylight-saving change is tested and exact (2026-10-23 to 26: 73 h on the wall, 24 h of work).
  **Public holidays count as working days** - no calendar of them exists here - so the
  alarm may fire a day EARLY around one, never late. Overdue is strictly past 24 h.
- **One clock, the database's**: `now()` and the creation instants come from one statement.
  `content_reports."createdAt"` is a `timestamp` without zone written by `now()`; `::timestamptz`
  reads it back in the same session zone, so the instant is exact (asserted on PostgreSQL: a report
  moved ten days back reads ten days, to the minute).
- Runs whatever `LIVE_ENABLED` says, like the sweep: a report filed while the switch was on is still
  owed its answer. Purely a report: it changes nothing.

Pinned by `live-report-age.spec.ts` (the arithmetic across a weekend and the October DST night, the
three levels, no id in the line) and `lives.integration.spec.ts` (the SQL: only pending live and
live_chat reports, the cast). **Read on dev 2026-11-17** (G4 of
[live-production](../frontend/modules/live-production.md#2-the-gates-each-with-its-evidence)): dev's
social-service printed `[LIVE_REPORT_AGE] pending=0` at :53 every hour since its start that day,
fourteen lines, its `debug` entry line before each.

### The first-live rules (L11)

`live_rules_acceptances`: one row per account, the version accepted and when. A start is refused
`403 LIVE_RULES_NOT_ACCEPTED` `{ rulesVersion }` unless the recorded version is at least
`LIVE_RULES_VERSION`, or the start carries `acceptedRulesVersion` EQUAL to it - which records it
(raised, never lowered), even if the start is then refused for another reason (rate, an open live):
the acceptance happened. Any other value (an older version, a string) is refused: a client showing
older rules has not shown these. Checked AFTER the mute and the association right, so a muted member
records nothing. `GET /api/lives/rules` tells the pre-live screen whether to show them. **Raise
`LIVE_RULES_VERSION` when the rules' TEXT changes**; every member then accepts once more.

**THE CLIENT (built, `LiveBroadcast` and `LiveBroadcaster.svelte`):** the pre-live screen reads
`GET /api/lives/rules` with the limits (either failing is the same "could not read" with its
Retry). While `acceptedVersion` is below `version`, a rules sheet (no harassment, nothing illegal,
moderators can cut, you are responsible: `live_rules_*`) replaces Start with "I accept the rules";
the start then sends `acceptedRulesVersion: version`, and only then. A `403
LIVE_RULES_NOT_ACCEPTED` (the version raised since the read) re-reads the rules and shows the sheet
again with `live_start_rules_not_accepted`; `LIVE_MUTED` keeps its own sentence.

### Hiding a chat message: the contract for WP-L6

The live chat is not built (WP-L6, another agent). What moderation needs from it, decided now so it
is built in rather than added:

- **Each chat line carries a server-assigned id** (uuid) and its author's account id, outside the
  ciphertext (the line is encrypted with the live key, so the server reads only the envelope).
- **The broadcaster hides a line**: `POST /api/lives/:id/chat/:messageId/hide`, broadcaster only,
  `404 LIVE_NOT_FOUND` for anyone else (the write rule of this API), idempotent. The server records
  the id in a per-live hidden set that goes with the live (a table cascading from `lives`, like
  `live_removed_viewers`), stops relaying the line, and broadcasts `{ type: 'live.chat.hidden', id }`
  so every viewer removes it. A hidden line is never served to a viewer who joins later.
- **A removed viewer cannot post**: the chat send checks `live_removed_viewers` and blocks, as the
  key does.
- **Staff reach**: a cut ends the chat with the live; a single line is reported as `live_chat`
  ([above](#a-reported-chat-line-wp-l8b)).

### What the client still owes (strings for Paraglide)

The cut screens, the `live_cut` bell row, the `LiveRefusalError.endReason` field, the admin queue's
live row and cut button and the `LiveEndReason` / `LiveRefusalCode` additions are BUILT
([the moderation client](../frontend/modules/live.md#the-moderation-client-wp-l8s-client-half-2026-10-19)).
What is left:

- **The ladder's screens** (WP-L8b; the three pushes and the two bell rows are
  [built](#the-three-pushes-a-broadcaster-gets-wp-l8b)): the two start refusals (`LIVE_BROADCAST_SUSPENDED` with its date, `LIVE_BROADCAST_WITHDRAWN`) and the
  pre-live screen reading `GET /api/lives/standing` are BUILT (2026-11-15,
  [the pre-live read](../frontend/modules/live.md#the-broadcaster-as-built)); in `/admin/moderation`, the standing on a live
  report, the withdraw button and the `live_chat` row with its integrity (`altered`, `key-rotated`
  and `unverifiable` shown with ONE weight, "not proven", [why](#a-reported-chat-line-wp-l8b)) are
  built too (`ModerationLiveBlock`, `ModerationChatLineBlock`), and so is the control lifting a
  withdrawal (2026-11-17, now also from the withdrawn list, with no report: 1.7.0, [the moderation client](../frontend/modules/live.md#the-moderation-client-wp-l8s-client-half-2026-10-19)).
  Nothing is left in code; the readings were all taken by 2026-11-18 ([S6](../device-verification.md#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)).

## Decisions of 2026-10-20: moderation, reactions, the audience

The user's answers to the open moderation questions. **The ladder, the 90 days, the reported line
and the reactions are BUILT (2026-10-21, server)**, and so is [the 24 h alarm](#the-24-h-alarm-on-the-live-report-queue-wp-l8b-item-e); the viewer cap is not - its staged lifting is
[its own entry](../backlog.d/lives-replay-chat-cap-and-polling.md#the-live-viewer-cap-24-seats-for-the-whole-host-lifted-in-measured-steps---the-owners-no-visible-ceiling-2026-10-21).

| Question | Decision | What it changes in what exists |
| --- | --- | --- |
| Strike policy | **Warning, then suspension, then withdrawal.** 1st abuse: a warning and the live is cut. 2nd: the right to broadcast is SUSPENDED. 3rd: the right is WITHDRAWN, **decided by staff** | **BUILT** ([the ladder](#the-strike-ladder-wp-l8b)). **A suspension lasts 30 days** (decided 2026-10-20) |
| Cut retention | **90 days** | **BUILT**: `LIVE_CUT_RETENTION_MS` is 90 days, as register row C20 says. **The ladder counts the cuts still on record: a rolling 90 days**, so an abuse older than 90 days is forgotten (decided 2026-10-20) |
| Automatic cut on N reports | **No** - staff cut by hand only | Matches the code (a live is never cut by a count); posts keep their own auto-hide at 5 |
| Response time to the stores | **24 hours on WORKING DAYS** for live reports (decided 2026-10-20) | **BUILT 2026-10-21**: the [hourly alarm](#the-24-h-alarm-on-the-live-report-queue-wp-l8b-item-e) names the oldest pending live report's working age at `error` once it is past 24 h |
| First-live rules text | **The posts' publication rules, no live-specific clause** | The sheet's four `live_rules_*` lines are live-specific. **No standalone "posts publication rules" text exists**: what posts are judged by is the terms of use, section 6 ([moderation-and-blocking](../moderation-and-blocking.md)); the sheet must show or link that text. **`LIVE_RULES_VERSION` is 2 since 2026-10-21** (the client sheet that shows it is #2170), so every member accepts once more |
| Viewer cap | **None wanted** ("Je ne veux pas de plafond") | The cap is 24 and stays in code until the [plan](../frontend/modules/live.md#uncapped-audience---the-plan-2026-10-20) is measured; it is the wish of L8 (2026-10-15) again, which the cap was the honest answer to |

### A reported chat line is kept until handled (REVERSES C2)

**Decided:** a chat message that is REPORTED is KEPT, encrypted, for staff, until the report is
handled, then ERASED; every other message vanishes with the live. This reverses C2's "no grace period:
a reported message is gone with its live", which was the lead's choice, not the user's. What it
implies - **BUILT 2026-10-21 as [a reported chat line](#a-reported-chat-line-wp-l8b)**, which settles each point below (the hard ceiling: 90 days):

- **The cascade must stop at a reported line.** `live_chat_messages` has a FOREIGN KEY on the live
  that CASCADES (C1), so the line must be COPIED into a table that does not cascade, at report time,
  with its author, its `clientId` and the report id. Erasure is then ONE rule on durable state: the
  report's handled flag, never a timer.
- **The line is read WITHOUT keeping the live key (chosen design, 2026-10-20).** The reporter's client
  hands over the plaintext it sees, and the server SIGNS what it received so staff can tell it from
  an invention; the live key still goes with the live row. The signature binds the plaintext to the
  live, the message's sequence and author, the sealed bytes the server holds and the reporter - and
  it proves only that this reporter submitted that text, never that the author wrote it. Server
  work (WP-L8b): the hand-over route, the signing key and its rotation, and a staff view that says
  "as reported by X". This gives the server plaintext it never had, so `message`
  entering a report is a privacy decision the terms and register row C20 must state.
- **A new report type** (`live_chat`, naming the live and the message, once per person per message)
  and a staff view showing the line to a moderator, who then reads text the server could not before.
  The terms, the privacy policy and register row C20 must say so.
- **"Until handled" has no upper bound.** Handled is a person's act; an unhandled report would keep a
  private message for ever. The 24 h commitment bounds it in practice, and a pending report older
  than that is the alarm (WP-L8b item e). **STILL OPEN whether to add a hard ceiling.**
- **An erased account** (the erasure statements) must also erase its kept lines and the copies tied
  to its reports, or the erasure is incomplete.

### The five reactions of 2026-10-20

**Decided:** heart, laugh, bravo (clap), fire and the canary chick (🐤). C8's "no sad, no angry" holds.
**BUILT (server, 2026-10-21): `LIVE_REACTION_KINDS` = `like`, `laugh`, `clap`, `fire`, `canari`**, and
`limits.reactionKinds` follows; the client set is #2170.
**C8 said these are "five of the post reaction set", and that is no longer true**: the posts' set
(`frontend/src/lib/posts/reactions.ts`) has no clap and no fire, so two kinds need new ASCII wire
names, labels, Noto pictures ([emoji](../frontend/emoji.md)) and an entry in `LIVE_REACTION_KINDS`;
`love` and `happy` leave the list. A burst of an old kind from an older client is then refused
`400 LIVE_REACTION_INVALID` - dev builds only today, so nothing in the field breaks.

## A deleted account

`LIVES_ERASURE_STATEMENTS` (social `account-erasure.ts`): a live the account broadcast is ENDED
(`erased`, unless already ended) and its broadcaster becomes `[deleted]` **in one statement**, so an
open live never carries the tombstone and the one-open-live index never sees two; the sweep deletes
its segments and row within one run. The account's place on another live's removed-viewer list is
deleted, and so are its `live_starts` rows and its live chat messages and reaction bursts on any
live (WP-L6, after `lives_broadcaster`: the lock order every chat write takes). The cuts OF its lives (`live_cuts`), its withdrawal row and its first-live rules
acceptance are deleted; a cut or a withdrawal it MADE as a moderator is anonymised (the decision
stays); a reported chat line it WROTE is anonymised and kept until handled or 90 days (WP-L8b). Lock order:
`lives` first, then `live_cuts`, the order a cut takes them. `broadcaster` and `viewer` were added to the shared account-column pattern
(`libs/contracts/account-reference-columns.json`) so the coverage spec sees both columns. Register
rows C19 and C20 ([register-of-processing](../compliance/register-of-processing.md)).

## The push to the followers (WP-L7, server half)

The user's question, 2026-10-19: *can a follower get "X est en live" the way they get "X a publie"?*
Decisions L5 and L10 of the [plan](../frontend/modules/live.md): a push ONLY to the followers of the
member or association broadcasting. **Widened for associations on 2026-11-07** (owner, decision 1 of
[engagement](../engagement.md)): an association's live now reaches everyone who can see it, as its
posts do; a member's live still reaches only their accepted followers. The heading keeps its name
because other pages link it. Built in `LiveAnnouncer` (`lives/live-announcer.ts`); **the
client half - the LIVE card in the feed and the app route the tap opens - is NOT built** (below).

| Question | Answer, and where it is decided |
| --- | --- |
| **When** | At the **first STORED segment**, not at `POST /api/lives`: a row alone has nothing to watch, and a start the client abandons (camera refused, app killed, an immediate end) would ring every follower for nothing. So a refused start, and a live ended before its first segment, are never announced. |
| **Once per live** | `lives."announcedAt"` (migration 094). Segment 0's CONFIRM stamps it in the SAME transaction, under the same row lock, as the segment itself (`WHERE "announcedAt" IS NULL`), and the push follows the commit. A repeat of segment 0, a reconnect, every later segment: the same stamped row, no second push. A NEW live (a new row) is a new announcement. No timer and no sweep: there is no second path to reconcile. |
| **Once per association per 6 hours** | WP-1b ([engagement](../engagement.md#wp-1b---one-announced-live-per-association-per-6-hours-built-in-the-same-pull-request)), since an association's live reaches its whole audience: the same claim transaction takes the association's slot, `associations."lastLiveAnnouncedAt"` (migration 139), by a conditional `UPDATE ... RETURNING` (NULL or at least `LIVE_ASSOCIATION_ANNOUNCE_INTERVAL_HOURS` = 6 old). No slot: the live is stamped all the same - never announced later - and nothing is pushed, with one `[LIVE_ANNOUNCE] <liveId> not announced: association ... announced a live at <time>, less than 6 h ago` at log level. A member's live has no such limit. An ARCHIVED association cannot start a live (`403 LIVE_ASSOCIATION_ARCHIVED`); one archived between its start and its first frame takes no slot (the `UPDATE` also requires `NOT archived`) and is not pushed, with one warn line. Segment 0's confirm locks the association (`FOR NO KEY UPDATE`) BEFORE the live, the account erasure's order, so the two never deadlock (pinned by the two-session case in `lives.integration.spec.ts`). |
| **The trade** | Stamp before send, as `PostAnnounceScheduler` does: a crash between the commit and the send loses ONE announcement (`[LIVE_ANNOUNCE] ... NOT announced` at warn when it is an error rather than a crash); the other order could repeat it. A failing announcement never fails the segment. |
| **An end before the send** | ONLY AN OPEN LIVE IS ANNOUNCED. The send follows segment 0's commit, so the live can end in between, and ONE fact answers it: whether the end had committed when the announcement read the live (`"endedAt" IS NULL`) - never how far the end's purge got. The live and its audience are read from ONE `REPEATABLE READ` snapshot (`LiveAnnouncer.send`): the live is open for both reads, or it ended and is NOT announced, with one `[LIVE_ANNOUNCE] <liveId> not announced: ended before its announcement was read` at log level (an expected case - a broadcaster ending at once - so not a warn). Before 2026-11-15 the two reads were separate and the row's existence decided: a live with no replay due is purged at its end, row included, and its announcement then read zero recipients - a push to nobody, logged as an announcement, which is what an intermittent failure of `lives.integration.spec.ts` showed (the test ended its live before the announcement had been read) - while an ended live whose row was kept (a viewer still seated, a replay due) was announced to everyone, a push opening `LIVE_ENDED`. Nothing is locked or written: an end never waits for an announcement, and a read-only snapshot cannot fail to serialize. The claim stays, an association's 6-hour slot included. |
| **Not awaited** | The ingest STARTS the announcement after segment 0's commit and answers without waiting for it, so segment 0 and its ingest slot (`LIVE_INGEST_MAX_CONCURRENT`) never wait on the audience query or the fan-out. Once per live is untouched - the claim is the commit, not the call. `LivesService` tracks the announcements in flight: `announcementsSettled()` resolves when they have (awaited at module shutdown, and by the integration spec before it reads a push - a proof, never a delay); a rejection reaching it would be a defect in `announce`, logged at error. |
| **The 2026-11-13 CI failure, explained** | An association's announcement pushed with `recipientIds: []` once in CI. Cause: the spec's `assoLive` ended the live without awaiting `announcementsSettled()`, and the audience query then joined the live's ROW, which the end's purge had deleted - zero recipients, logged as an announcement. Both halves were fixed by #3598 (the snapshot read, and the spec awaiting the announcement first). The order that once happened by chance is now taken by construction: `an association's live ended before its announcement was read is not announced to nobody` ends and purges first, then runs `announce` - `null` and no push, where the old query returned 0 and pushed. A test that ends a live without settling its announcement gets "not announced", deterministically, never a flaky push. |
| **Who** | `liveAudienceSql`: ONE visibility predicate (`liveVisibleToUserSql`, [the rule of a post](#who-may-watch-the-rule-of-a-post)) over two candidate sets. A member's live: the ACCEPTED `user_follows` rows of the broadcaster. A live AS an association: **every account** (since 2026-11-07, [engagement](../engagement.md#wp-1---an-associations-live-reaches-everyone-who-can-see-it-built)), so everyone the association's rules or membership reach is told, as an entity post's announcement does (`announceRecipientsSql(false)`) - following the association is no longer the door, and the member's own followers are still NOT told. Both minus the broadcaster, minus whoever the live is not VISIBLE to, minus either side of a block with the broadcaster and a viewer the broadcaster already removed: exactly who `assertMayWatch` lets in (read grants aside, which never notify). |
| **The name** | The association's `name`, or the member's display name from `PostNotificationsService.resolveDisplayName`. **A member with no name to give (no `users` row, or no name in it) is NOT announced** - `[LIVE_ANNOUNCE] ... NOT announced: broadcaster ... has no display name` at warn - rather than titled with the 64-hex user id, the fallback `resolveActorName` keeps for its other callers. A lookup that FAILED is a different outcome, classified where it happens: `resolveDisplayName` throws (only `null` means "no name"), and the one warn line carries that cause instead. Either way the claim is committed, so it is not retried. |
| **Bells** | `account_bells` (engagement WP-3, which replaced `association_push_mutes`): `live_started` is in `BELL_PUSH_KINDS` as a LIVE, applied by `PostNotificationsService` - the association's bell for its live, the broadcasting person's for a member's; withheld at `none`, pushed at `lives` and at the default ([social-service](social-service.md)). |
| **Notification levels** | The push's `contentKey` `social_live_started` is filed under the reader's **`posts`** category in chat-delivery (`push-category.ts`): the switch that silences the posts of the people you follow silences their lives too. No new category (it would need a settings row on the client). |
| **The pipeline** | `PostNotificationsService.pushNotice`: the same content mapping, icon rule (the association's logo, the member's face), mute and bounded per-recipient fan-out as `createNotifications`, sharing one private `fanOutPush`, but **no `post_notifications` row** - a live is deleted at its end (L3), so a bell row would be a 404 for ever after. |
| **Language** | Composed ON THE DEVICE from `contentKey`, as every social push since 2026-08-19: `notif_social_live_started_*` (Android, fr + en) and `notif.social.live_started.*` (iOS app and NSE, fr + en) - FR "X est en live" / "Appuyez pour regarder", EN "X is live" / "Tap to watch" - **the body is the live's TITLE when it has one** (owner, 2026-11-07: `contentArg`, which both natives already show as the body when non-empty; the title read by the announcer at the first stored segment, so an edit before it counts). The server's French `title`/`body` ride along for builds older than the key. Pinned by `push-content.spec.ts` and `nativeStrings.test.ts`. |
| **Payload** | `{ type: 'social', liveId, associationId?, deepLink: 'fr.emse.canari://live/<liveId>', contentKey, actorName, contentArg: <the title, or ''>, iconUserId or iconMediaId }` - `socialDeepLink` writes the link. |
| **The switch** | Nothing is sent unless `LIVE_ENABLED` is `true` (checked by the announcer itself, on top of the ingest route's own guard): open on both estates since the production flip of 2026-10-30, and the ingest that claims also sits behind `lives_mode`. |

Observed by `[LIVE_ANNOUNCE] <liveId> by <broadcaster> kind=member or association followers=<n> titled=<true or false>` (the harness shape, anchored at the line's end, names the whole line - until 2026-11-15 it stopped at `followers=` and matched no announcement);
for an association `followers=` is the whole audience reached (the field keeps its name because
`tools/cross-client-harness/srvlog.mjs` reads the line).

**The tap, and what the client still owes (WP-L7's other half, with WP-L5):** `appRouteForDeepLink`
(`frontend/src/lib/mobile/deepLinkRoutes.ts`) owns the `live` host and sends it to the FEED
(`/posts`), and `tauri.conf.json` declares it (Android's deep-link plugin drops an undeclared host)
with its intent filter in the committed `AndroidManifest.xml`, as #1635 did for the agenda hosts
(`deepLinkHostsDeclared.test.ts` pins both).
A build older than that change does not route the tap: Android opens the app and stays where it was,
and a link that reaches the hook lands on `/notifications` with the unknown-host warn. Owed: the
`live/<id>` case reading the id once WP-L5's viewer page exists; the LIVE card at
the top of the feed (L5) reading `GET /api/lives`; and the store builds carrying the new native
strings (an installed build without them shows the server's French wording, with a warn).

## Live chat and floating reactions (WP-L6)

Wanted by the user on 2026-10-19 (D5 of the [plan](../frontend/modules/live.md#decisions-of-2026-10-19)):
comments and floating reactions on a live, the chat **encrypted with the live key** (L4), **ephemeral**,
moderated **like posts** (D6: the broadcaster hides a message and removes a viewer, staff may act).
Designed and built 2026-10-19 by the lead on the user's instruction to take the decisions; each one
below is reversible and names its reason.

### The decisions

| # | Question | Decision | Why |
| --- | --- | --- | --- |
| C1 | **Storage** | **PostgreSQL rows** (`live_chat_messages`, `live_reaction_bursts`, migration 098), with a FOREIGN KEY on the live that CASCADES - not a Redis ring buffer | Every rule a chat needs is already a row rule here: the order is the live's row lock (C4), idempotence is a unique index (C5), the rate is a COUNT of durable rows (C6), the account erasure is two SQL statements its coverage spec sees, and the retention is the live row's own deletion (C2). A Redis list would need its own erasure scan, its own idempotence keys and its own expiry - three mechanisms the row gets for free. Redis stays what it is here: the seat counter. |
| C2 | **Retention** | **REVERSED IN PART 2026-10-20 by the user: a REPORTED line is kept until handled ([below](#a-reported-chat-line-is-kept-until-handled-reverses-c2)); the rest of this row is what the code still does.** **Erased with the live, at its end** - by the cascade when the live's row is deleted (at once at the broadcaster's end, or by the 30 s sweep). **No 24 h grace, no replay of the chat** | L3 (no replay): an ended live answers `410` to every read, so a kept message is one nobody can ever read again - except the server, which holds the live key. Keeping it would only serve a moderator reading a report after the end, and the report path (WP-L8) owns what it keeps. **The longest a message lives is the live (60 min at most) plus the purge** (seconds, or until the media store proves the segments gone - the row waits for that proof, lives.md "Deletion"). Database backups may hold the rows of a live that crossed a nightly dump (register C19). |
| C3 | **Transport** | **The manifest poll the viewer already makes, once a second**: `GET /api/lives/:id/manifest?chat=1&messagesAfter=<seq>&reactionsAfter=<seq>` carries a `chat` block. **Not the WebSocket gateway, and not a second endpoint** | ONE request per viewer per tick, not two: 24 viewers are 24 requests a second either way, each with an `auth_request` sub-request, and a sibling route would double both. The gateway (chat-delivery) routes MLS frames to DEVICES of CONVERSATIONS; a live's audience is a visibility predicate in social-service (spaces, blocks, removals) the gateway knows nothing of, so a WebSocket fan-out would need a per-viewer filter in a second service, a resubscription on every reconnect, and a catch-up read on HTTP anyway for a late joiner. The picture is already 5-10 s behind (option C), so the 1 s poll adds at most a second to a chat that is ahead of the video. No timer is added: the cursor is a sequence number (C4), so a lost poll loses nothing. The nginx limits are untouched: `/api/lives` limits only `PUT` per address (`lives_ingest`), and `limit_conn ... 24` is the SEGMENT location's alone. |
| C4 | **Order** | A **server sequence per live** - `lives."chatSeq"` for messages, `lives."reactionSeq"` for reaction bursts - incremented under the live's ROW LOCK in the same transaction that inserts the row | A `bigserial` would number rows in the order they START and commit them in any order, so a poller reading "after 10" while 10 is still uncommitted and 11 is visible would skip 10 for ever. Under the row lock, a sequence number is allocated and committed in one order, so any snapshot sees a gapless PREFIX and the cursor "the highest seq I was given" can never skip a row. The lock is the one every other write of a live takes (lives.md "The end is the row's state"), so a post also serialises against the end and a removal (C9). |
| C5 | **Idempotence** | The client's `clientId` (a uuid) is unique per `(live, author)`; a repeat with the same sealed bytes answers the stored message, other bytes are `409 LIVE_MESSAGE_CONFLICT`. A reaction burst carries a `burstId`, unique the same way | Durable state, never a clock (CLAUDE.md). A lost answer retried is the same row, not a second message. |
| C6 | **Rate limits, per account per live** | **3 messages per rolling 5 s**; **2 reaction bursts and 10 taps per rolling 2 s** - counted from the rows themselves under the row lock (the database clock), `429 LIVE_MESSAGE_TOO_FAST` / `429 LIVE_REACTION_TOO_FAST`, each with `retryAfterMs` - when the OLDEST row of the window leaves it, read from the rows by the database clock, never a constant | A count held in durable state, as the segment rate is. 10 taps per 2 s is 5 a second, faster than a thumb sustains; the client sends at most one burst per poll tick (1 s), so two per window leaves room for jitter. |
| C7 | **Reactions are aggregated by the SERVER** | A tap is never an event: the client sums its taps and sends ONE burst `{ burstId, counts: { like: 3 } }` per tick at most; the poll answers `reactions: [{ window, counts }]`, the sums of every burst since the cursor **per 2 s window** (`window` = the burst's age into the live in 2 s steps), minus the viewer's own bursts (already drawn by its own client) and minus bursts of accounts blocked either way | One aggregate per window per poll, whatever the audience: 24 viewers tapping produce one small object a second, never 24 x taps events. |
| C8 | **The five reaction kinds** | **The user's list of 2026-10-20 ([below](#the-five-reactions-of-2026-10-20))**: `like` ❤️, `laugh` 😂, `clap` 👏, `fire` 🔥, `canari` 🐤, drawn with the Noto SVG pictures every emoji uses ([emoji](../frontend/emoji.md)). `love` and `happy` (the first set) are refused `400 LIVE_REACTION_INVALID` | ASCII wire names (a new wire, so no accented key). Sad and angry are left out of a floating stream on purpose. Server: `LIVE_REACTION_KINDS`. |
| C9 | **Who may post** | Exactly who may WATCH (`assertMayWatch`: the rule of a post, not blocked with the broadcaster, not removed, the live open), **and not muted** (`403 LIVE_MUTED`, the account-level mute of [moderation](../moderation-and-blocking.md), the same code as a muted start). The ended and removed checks are **repeated under the row lock**, so a removal or an end that commits first is never overtaken by a message. **No seat is needed**: a seat is bandwidth, and a message costs none of it | "A banned or removed viewer cannot post" (user): banned is the account mute, removed is the broadcaster's per-live list. |
| C10 | **Blocks between viewers** | A viewer never receives the messages, or the reaction taps, of an account blocked either way (`blockedUserIdsFor`, filtered per poll) | As the feed hides a blocked author. |
| C11 | **Content** | **Plain text only**, at most **300 characters** (UTF-16 units, the client's to enforce before sealing - the server sees ciphertext). The server bounds the SEALED size: 29 to 928 bytes (12 IV + at most 900 UTF-8 bytes + 16 tag). **No link is rendered** (a URL stays text), **no mention in v1** (REVERSED 2026-11-09: [mentions](#mentions-in-the-live-chat-owner-2026-11-09)), no media | The server cannot read a message, so length and shape are the client's; the byte bound is what the server CAN hold. A rendered link or a mention would need the server to resolve something it cannot read. |
| C12 | **Encryption** | The message is sealed with the LIVE KEY (AES-256-GCM, fresh 12-byte IV): `iv + ciphertext + tag`, AAD `canari-live-chat-v1` `0x00` + the live id (16 raw bytes) + the `clientId` (16 raw bytes) + the author's account id (UTF-8). Built in `frontend/src/lib/live/liveChatCrypto.ts` (client PR), **reviewed adversarially 2026-11-17 (G7): sound, [below](#the-adversarial-review-of-the-chat-seal-g7-2026-11-17)** | The AAD binds a message to its live, its author and its idempotence key: a server (or a store) that served one author's ciphertext under another's name, or replayed it on another live, makes it FAIL to open, and the client drops it. Chat lines never reach the media store: they live only in social-service's database, beside the key that opens them, so **the seal gives NO confidentiality against anyone holding that database or its backups**, nor against social-service itself. What it gives is integrity of place and author. Reactions are NOT sealed: the server must add them up (C7), and a kind and a count say nothing a picture on the screen does not. |
| C13 | **A late joiner** | The first poll without `messagesAfter` answers the **newest 50 messages the viewer can SEE** - hidden ones and blocked authors are left out IN THE SQL, BEFORE the limit, so hides never empty a joiner's backlog - and a message cursor that is the live's highest seq (read before the rows, so nothing between is skipped; a row read twice is deduped by the client on `author:clientId`); **no reaction backlog** (`reactionsAfter` absent: the cursor only) | A reaction is a moment; a joiner sees the stream from now. |
| C14 | **Hiding a message** | `POST /api/lives/:id/messages/:messageId/hide`, by **whoever speaks for the live** (its broadcaster, or a holder of its association since 2026-12-02; after the end, staff close the open reports of a line (never on their own line, 403 `LIVE_CHAT_OWN_LINE`) and the holders hide a line whose row still stands without touching any report - decision 18 as narrowed on 2026-12-02; the answer's `closedReports` says how many it closed - [moderation-authority](../moderation-authority.md#lives-their-chat-cuts-and-replays) L4) **or staff** (`isContentModerator`: a platform admin, or a BDE member holding `MODERATE` - the posts' one moderator predicate, as WP-L8's staff cut uses). It ERASES the ciphertext (`sealed = NULL`, `hiddenAt` set) and gives the row a NEW sequence number, so every viewer's next poll carries a tombstone `{ id, seq, hidden: true }` and removes the line it drew. Idempotent; `404 LIVE_MESSAGE_NOT_FOUND` for a message not on that live; a caller who is neither is `404 LIVE_NOT_FOUND` (no oracle, as every write). **A live STAFF CUT and then purged** answers the broadcaster and staff its `410 LIVE_ENDED` `endReason: 'cut'` from WP-L8's `live_cuts` record (`LivesService.cutOf`), as every live route does | D6. Erasing rather than flagging: nobody may read it again, so nothing keeps it. Re-sequencing is what makes the cursor carry a hide without a second channel. **Removing a viewer and reporting are WP-L8's** (its own pull request), not duplicated here. |
| C15 | **The live ends** | Every chat route answers what the live's other routes answer: `410 LIVE_ENDED` WITH its `endedAt` and `endReason` (WP-L8's one `liveEnded`, so `cut` is told apart), and a write that reaches a live purged after a cut gets that `410 cut` too (`refuseIfCut`); the rows go with the live (C2) | One end, the row's (Q5). |
| C16 | **Push** | **None, except a mention (owner, 2026-11-09: [below](#mentions-in-the-live-chat-owner-2026-11-09)).** A live message notifies nobody | A live chat is read while watching; a push per message to 24 viewers is noise (CLAUDE.md). |

**What the chat seal does NOT protect, accepted and stated (review of #2136, 2026-10-19).** The
seal (C12) binds a message to its live, its author and its `clientId`, and nothing else:

- **The sequence number is not in the AAD**, so the server (which holds the key anyway) can
  REORDER, DROP or REPLAY messages - a replay under a new id is not drawn twice, since the client
  dedupes on `author:clientId`, but a dropped one is simply never seen.
- **A tombstone is not authenticated**: a hide is the server's word, and moderation is the
  server's job by design (C14). A client cannot tell a moderator's hide from any other removal.
- **The ciphertext length gives away the exact UTF-8 length** of the message (iv 12 + text + tag
  16, no padding).
- **Reactions are PLAINTEXT**: kind counts per member per 2 s window (C7, C12), which the server
  must read to add them up.

Unlike the segments, a chat line is never in the media store: it lives only in social-service's
database, next to the live key. The AAD binds a line to its live, its author and its `clientId`;
there is **NO confidentiality against whoever holds that database or its backups**, nor against
social-service.

#### The adversarial review of the chat seal (G7, 2026-11-17)

A fresh reviewer was given the code (`liveChatCrypto.ts`, `liveChat.ts`, the mention and report
paths of both sides, `live-chat-seal.ts`, `live-report-signature.ts`, `live-key-at-rest.ts`) and the
C12 row, not this page's reasoning. **Verdict: sound - every finding low or info.** No viewer, author,
database or backup holder, or viewer of another live can forge, re-attribute, move or re-key a line.
Confirmed against the code: the AAD reads one way (the author, the only variable field, comes last;
ids are lower-cased on both sides); the chat, segment and poster seals are domain-separated; a swap
fails GCM and the line is dropped; a reporter cannot frame anyone (the server opens the sealed line
and requires the reported text to equal it, and the report's MACs bind the report id); no `{@html}`,
every text in its own `<bdi dir="auto">`; no key, plaintext or ciphertext in a log.

| # | Finding | Severity | Disposition |
| --- | --- | --- | --- |
| C-1 | **The client drew any length that opened**: the server stores up to 900 bytes of text (it cannot count characters it cannot read), three times the composer's 300, and a line was drawn `whitespace-pre-wrap` - a modified client could fill the overlay with one line of line breaks | low | **Fixed**: 300 UTF-16 units is part of the v1 FORMAT (`LIVE_CHAT_V1_MAX_CHARS`), and a longer plaintext is `LiveChatOpenError('out-of-format')`, dropped like any line that does not open, and the app never SENDS one: the session and the composer apply that bound from the start, before `GET /api/lives/limits` answers, and never a larger one it answers (review of #3783); a line is drawn as one run (`whitespace-normal`), so line breaks collapse (`liveChatCrypto.test.ts`, `LiveChatPanel.svelte.test.ts`) |
| C-2 | **The declared mentions are not bound to the sealed text** (M2): an author may push up to 5 people not named in the line (the M4 rate holds: once per author per person per minute), and a token in the text that was not declared tints a viewer's line without a push | low | **Accepted, by design**: the server cannot read the line (C11), and M2 already calls the ids candidates. The push names the live, never the text |
| C-3 | **The report route confirms a guessed plaintext**: `LIVE_CHAT_REPORT_MISMATCH` against `201`, with no bound on mismatches | low | **Accepted**: who may report holds the live key and may open the line anyway; the guess gains nothing a viewer lacks. Each mismatch is logged once (`logMismatchOnce`) |
| C-4 | **Who wrote a line is the server's word**, and the kept proof of a reported line is an HMAC under a server secret | info | **Accepted, stated**: every key holder can seal under any author id; authorship is the authenticated `x-user-id` the server stores. Per-author signing keys would be a redesign |
| C-5 | One key seals segments and chat, so any viewer can produce a segment or a line that opens | info | **Accepted**: only server-side write authorisation (the broadcaster's `PUT`, the stored `authorId`) separates them, as C-4 says |
| C-6 | The broadcaster's client generates the key; a client that reused one across lives would let an earlier audience read a later live | info | **Accepted**: `generateMediaCek` draws 32 fresh bytes per live, and the live id in every AAD stops a line or a segment moving between lives |

### The contract

| Route | Who | Answers |
| --- | --- | --- |
| `GET /api/lives/:id/manifest?chat=1[&messagesAfter=<seq>][&reactionsAfter=<seq>]` | who may watch | the manifest plus `chat: { messages, messagesCursor, reactions, reactionsCursor }`. `messages`: ascending `seq`, at most 100 after the cursor (or the newest 50 without one), each `{ id, seq, authorId, clientId, sealed (base64), createdAt }` or a tombstone `{ id, seq, hidden: true }`. `reactions`: `[{ window, counts: { like?, laugh?, clap?, fire?, canari? } }]`. Pass each cursor back as is. Without `chat=1`, the manifest is unchanged. To a named reader the chat is withheld from, `messages` is always empty, `messagesCursor` the newest seq, and `withheld: true` ([who may watch](#who-may-watch-the-rule-of-a-post)) |
| `POST /api/lives/:id/messages` `{ clientId, sealed }` | who may watch, not muted, the chat not withheld | `201` the message. `400 LIVE_MESSAGE_INVALID` (not a uuid / not base64 / out of 29..928 bytes), `403 LIVE_MUTED`, `403 LIVE_CHAT_WITHHELD`, `409 LIVE_MESSAGE_CONFLICT`, `429 LIVE_MESSAGE_TOO_FAST` (with `retryAfterMs`), and the watch refusals (`404`, `403 LIVE_VIEWER_REMOVED`, `410`) |
| `POST /api/lives/:id/reactions` `{ burstId, counts }` | who may watch, not muted | `201 { burstId, seq }`. `400 LIVE_REACTION_INVALID` (an unknown kind, a count not 1..10, an empty burst), `403 LIVE_MUTED`, `409 LIVE_REACTION_CONFLICT`, `429 LIVE_REACTION_TOO_FAST` (with `retryAfterMs`), the watch refusals |
| `POST /api/lives/:id/messages/:messageId/hide` | the broadcaster, or staff (`isContentModerator`) | `200 { liveId, messageId, hidden: true }`, idempotent; `404 LIVE_MESSAGE_NOT_FOUND`, `404 LIVE_NOT_FOUND`, `410 LIVE_ENDED` |

The numbers (`chatMessageMaxChars`, `chatSealedMaxBytes`, the two rates, `chatBacklog`,
`reactionKinds`, `reactionWindowMs`) are in `GET /api/lives/limits`, from `live.constants.ts`.

### Mentions in the live chat (owner, 2026-11-09)

Wanted by the owner (*"Ce serait bien de pouvoir mentionner quelqu'un dans le chat dans un live"*); the
lead took the recommended, reversible options. **Reverses C11's "no mention in v1" and C16's "no push"
for a mention only.**

| # | Question | Decision | Why |
| --- | --- | --- | --- |
| M1 | **Who the `@` picker suggests** | FIRST the people the chat has shown (whoever wrote, whoever the broadcaster was told arrived, the broadcaster), THEN the accounts found by the shared name search and narrowed by `POST /api/lives/:id/mention-audience` (`liveMentionRecipientsSql('suggest')`). **THE PICKER OFFERS WHAT A CHATTER CAN ALREADY SEE** ([charter](../../principes.md), principle 1; 2026-11-15): the answer goes back to the caller for ids the caller chose, so it carries only the part of the audience read from profile facts - an association's reach, the spaces a member's live shares (`liveVisibleToUserSql`, `followers: false`) - and whoever wrote one of the newest `LIVE_CHAT_BACKLOG` lines still standing in this chat (the lines a viewer joining now is served, so every chatter reads their authors); plus the author's own blocks. The profile facts are a campus and the formations of a cursus: both are served on every profile and by the directory's filters, and no setting hides either. It carries NOT the fan-out's third-party clauses (a removal, a block with the broadcaster: review of #3233) and nothing read from who follows whom: who follows a person is theirs and the follower's to know. One statement, no branch on who the candidate is. **The cost, accepted**: on a member's live, a follower from outside the broadcaster's spaces is offered by the picker only once they have written; M3 still tells them when a line mentions them, and that answer never returns to the author: **the send's answer never depends on who was reached** - the fan-out is started after the commit and NOT awaited (`startMentionFanout`), so a line that addressed somebody answers after exactly the work of one that addressed nobody; a replica going down settles the fan-outs it owes (`onModuleDestroy`), and each logs its own outcome. Never someone who cannot see the live, the writers apart | A live has no list of who is watching on purpose (no route serves viewer ids), so "the people here" is the people the chat shows. The picker, the `@[id]` token, the parser and the chip are the ones every other surface uses; the picker's `roster` and a new `audienceFilter` option are all the live adds |
| M2 | **What a line carries** | The text keeps the stored token `@[<64-hex id>]` INSIDE the sealed message, and the client also sends `mentions: [ids]` in the clear beside it (candidates: at most 20 declared, the first 5 kept) | The server cannot read the sealed text (C11, C12), and opening it for every line would widen what the server does with a message: it opens one only for a reported line. The declared ids are CANDIDATES; the text is the client's, the audience the database's |
| M3 | **Who is told** | The candidates narrowed IN THE INSERT'S TRANSACTION (`liveMentionRecipientsSql`): they can see the live by the plain rule of a post (a named reader through a read grant is not in it), are not removed from it, and have no block either way with the author or the broadcaster; never the author. **The broadcaster can be mentioned** | One predicate, the announcement's, so a mention never reaches someone the live would hide from. Blocks and removals are asked under the live's row lock, so a removal that commits first is never overtaken |
| M4 | **Once, and not a flood** | One push per addressed person per LINE INSERTED - a retried send finds its row and tells nobody. The same author tells the same person at most once per minute on a live, counted from `live_chat_messages."mentionedUserIds"` (migration 154, the addressees of each line), never a clock | Idempotence is a durable row (CLAUDE.md), and the rate is a COUNT of rows like C6. 3 messages per 5 s to one person would otherwise be 36 pushes a minute |
| M5 | **The notification** | A push `social_live_mention` ("X vous a mentionné dans un live", the body the live's title or a fixed sentence), category `mentions` - the reader's own mention switch. **No bell row**: a live is deleted when it ends (L3), so a row naming it would be a dead link for ever (the rule of `live_started`). The tap opens the live through its `liveId`; an ended live answers as every ended live does. Sent after the commit, never throws: a failure is logged (`[LIVE_MENTION]`) and the line stands | One notice, the existing pipeline. Its own key and native strings (Android, the iOS app and its NSE, fr and en) because `social_mention` says "in a comment" |
| M6 | **Drawn** | A mention is the shared amber chip (`LiveChatMention`, a `span role="link"` - a line with actions is itself one button), tapped to open the profile; the line of the mentioned viewer is tinted with an edge (`mentionsViewer`). A `#word` stays text, a link stays text (C15) | Same look as every other surface; no motion |

**Left open.** A mention costs 67 of the 300 characters (the token is counted in the text). **An
older build draws the raw token** (review of #3233): a `1.5.4` build up to the one before mentions
renders a line's text as is, so its viewers read `@[<64 hex>]` where a newer one draws the chip. The
text is sealed, so the server cannot rewrite it; the only lever is `LIVE_MIN_CLIENT_VERSION`
(`x-canari-client-version`), which would shut those builds out of every live - not taken, an owner's
call, and the cost lasts as long as such builds still open lives. If live
replays are ever kept ([backlog](../backlog.d/lives-replay-chat-cap-and-polling.md#live-replays---a-finished-live-is-kept-three-days-and-shown-as-a-canareel-owner-2026-11-07-designed-and-decided-2026-11-09-built-on-since-2026-11-19-the-readings-owed)), the
notification would need to open them. **Privacy.** The declared ids sit next to the sealed line and go
with it (C2); the register of processing needs no new row. Client:
[live](../frontend/modules/live.md#mentions-in-the-chat-owner-2026-11-09).

### An erased account, and a single message reported

**An erased account's messages stay on the screens that drew them, accepted (review of #2131,
2026-10-19).** The erasure DELETES the rows (no copy is left on the server, and a joiner never
sees them), but it emits no tombstone: a tombstone needs a new sequence number under each live's
row lock, one per message, inside the erasure's transaction. A viewer who already drew such a
message keeps it until it closes the viewer - as long as the live - and nothing can fetch it
again. **Reporting ONE chat message** is `contentType: 'live_chat'` since 2026-10-21 ([a reported
chat line](#a-reported-chat-line-wp-l8b)).

### The row lock, extended

A message, a reaction burst and a hide take the live's row lock (`SELECT ... FOR UPDATE`) FIRST,
like the ingest's two steps, the end and a removal; none of them calls another service inside the
transaction. **The lock is now taken by every chat write**, so an ingest may wait behind a few of
them: each is a few statements with no network in between, bounded by the rates of C6 (24 viewers at
full rate are about 40 short transactions a second on one row, at the worst). **Measured on dev on
2026-11-17 (G8), below: the contention is real only far past the C6 ceiling, and even there it never
cost the ingest a segment.**

#### The G8 reading (dev, 2026-11-17)

A web broadcaster (the app's own, a fake-camera Chrome seat, 2 s segments) on air for 14 minutes; two
web viewers of two other accounts, the live open in the app, each posting chat lines sealed in the
v1 format and reaction bursts from the page (`tools/live-bench/chatload.js`, which also times the
app's own segment `PUT`s); dev's PostgreSQL sampled every 200 ms for backends of `auth_db` WAITING on
a lock while running a `lives` statement (`pg_stat_activity`, read-only). Every chat line opened on
the other viewer (no line dropped). The workstation and the route are dev's.

| Phase | Chat writes | Segment `PUT` (ms, p50 / p95 / p99 / max) | `LIVE_SEGMENT_TOO_FAST` | Chat `429` | Samples with a lock waiter |
| --- | --- | --- | --- | --- | --- |
| A - just past the ceiling, 5 min (12:31:05-12:36:11 UTC): each account a line every 1 s and a burst every 0.5 s, so 3 tries a second per account against the 1.6 C6 lets through (3 lines per 5 s, 2 bursts per 2 s) | ~6 a second (323 lines and 528 bursts stored) | 150 / 233 / 365 / 371 - **196 PUTs from the live's start (12:29:34), so the first 91 s carry no chat**; the 371 ms max was already there before the chat began (34 PUTs then: 166 / 365 / 371 / 371) | 0 | 286 `LIVE_MESSAGE_TOO_FAST`, 690 `LIVE_REACTION_TOO_FAST` | 3 of 1579, at most 1 waiter, at most 1 ms |
| B - overdrive, 5 min (12:36:23-12:41:19): a line every 0.2 s and a burst every 0.15 s per account - lines 5 times A's rate, bursts 3.3 times, ~23 tries a second in all, about 7 times the 3.2 a second C6 lets the two accounts through | ~23 a second, 87 % refused (346 lines, 563 bursts stored) | 158 / 256 / 717 / 912 (148 PUTs, all `200`) | 0 | 2603 and 3370 | 27 of 1480: two pile-ups of about 2 s with up to 8 waiters, at most 399 ms sampled; otherwise none |
| C - no chat, 2 min (12:41:34-12:43:45) | 0 | 141 / 209 / 239 / 239 (66 PUTs, all `200`) | 0 | - | 0 of 740 |

**What it says.** At the rate C6 lets through, the chat costs the ingest nothing measurable. Past it,
**a refused write still takes the row lock** - the window is COUNTED under the lock (C6) - so a client
that ignores `retryAfterMs` at about 7 times what C6 lets through contends with the ingest for what
it is refused; the worst ingest seen was 912 ms against a 2 s segment, with no segment refused or
lost. The app's own client sends at most one burst per tick, and nobody types five lines a second,
so that load is a modified client's. The lock samples are sliced by these timestamps; the segment
counts of B and C are exactly their phases (the probe was reset at each start), A's are not (above). **Not read:** more than two chatting accounts at once (the rig had
two free seats besides the broadcaster; phase B's 23 writes a second is about half the 24-viewer
worst case above), and the cause of the two pile-ups (the sample shows waiters, not which statement
held the row).

The account erasure deletes the account's messages and bursts AFTER `lives_broadcaster` (the
lives-then-rows order every chat write takes), so an erasure and a message on the account's own live
wait for each other rather than deadlock. A message whose transaction commits after the erasure's
DELETE was not visible to it and survives - until its live ends (C2).

## The migration: `091_lives.sql`

Four new tables (`lives`, `live_segments`, `live_removed_viewers`, `live_starts`), nothing existing
changes; idempotent (applied twice by the integration spec), and
`synchronize` against it changes nothing on a live table (asserted). User ids are `varchar(255)`.
No foreign key to `associations`: an association deleted during a live leaves a live that still ends
and is still deleted.

`094_live_announced_at.sql` adds `lives."announcedAt"` and, in the same step that creates the column,
stamps every existing row with its start; a re-run touches nothing. Nothing sweeps for unannounced
lives - only segment 0's confirm claims one - so what the backfill changes is narrow: a live caught
MID-START by the deploy (row written, segment 0 not yet confirmed) is never announced. 094 because it
is the next free number on `main` (093 its highest on 2026-10-19).

`097_live_moderation.sql` (WP-L8): `endReason` accepts `cut` (the CHECK dropped and re-added, the
same definition every run), and two new tables, `live_cuts` (no foreign key to `lives`: it outlives
the row on purpose) and `live_rules_acceptances`. Applied twice by the integration spec, and
`synchronize` changes nothing on them (asserted). 097 because `main` ends at 094, #2116 holds 096
and #1940 is renumbering into the space below it (2026-10-19).

`099_live_strikes_and_reported_chat_lines.sql` (WP-L8b): `live_cuts.strike` (`smallint NOT NULL
DEFAULT 1`, so existing cuts are strike 1, CHECK `>= 1`), and two new tables,
`live_broadcast_withdrawals` (one row per account) and `live_chat_reported_lines` (foreign key to
`content_reports` ON DELETE CASCADE, none to `lives`). Applied twice by the integration spec, and
`synchronize` changes nothing on them (asserted).

`110_live_key_at_rest.sql`: `lives."liveKeyCiphertext"` (text) and `"liveKeyVersion"` (smallint),
`"liveKey"` made NULLABLE (the previous release's replica still writes it during the rolling
deploy), the partial index the backfill reads, and the two CHECKs ([the live key at
rest](#the-live-key-at-rest)). Additive; existing rows satisfy both CHECKs as they are; the sealing
of those rows is the sweep's, not this file's. Applied twice by the integration spec, and
`synchronize` changes nothing (asserted). 110 because 106-109 were held by open pull requests on
2026-10-22.

## What is not proven

- **A scripted broadcaster on dev, through nginx, media-service and Garage, is READ (WP-L1,
  2026-10-19)**: two phones as broadcasters, three viewers at a time, ~2 200 segments, 0 refusals;
  a segment `GET` is ~0.1 s to first byte then ~4 Mb/s on dev's route
  ([live](../frontend/modules/live.md#wp-l1---measured-2026-10-19)). Not read: many viewers, and
  production's route.
- **Nothing on a phone, nothing through the HOST proxy, nothing on a real media-service and Garage**:
  the specs are a real PostgreSQL with an in-memory store, a real Redis for the seat script,
  media-service unit specs over a fake bucket, and the HTTP client over a fake transport; the nginx
  cache was read on its own image against a stub upstream (above). The first reading is a dev deploy
  plus a scripted broadcaster and a few viewers, checking `X-Canari-Cache` and media-service's log.
- **The cap's three figures are an outside-client measurement, a bench and a guess**: the egress
  was measured from one workstation (campus viewers unmeasured), the bitrate on Chrome and Safari
  rather than in the app WebViews, and the 0.8 share is a planning choice. **Dev and production count
  their seats apart** (each estate has its own Redis) while sharing the link; dev's audience is the
  testers, so it is accepted, not solved. A seat is per ACCOUNT per live: two devices of one account
  on one live cost two copies and one seat (the choice, above). **The cap is advisory against a
  client that does not poll** (above): the per-address nginx bound is what holds then.
- **Whether CrowdSec on the host reads a campus audience as a crawl** (above): a DSI question.
- **A store that outlives its own timeout** is no longer left behind: while the live lasts it is
  under the live's prefix and the end's purge takes it; one that lands after the purge is a folder
  with no row, which the next sweep's reaper takes. What is not proven is the reaper against a real
  Garage listing (the delimiter listing is exercised on a fake bucket).
- **The ingest semaphore is per instance.** social-service runs one replica (two for a moment during
  a rolling deploy); a second permanent replica would double the bound.
- **The live chat (WP-L6)** is proven on a real PostgreSQL (`lives.integration.spec.ts`: fifteen
  writers racing a poller - every seq once, gapless; a removal and an end committed past the watch
  check refused under the lock; a hide reaching a cursor as a tombstone; the purge taking every row;
  the erasure), and READ on dev through nginx with the app's own broadcaster and two web viewers
  under an ingest sharing the row lock ([the G8 reading](#the-g8-reading-dev-2026-11-17)); not
  read: more than two chatting accounts at once.
- The 60 s window, the 4 MiB bound, the 30 s seat lease, the 2.5 Mb/s budget and its 1.5 margin, and the one-second
  segment floor were planning figures; WP-L1 read them on dev (above) and none needed to move.

## See also

- [live](../frontend/modules/live.md) - the plan, the decisions, the work packages
- [reels](reels.md) - the server model this copies (state is the row, blobs then row, a `try` per item)
- [media-streaming-upload](media-streaming-upload.md) - the 8 MiB body invariant the segment bound sits under
- [account-erasure](../account-erasure.md)
