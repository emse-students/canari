## P2 - Lives: replay, chat, viewer cap, moderation, broadcast and polling

target: 1.12.1

Consolidated by chantier (owner, 2026-12-14). Reduced 2026-12-17: the card length, the per-live seat sets and the told poll interval are built. Readings that carry the `Reading owed - ` title stay separate entries.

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

### The chat and the reactions of a live replayed in sync with the video, as on Twitch (owner wish, 2026-11-20; the server half built dark 2026-12-20, the client and the register owed)

**Wrong:** the replay design says "the chat is not replayed" ([live-replays](../live-replays.md), C2 of
[lives](../services/lives-chat.md)); the owner wants lines and reactions
back in sync, as on Twitch (principle 1 of [principes](../../principes.md) is the one touched).
`publishReplay` deletes `live_chat_messages` and `live_reaction_bursts` in the transaction that creates the
replay post. A line is sealed under the live key (which social-service holds: integrity, not
confidentiality against the server); reactions are plaintext counts per 2 s window; both carry
`createdAt` on the database clock, like the replay's segments, so `atMs = createdAt - first createdAt`.

**BUILT, SERVER SIDE, SWITCHED OFF (2026-12-20)** ([live-replays](../live-replays.md#the-chat-is-kept-with-the-replay-2026-12-20)):
migration 238 (additive), `publishReplay` keeps the standing lines on the replay post behind
`LIVE_REPLAY_CHAT_ENABLED` (`false` on both estates), `GET /api/lives/:id/replay/chat` and the author's
`DELETE /api/lives/:id/replay/chat/:messageId`. Reactions are NOT kept (deleted at publication, as before).

**Left, in one pull request, then flip the switch:** the replay player's client (open the lines with the
key the replay route returns, schedule them off the media time through the segment seek map, the author's
delete), the fixed composer line "Vos messages peuvent être conservés avec la rediffusion" on every live, the
privacy "Directs" section and register rows C19 and C20, the reaction sums per window if wanted, then the
readings (a seek redraws the last lines; an author's delete, a block and an erasure each remove a line).

**Decided (owner, 2026-11-20, [decisions](../decisions/owner-decisions-of-2026-11-20.md)):** a fixed line
under the composer on every live, "Vos messages peuvent être conservés avec la rediffusion", plus the
author deleting their own line from the replay; ONE switch (Rediffusion off deletes the chat and the
reactions too); reactions replay as anonymous sums per window.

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
2. Stage 1, the manifest stops costing a full check per poll. **Built 2026-12-17:** one seat set per live (F1) and a
   server-told `pollAfterMs` (F3, the field and the tiers). **Left:** the gate on a seat lease (F2) and the
   per-live snapshot of the tail (F3's second half), then the before/after with step 1
   ([live-scaling](../frontend/modules/live-scaling.md#4-the-follow-ups-this-design-writes-and-does-not-build)).
3. S1, the bitrate measured in the app WebViews at the 2.0 Mb/s ask on both phones.
4. Stage 3, the visible cap goes: seats count and never refuse, `LIVE_FULL` retired, admission rate and
   per-account limits in place, `limit_conn` per address deleted; then the first announced production live.

**Check:** the swarm figures before and after each step; no viewer ever sees `live complet`.


### P3 - a saved replay is indexed at about 2 s by the Gallery

**Wrong:**

- A saved replay is indexed by MediaStore at about 2 s: the Gallery plays the whole fragmented MP4 but the
  listed length and seek bar are wrong.

The card's length is DONE (2026-12-17, [live-replays](../live-replays.md#the-cards-length-2026-12-17)); a phone reading of it
(card within 1 s of the media length) is owed on dev.

**Build:** write a moov duration or remux the saved part so the gallery's index agrees with the file (native save path,
needs the Mi 9T).

**Check:** the Gallery's listed length matches.
