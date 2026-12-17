## P2 - Lives: replay, chat, viewer cap, moderation, broadcast and polling

target: 1.11.1

Consolidated by chantier (owner, 2026-12-14). Readings that carry the `Reading owed - ` title stay separate entries.

### `LIVE_HOST_EGRESS_BPS` (90 Mb/s) rests on the workstation's path, not on the host: re-derive it and the 24-seat cap

**Wrong:** `LIVE_HOST_EGRESS_BPS = 90_000_000` (`apps/social-service/src/lives/live.constants.ts`) and every
figure built on it (the 24-seat `LIVE_VIEWER_CAP`, arithmetic A and B1 of
[live-scaling](../frontend/modules/live-scaling.md#the-arithmetic), the cap row of
[lives](../services/lives.md), S2 of [live-production](../frontend/modules/live-production.md)) come
from a plateau measured from ONE workstation. The measurement of 2026-11-17
([realtime-media-feasibility 4](../infrastructure/realtime-media-feasibility.md#4-network-capacity))
shows that plateau was the workstation's own path: a near client reached about 600-660 Mb/s at 20
connections, a distant one was bound by its own 85 Mb/s link.

**Build:** the app's own ceiling is 300 Mb/s (owner, 2026-11-19, [decisions](../decisions/owner-decisions-of-2026-11-19.md);
set in the app, nothing on the host), the broadcaster moves from `MediaRecorder` to WebCodecs (about
1 Mb/s at 720p), then the constant, its comment, the cap and the three pages above are rewritten from
it in one pull request. This feeds the
[viewer cap entry](lives-replay-chat-cap-and-polling.md#the-live-viewer-cap-24-seats-for-the-whole-host-lifted-in-measured-steps---the-owners-no-visible-ceiling-2026-10-21).

**Check:** a measurement that separates the host from the client's link (a near client gives the host's
ceiling; the border path for far viewers is unmeasured past 85 Mb/s), and the other tenants' share
agreed with the school IT department (G14).

### The chat and the reactions of a live replayed in sync with the video, as on Twitch (owner wish, 2026-11-20; designed, not built)

**Wrong:** the replay design says "the chat is not replayed" ([live-replays](../live-replays.md), C2 of
[lives](../services/lives.md#live-chat-and-floating-reactions-wp-l6)); the owner wants lines and reactions
back in sync, as on Twitch (principle 1 of [principes](../../principes.md) is the one touched).
`publishReplay` deletes `live_chat_messages` and `live_reaction_bursts` in the transaction that creates the
replay post. A line is sealed under the live key (which social-service holds: integrity, not
confidentiality against the server); reactions are plaintext counts per 2 s window; both carry
`createdAt` on the database clock, like the replay's segments, so `atMs = createdAt - first createdAt`.

**Decided (owner, 2026-11-20, [decisions](../decisions/owner-decisions-of-2026-11-20.md)):** a fixed line
under the composer on every live, "Vos messages peuvent être conservés avec la rediffusion", plus the
author deleting their own line from the replay; ONE switch (Rediffusion off deletes the chat and the
reactions too); reactions replay as anonymous sums per window.

**Build:**

1. Keep the lines and reaction windows at publication, hanging on the live row so the replay's purge
   cascades them. Fold reactions to one row per window with no account id; erase the lines of a viewer the
   broadcaster removed.
2. A line is its author's: erasure deletes it, the broadcaster and staff can hide it (tombstone, C14), the
   author can delete it from the replay (idempotent). A reported line keeps its own table and rule.
3. Lines stay sealed under the live key; the replay client opens them with the key the replay route
   returns. No new place where the server reads a message.
4. `GET /api/lives/:id/replay/chat?from=<seq>`, paged, `no-store`, behind the replay post's visibility gate,
   answering `{ lines: [{ id, clientId, authorId, sealed, atMs }], reactions: [{ atMs, counts }], nextFrom }`.
   Blocked authors are filtered per reader in SQL; lines older than the first kept segment are dropped. The
   client schedules lines off the player's media time through the segment seek map.
5. Read-only: no new line or reaction, no push, no new mention notification.

**Still open (recommendation first):** the delay (measure it on the phones, then shift every line by one
server constant); who sees a line (everyone the replay is shown to, minus blocks and removed viewers);
hide (broadcaster, staff and author); a bound (none until the first week's measurement asks); the privacy
"Directs" section, register rows C19 and C20 and the composer line change in the same pull request, the
feature switched on after the readings.

**Check:** a seek redraws the last lines; an author's delete, a block and an erasure each remove the line
from the replay; the replay's purge leaves no chat row.

### Live replays - a finished live is kept three days and shown as a CanaReel (owner, 2026-11-07; designed and decided 2026-11-09; built, on since 2026-11-19, the readings owed)

Built, `live_replays_mode` on since 2026-11-19; the mechanism is in [live-replays](../live-replays.md).

**Left:** reading 9, on production, read-only. Production has 0 `lives` rows and no replay post (read
2026-12-11), so there is nothing to measure until a live is broadcast.

**Check (reading 9):** the `kind = 'replay'` posts and their `expiresAt` (3 days after the end), the
`live_segments` volume size per hour of live (forecast 0.9 to 1.4 GB), the root filesystem against the
20 GB replay cap. PASS: no replay past its three days, the volume inside the forecast, the cap not near.
Then delete this entry.

### The live viewer cap (24 seats for the whole host) lifted in measured steps - the owner's "no visible ceiling" (2026-10-21)

**Wrong:** `LIVE_VIEWER_CAP` = 24 seats for every live together, a refusal ("Live complet"). Owner,
2026-11-17 and 2026-11-19 ([live-scaling 7](../frontend/modules/live-scaling.md#7-the-decisions-owed-by-the-owner),
[decisions](../decisions/owner-decisions-of-2026-11-17.md)): no R2 and no Cloudflare Stream, the lives stay
on the server; a viewer is never refused, quality steps down to the lowest rung and a viewer past what that
rung carries waits on "Connexion au direct..." until a seat frees. Design and arithmetic:
[live-scaling](../frontend/modules/live-scaling.md), ladder in section 6 of
[live-production](../frontend/modules/live-production.md#6-the-viewer-cap---from-24-to-none-in-measured-steps).
Charter: principles 4 and 7.

**Build, in order, each pull request ending on its measurement:**

1. Stage 0, a headless viewer swarm for the local estate (24 / 100 / 300 viewers polling: polls/s,
   social-service CPU, pool wait, Redis scripts/s, p95 manifest latency).
2. Stage 1, the manifest stops costing a full check per poll (one seat set per live, the gate on a seat
   lease, a server-told `pollAfterMs`), measured before and after with step 1.
3. S1, the bitrate measured in the app WebViews at the 2.0 Mb/s ask on both phones.
4. Stage 3, the visible cap goes: seats count and never refuse, `LIVE_FULL` retired, admission rate and
   per-account limits in place, `limit_conn` per address deleted; then the first announced production live.

**Check:** the swarm figures before and after each step; no viewer ever sees `live complet`.

### P2 - a bureau holder who is not a content moderator sees no `live_chat` report of its lives

**Wrong:** the moderation page's door is `isContentModerator`, so a `POST_AS_ASSO` holder who is not one
sees no `live_chat` report of its lives and can hide a line after the end only through the route, with no
queue to find it in ([moderation-authority](../moderation-authority.md)). The rest of the decisions of
2026-11-15 is built (#4378, `LivesService.speaksFor`).

**Build:** the bureau's queue for its lives' `live_chat` reports.

**Check (bench phones and dev):** a co-holder ends a live and hides a line on a phone; a moderator hides a
reported line after the end from the queue.

### P3 - `/api/lives` is polled every 10 s with nothing on air, and sibling-status and admin-queues are asked again on every web focus (owner web log `1.8.3`)

**Wrong:** over two days on one account, 307 `GET /api/lives` (a poll every 10 s with no live on air),
118 `GET /api/calls/sibling-status` and 141 `GET /api/moderation/admin-queues`, the last two asked again on
every web tab focus. No answer changed between two asks.

**Build:** the start of a live and a change of the admin queues are events the server publishes on the
socket; replace the poll and the focus re-ask with them (the poll kept only while the socket is down, if
at all), so a quiet account asks nothing.

**Check:** a quiet account's network log shows none of the three calls; a live start and a queue change
still reach it.

### P3 - a replay's card length is short by about 6 s and a saved replay is indexed at about 2 s by the Gallery

**Wrong:**

- `durationMs` is taken from the FIRST segment's arrival to the last, and the first three segments arrive
  in one burst after the recorder's start-up, so their media is not counted (64.6 s on the card against
  70.7 s of media on the Mi); the progress line's total jumps during play.
- A saved replay is indexed by MediaStore at about 2 s: the Gallery plays the whole fragmented MP4 but the
  listed length and seek bar are wrong.

**Build:** derive the length from the media (`atMs` of the last segment plus its length); write a moov
duration or remux the saved part so the gallery's index agrees with the file.

**Check:** card length within 1 s of the media length; the Gallery's listed length matches.
