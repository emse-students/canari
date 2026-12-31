# Lives: viewers, seats and the segment cache

## Purpose

What serves a live to its audience: the nginx cache for segments and previews, the seat cap that bounds the host's uplink, the viewer
count and the arrival lines. Titles, the preview image and the follower push are in [lives-preview](lives-preview.md). The row, key, ingest and deletion are in
[lives](lives.md); chat in [lives-chat](lives-chat.md); the cut and strikes in [lives-moderation](lives-moderation.md).

## Where it lives

| What | Where |
| --- | --- |
| Segment route (canonical path only) | `apps/media-service/src/media/live-segments.service.ts` (`isCanonicalSegmentPath`), media route `GET /media/public/live/:liveId/:name` |
| nginx cache, zones and limits | `infrastructure/local/Dockerfile.frontend`; asserted by `.github/scripts/tests/live-segments-route.test.mjs` |
| Seats, arrivals, counts (Redis Lua) | `apps/social-service/src/lives/live-seats.ts`, used by `lives.service.ts` |

## How it works today

### The segment fetch is the same request for every viewer

A segment is ciphertext under the live key; its URL is two uuids, the second chosen at random by the server at ingest and learned only from
the manifest. What protects a live is the KEY and the MANIFEST (both served by social-service under [the watch rule](lives.md#who-may-watch-the-rule-of-a-post)),
not the fetch, so the fetch can be identical for everyone and a cache can answer it.

- media-service `GET /media/public/live/:liveId/:name` streams `live/<liveId>/<name>` from the live segment store (the `garage-live` node,
  bucket `canari-live`, never backed up, [live replays](../live-replays.md)); no token, `LIVE_ENABLED` checked, no `Cache-Control` of its own.
  It answers the CANONICAL path only (both uuids lower case, the raw path exactly `/api/media/public/live/<liveId>/<name>`, no trailing slash, no
  query, no percent-encoding) and 404s any other spelling before the store is asked.
- nginx `proxy_cache_path ... keys_zone=live_segments` (512 MB, `inactive=2m`, `use_temp_path=off`). `location ^~ /api/media/public/live/` owns the
  whole prefix, so nothing under it falls into `/api/media/public/` or the `.mjs` location; ONE nested regex on the canonical shape is the cached
  location, everything else under the prefix is a JSON `404` from the guard.

Rules of that location (each one a line whose loss turns the cache off silently; `live-segments-route.test.mjs` asserts every one):

- `proxy_buffering on` inside the location, because it is off server-wide and nginx never caches an unbuffered response.
- `proxy_cache_key $uri` and `proxy_pass http://$target_media_service$uri`, so a query string is neither in the key nor forwarded and `?x=<random>`
  cannot bust the cache.
- `proxy_cache_lock on` (10 s), so viewers arriving together wait for the first fetch.
- The cookie, `Authorization`, `Origin`, `Range`, `If-Range` are cleared and the four trust headers reset, so the upstream request is the same for
  every viewer; a range is answered from the cached whole (`206`) because of `proxy_force_ranges on` (media-service sends no `Accept-Ranges`).
- The regex ends in `\z`, never `$`, because PCRE's `$` also matches before a final newline and `$uri` is decoded, so `%0A` would write a raw LF
  into the upstream request line (written `\\z` inside the Dockerfile's `printf`).
- `proxy_cache_valid 200 2m` and `404 10s` with `inactive=2m`, so the ciphertext of an ended live is gone from this disk two minutes after its last fetch.
- Upstream `Cache-Control`, `Expires`, `Set-Cookie`, `Vary` are ignored and hidden; the client sees `private, max-age=120`: `private` so no shared
  cache (host proxy, CDN) keeps a segment, two minutes so a viewer's HTTP cache does not keep the ciphertext of an ended live.
- CORS as nginx's own API errors (the three WebView origins, credentials, `Vary: Origin`), CSP and security headers restated (`add_header` replaces
  the inherited set), `limit_except GET`.
- Rate: `lives_segments` 30 r/s burst 60 per address answering the JSON 429. Bytes per address, because `limit_req` counts requests:
  `limit_conn lives_segments_conn 24` (the viewer cap, so a full audience behind one campus address is never refused) and `limit_rate 750000`
  (6 Mb/s per fetch, twice a viewer's bitrate, so a player can catch up). One address is bounded at 24 x 6 Mb/s = 144 Mb/s, a COARSE protection against
  ~1 Gb/s, not the uplink budget; the seat cap is that. Refusals log at `warn` (`limit_conn_log_level`, `limit_req_log_level`).
  The test asserts `limit_conn` equals the cap, `limit_rate` >= 2 x the bitrate and the product <= twice the live share, from `live.constants.ts`.
- `X-Canari-Cache: HIT|MISS` on every answer.

The cache saves media-service and the store (one read per segment per two minutes); it saves no byte of the uplink, which is what the cap is for.
The test RUNS nginx's location selection order (exact, longest prefix, `^~`, nested before regexes, regexes in file order) over a set of path
spellings rather than grepping for the fix, and matches the regex with PCRE `$` semantics.

### The viewer cap

The owner wants NO visible audience ceiling; the cap is a TEMPORARY TECHNICAL BOUND (the host's uplink), never a product rule. Nothing may be built on
the "live complet" screen (no waiting list, no "full" badge); it exists only until the cap goes, [the plan](../frontend/modules/live.md#uncapped-audience---the-plan-2026-10-20).

```
cap = floor(LIVE_HOST_EGRESS_BPS x LIVE_EGRESS_SHARE / LIVE_VIEWER_BITRATE_BPS) = floor(90 Mb/s x 0.8 / 3 Mb/s) = 24, across EVERY live at once
```

All three constants are in `live.constants.ts` and served by `/limits`; the egress is the figure to replace first (basis:
[realtime-media-feasibility](../infrastructure/realtime-media-feasibility.md)).

**A seat** (`live-seats.ts`): a sorted set member `<liveId>:<viewerId>`, score the Redis clock of the last
renewal, written twice by the same script: into the host's set `live:seats` (it keeps the cap: `ZCARD`, O(1)) and into the live's OWN set `{live:seats}:live:<liveId>` (`liveSeatsKey`, `PEXPIRE` of one lease), so a live's count never walks the estate's seats. The key read (`GET /:id`) takes a seat and every manifest poll renews it, in ONE Lua
script: sweep seats older than the lease (30 s), then grant if the viewer holds one or the count is under the cap. The script makes the check and write
atomic across instances and uses Redis's own `TIME`. The seat is taken AFTER the watch rule, so a blocked, removed or ended answer is never masked as
"full"; the broadcaster takes none; a message costs no seat. `live-seats.spec.ts` (real Redis, `SOCIAL_IT_REDIS_URL`) proves 40 simultaneous takes at a cap
of 5 grant exactly 5.

### No seat is taken on a closed live (2026-11-15)

An end, a cut, an erasure and a removal are written in PostgreSQL while seats live in Redis; a seat taken between a viewer's check and an end's
commit would count against the cap for a live that is over until its lease lapsed. The fact is therefore carried to where the decision is made:
PostgreSQL stays the truth, Redis holds three sets derived from it, in the seats' slot:

| Set | Holds | Written by |
| --- | --- | --- |
| `{live:seats}:open` | lives a seat may be taken on | the start, and every segment while its reservation stands (`OPEN_LIVE_LUA`) |
| `{live:seats}:closed` | lives that ended and are not purged yet | every end, through `purgeEnded` (`CLOSE_LIVE_LUA`) |
| `{live:seats}:barred` | `<liveId>:<viewerId>` per removed viewer | a removal (`BAR_VIEWER_LUA`), and the open, from the database |

- `TAKE_SEAT_LUA` answers `{2}` when the live is not in `open` and `{3}` when the viewer is barred, writing nothing, so a refused take never pushes another
  viewer over the cap. Redis says THAT it refused; the service then asks the watch rule again, which throws the typed refusal (`410`, `403`, `404`);
  if the row still allows the viewer the answer is `503 LIVE_SEATS_UNAVAILABLE`, never "full".
- `purgeEnded` begins with the close (live into `closed`, out of `open`, its bars gone; for a cut, an erasure or a row-less folder also its seats). An
  ordinary end keeps the seats, the drain waits for them. The scripts are idempotent and every sweep resends them.
- `OPEN_LIVE_LUA` refuses a live found in `closed`, so the broadcaster's write needs no lock around Redis: a segment that lost to an end reopens nothing.
  The ingest sends it between reservation and confirm, awaited before the reservation is released, never failing a segment.
- `FORGET_LIVE_LUA` runs when the purge deletes the row (the watch rule refuses it from then on). No entry of the three sets expires on a timer.
- Absence refuses: a Redis that lost its data seats nobody, and the broadcaster's next segment (every 2 s) reopens the live with its removals re-read
  from `live_removed_viewers`. A stalled broadcaster's live stays closed to new viewers until a segment lands or the silence sweep ends it.
- The first `LIVE_SEATS_UNAVAILABLE` of a live is logged as an error, later ones are counted, and the first seat granted again reports the count.
- Not closed, by design: a take that passed its check before an end and reaches Redis before that end's close is seated like a poll a moment earlier
  (a cut's or erasure's close frees it; an ordinary end's purge waits at most the lease); a bar outlives its row when a removed viewer's own account is
  erased and recreated (the removal holds, logged at ERROR once per live per instance because the service cannot tell it from a defect); close or bar
  failing (Redis down) logs a warning and a late seat lasts its lease.
- Two builds side by side across the first deployment that shipped the sets refuse viewers served by the newer instance on a live whose segments all reached
  an older one, for the length of the rolling replace plus one segment; later builds all write the sets.

Proven in `live-seats.spec.ts` (unknown or wiped live refuses and writes nothing; no take after close, renewal included; open after close reopens nothing; a
bar frees the seat and survives a reopen; forget removes one live only) and `lives.integration.spec.ts` ("a take that lands after an end, a removal, or a
loss of Redis").

### The viewer count

The count of viewers is shown to viewers and the broadcaster alike, EXACT and not rounded (with at most 24 seats a bucket wide enough to hide one arrival makes
the number useless and only moves the tell to the edge of the bucket). A viewer is a SEAT: accounts, not devices; the broadcaster is never counted; a block
between two viewers hides neither from the other's count (a number names nobody). No second tracker: it is read from the live's own seat set.

- A viewer's poll: `TAKE_SEAT_LUA` answers `{1, seated, watching}`, counted in the SAME script as the grant after the sweep (`ZCARD` of the live's set).
- The broadcaster's poll (`chat=1`): `COUNT_LIVE_SEATS_LUA`, read-only, one `ZCOUNT` over the lease. The key read shows no count (`viewerCount` is asked by the manifest only).
- Members are read inside the script and only a number leaves Redis; `lives.integration.spec.ts` asserts no manifest carries another viewer's id.
- If the count cannot be read, a viewer's take fails closed (`503`); the broadcaster's `watching` is `null`, logged at error (`[LIVE_SEAT] ... the viewer
  count did not answer`), because a display number must not take down its chat poll.
- The release, the bar and the releasing close remove the member from both sets; the close and the purge delete the live's set; a lapsed seat leaves the host's set at the next take of ANY live and the live's at the next take of THAT live. `live-seats.spec.ts` keeps the two in step against a real Redis.
- Rolling deploy: an old replica writes only the host's set, so displayed counts are off for one lease; the end's purge counts with `COUNT_LIVE_SEATS_PURGE_LUA` (the larger of both views) and a releasing close walks the host's set by prefix, so neither frees nor deletes anything under an old replica's viewers.

### The lease gate

A manifest poll used to run the whole watch rule (up to 7 statements, [live-scaling](../frontend/modules/live-scaling.md#4-the-follow-ups-this-design-writes-and-does-not-build) F2). Now the FULL check stamps the viewer and the polls inside the lease skip it.

- **The stamp** (`STAMP_VERIFIED_LUA`, set `{live:seats}:verified:<liveId>`): written by `takeSeat` after every seat it takes, only if the viewer holds the seat in the same evaluation; the score is Redis's clock, plus a `#w` member when the chat is withheld from the viewer. The gate compares scores, not keys.
- **The gate** (`GATE_SEAT_LUA`, `LiveSeats.gate`): one script, no cap check (it never takes a NEW seat): the live open, the viewer not barred, the seat and the stamp both within the lease. It renews the seat in both sets and counts as the take does. Polls do NOT renew the stamp, so the full check runs at least once per 30 s whatever the viewer does.
- **What replaces the rule** (`lightManifestRow`, one statement): `nextIndex`, `lastSegmentAt`, `endedAt`, the two chat counters, and whether THIS viewer was removed. An ended live or a removed viewer falls through to the full check, which throws the typed 410 or 403, so both stay immediate even if Redis was never told.
- **What takes a lease to show**: a block, a space change, a grant (decision O-6); a failed arrival note is retried at the next full check.
- **Failure shapes**: no seat, no stamp, a stale one, a closed live, a bar, an unreadable reply or a Redis that does not answer all mean "run the full check", which then refuses with its own typed 503. A stamp that cannot be written costs the next poll its full check, never an admission; a replica without the stamp writes none, so its viewers fall through.
- Proven in `live-seats.spec.ts` (real Redis) and `lives.integration.spec.ts`.

### The shared tail

- **The segment window** (`LiveTailCache`): the newest `LIVE_MANIFEST_WINDOW` segments are read once per `nextIndex` and shared by the live's viewers; `from` inside the window is a slice. `nextIndex` comes from the poll's own row, the ingest inserts the segment in the transaction that bumps it and a row never changes, so there is no time-to-live. Concurrent misses share one load; a failed load is forgotten; 256 lives at most.
- **The chat block**: `lives.chatSeq` and `reactionSeq` (the highest number assigned) ride the poll's row. A cursor already at them has nothing after it, so an idle poll reads no message row, no reaction row and no block list (`BlockedSource` is a loader, called once, only when a row must be filtered); a joiner's cursors come from the same counters. The block filter stays on the server.
- Measured: an idle poll with the chat block is **7 statements before, 1 after** (3 on the once-a-lease full check). `tools/live-swarm` ([README](../../../tools/live-swarm/README.md)) gives the rest.

### The poll interval the server tells

The manifest carries `pollAfterMs` (`livePollAfterMs`, a pure function of the viewer count, `LIVE_POLL_TIERS`): 1 s up to 100 viewers, 2 s up to 300, 3 s above. The client waits that long (clamped to 0.5-5 s, `liveManifestPoll.ts`) and gives it to its buffer policy; a broadcaster's chat loop follows the same field. A server that sends none (an older server, or an installed 1.8.6 app) leaves the 1 s default, so no installed client changes behaviour. Chat and reactions ride the poll, so above 100 viewers they arrive up to 2-3 s later: a reversible choice (one constant), not yet measured.

### Arrival lines

Arrivals are VISIBLE to every viewer (a deliberate exception to "a count, never an identity"): no route answers the list of who watches now, and the count
is unchanged. Recorded in Redis only, no table: per live a set of who arrived (`live:{<id>}:arrived`, the dedupe), a counter and a log of the newest 100
(`live:{<id>}:arrivalseq`, `live:{<id>}:arrivals`; the live id is a hash tag). `NOTE_ARRIVAL_LUA` is one script (`SADD` is the dedupe, so a lapsed and retaken
seat announces nobody twice). Every key expires 6 h after its last take and `purgeEnded` deletes them.

- Written by `LivesService.takeSeat`, after the watch rule: a removed, blocked or hidden-from viewer is never noted; a reader the chat is withheld from is
  never noted and served no arrival fields; a platform admin entering a reported review-cohort live through the cohort exception is not in the audience and
  is announced to nobody; the broadcaster takes no seat; a reader never sees their own arrival.
- At read (`readArrivals`, per reader): an account blocked either way and a viewer the broadcaster removed (whenever) are dropped.
- The rate is a count: a poll names at most `LIVE_ARRIVALS_PER_POLL` (3) and folds the rest into `arrivalsMore`; the cursor (`arrivalsAfter` /
  `arrivalsCursor`) passes everything read; one poll reads at most 50; a first poll reads only the log's top (a joiner is told no history).
- It rides the chat block of the manifest poll (`chat=1`): `arrivals: [{ userId, seq }]`, `arrivalsMore`, `arrivalsCursor`. NOT SEALED (the server observes an
  arrival itself and holds the key anyway). If Redis does not answer, the fields are omitted and logged `[LIVE_ARRIVAL]` at error, the first failure of an
  outage per operation per live at ERROR and later ones counted, closed by that operation's next success with one recovery line; a failed note never fails
  the seat. The block list is read once per poll by the controller.
- Tests: `live-seats.spec.ts`, `lives.integration.spec.ts` ("the arrival lines"), `lives.controller.spec.ts`.

## Rules in force

- The cap bounds the host's uplink and is temporary, because the owner wants no visible audience ceiling and the technique must follow.
- A cached location is asserted by running nginx's selection order, because a grep for the fix cannot see a spelling that falls into another location.
- The live key leaves only through the seated `GET /:id`, because anything else would open the stream and the chat to someone without a seat.
- A refused take writes nothing, because even an instant's seat on a closed live counts against the cap.
- A seat count is never made up: failing closed beats a count from nothing.
- Idempotence is a durable stamp or a Redis `SADD`, never a timer, because a clock deciding a count is wrong.
- An outage is logged at error once and counted after, so a flooded log never hides the next fault.

## How to verify

`live-segments-route.test.mjs` (nginx), `live-seats.spec.ts` (real Redis), `lives.integration.spec.ts` (real PostgreSQL), `lives.controller.spec.ts`,
Logs: `[LIVE_SEAT]`, `[LIVE_ARRIVAL]`.

## See also

[lives](lives.md) - [lives-chat](lives-chat.md) - [lives-moderation](lives-moderation.md) - [lives-preview](lives-preview.md) - [live (client)](../frontend/modules/live.md) -
[engagement](../engagement.md)
