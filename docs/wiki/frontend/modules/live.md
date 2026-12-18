# Live - the plan (R4 / decision C9; the server half WP-L2/L3 built 2026-10-18, the WP-L1 bench measured 2026-10-19, WP-L7's push, the WP-L5 viewer and broadcaster behind a dev-only switch and WP-L8's server half 2026-10-19; compiled into every build since the production flip of 2026-10-30)

> **Turning lives on in production** - the flip (2026-10-30: both deploy-time locks open, `lives_mode` the runtime switch), the gates, the readings still owed, the viewer-cap ladder and the owner's points on the lives terms and privacy text: [live-production](live-production.md), the only copy.
>
> **Note 2026-10-19:** lives now come BEFORE the calls revival ([decisions](#decisions-of-2026-10-19)). **Note 2026-10-17:** the user's 2026-10-16 calls decisions - 1:1 calls go peer-to-peer direct with Cloudflare TURN as the fallback - post-date this plan; every "relay-only" and SFU statement below describes the code of 2026-10-15, not the target, and WP-L0 is to be re-read against them.

A member opens the composer, picks **Live**, and the whole Canari network can watch until the
broadcast ends - Facebook-style. This page is the PLAN: what the user decided on 2026-10-15, what the
existing calling bricks really are (read from the code that day), the questions still open for the
user, and the work packages in order. What is built is said where it is: the server half ([lives](../../services/lives.md)), the client foundation and seal, and the viewer and broadcaster behind a dev-only switch (below). It is stage R4 of the CanaReels chantier
([reels C9](reels.md#the-chantier-the-comparison-the-ten-decisions-the-build-order-user-2026-09-29)),
and since 2026-10-19 it no longer waits for the calls revival ([calls](calls.md)).

**Convention on this page: a claim not read in this repository's code or measured is marked
_(unverified)_.** Store policy text, Cloudflare TURN pricing and the host's link speed are among them.

**Canari's public traffic has NOT gone through Cloudflare since the move to the Portail-etu host**:
nginx, ufw and DSI certificates on that host, with nginx rate limiting in place of Cloudflare's
([estate-migration](../../infrastructure/estate-migration.md), section 4). Only the internal admin
names, `dev.canari-emse.fr` and the legacy `canari-emse.fr` redirects still sit behind a Cloudflare
tunnel. **There is no CDN in front of production.** Cloudflare TURN (below) is a separate product,
reached by API, and is unaffected.

## What the user decided (2026-10-15)

| # | Question | The user's answer |
| --- | --- | --- |
| L1 | Who may start a live? | **Any member.** |
| L2 | Who may watch? | **The whole Canari network** - C9: the live's key travels in the row, as a post CEK does. **Narrowed 2026-10-19 by the lead on review (a safe default, reversible): a live RESPECTS SPACES LIKE A POST** - a member's live is watched by, and pushed to, readers sharing a space with the broadcaster; an association's live by the readers the association reaches (its members, its rules, a read grant for watching only). One predicate, `liveVisibleToUserSql` in `spaces/reader-spaces.ts`, gates the list, the key, the manifest and the push ([lives](../../services/lives.md#who-may-watch-the-rule-of-a-post)). |
| L3 | Is a live kept afterwards? | **No replay: a live disappears when it ends.** The broadcaster may save it locally on their own device. |
| L4 | What does the first version carry? | **A short live with a small audience** - tens of viewers, 30 to 60 minutes at most - with an **ephemeral live chat and floating reactions**; the chat is **encrypted with the live's key**. The audience size is superseded by L8 (no cap). **NO DURATION CAP (owner, 2026-10-31):** a live lasts as long as its broadcaster sends; the 60-minute cap and the byte budget derived from it are removed (server, client, sheet), and the server TRIMS the segments behind the newest 20 while the live runs, so what a live stores is at most 20 x 4 MiB whatever its duration ([lives](../../services/lives.md#what-one-broadcaster-may-store)). "30 to 60 minutes" above is a planning figure, no longer a limit. |
| L5 | How is a live announced? | **A LIVE card at the top of the feed for everyone**, plus a **push ONLY to the followers** of the member or association broadcasting. |
| L6 | How is a live moderated? | **The broadcaster hides chat messages and removes viewers; any viewer can report; staff can cut a live remotely.** |
| L7 | In what order? | **SUPERSEDED 2026-10-19 by [D1](#decisions-of-2026-10-19): lives come BEFORE the calls revival.** Was: revive calls first, then live. The user added that what mostly blocked calls is that **Apple App Review needs a VIDEO recording showing everything works** (still to do), on top of our own tests. |
| L8 | Is there a viewer cap? | **No cap, CONFIRMED again 2026-10-20 ("Je ne veux pas de plafond"); the plan is [below](#uncapped-audience---the-plan-2026-10-20)** and the cap of 24 stays in code until it is measured. **No cap** - *"pas de plafond, mais la qualité du live ne sera pas si grande si ? quelle techno utilisent Twitch ou Facebook ?"*. **This CONFLICTS with what exists**: the call path sends one stream per viewer through Cloudflare TURN against a ~950 GB monthly budget ([below](#what-exists-read-from-the-code-on-2026-10-15)), and any other path still leaves through the host's own uplink, which is unknown and shared with the DSI. It is what forces the [architecture choice](#architecture-options-for-an-uncapped-audience), and the honest answer is **a cap set by the host's uplink, to be MEASURED**. |
| L9 | How many lives at the same time? | **No cap.** |
| L10 | Who is a follower, for the push? | **The existing relations**: `user_follows` for a member, `association_follows` for an association, minus `association_push_mutes`. **Superseded for associations on 2026-11-07** (owner, [engagement](../../engagement.md) decision 1): an association's live is pushed to everyone who can see it, as its posts are; a member's live still to their accepted followers. |
| L11 | Safety rules? | **Report, block, staff cut-off, and rules accepted before a member's first live.** Canari users are all adults (an engineering school, admission after prépa at the earliest), so **no age gate**. |

## What exists, read from the code on 2026-10-15

| Brick | What the code says | Where |
| --- | --- | --- |
| SFU | `call-service`, Rust/Axum/webrtc-rs 0.17. Every track a peer publishes becomes one `TrackLocalStaticRTP` that is `add_track`ed to **every other peer in the room**, each followed by a renegotiation. So it IS one-to-many, but **symmetric**: there is no publisher/viewer role, any joined peer that sends media is fanned out to everyone. | `apps/call-service/src/main.rs` (`on_track`, the loop over `room.peers`) |
| Simulcast | **None.** One encoding per track, forwarded as received; no layer selection. A slow viewer gets the same bitrate as a fast one, and its PLIs reach the publisher. | `main.rs` (no simulcast/RID handling) |
| Keyframes | Subscriber PLI/FIR is relayed to the publisher, plus a coalesced 3 s recovery timer. With N viewers, every viewer's PLI lands on the broadcaster's encoder. | `forward_pli_from_subscriber`, `periodic_keyframe_recovery` |
| Room access | `Join { room_id, room_token }`; the token is an HS256 JWT minted by chat-delivery `POST /api/calls/initiate` after a **group membership** check, valid 5 min. A live has no group, so this gate does not fit as is. | [call-service](../../services/call-service.md#websocket-protocol), [calls](calls.md#api-endpoints-chat-delivery-service) |
| Frame E2E | `CallService.ts` derives one key per direction with `mlsService.exportSecret(groupId, 'mls-webrtc-media-v2', '<callId>|<sender role>', 32)` (`utils/callKeys.ts`) and applies AES-GCM in a worker through `RTCRtpScriptTransform` (or `createEncodedStreams`). **An MLS exporter needs an MLS group, and the network is not one**, so a live needs a different key source (L2: the key in the row). | `frontend/src/lib/services/CallService.ts` `setupEncryption`, `workers/encryption.worker.ts` |
| A silent cleartext path | When `RTCRtpScriptTransform` is missing or `VITE_CALL_E2E_ENCRYPTION=false`, the client logs and sends media **unencrypted** through the SFU. Under the project's no-fallback rule this must not carry over to live: no transform, no broadcast. | `CallService.ts` `attachMediaTransforms` |
| TURN provider | **Cloudflare TURN (the Calls/Realtime TURN service), a SaaS reached by API**, not the Cloudflare proxy: both `call-service` and chat-delivery mint credentials at `https://rtc.live.cloudflare.com/v1/turn/keys/{id}/credentials/generate-ice-servers`, and the production compose passes `CLOUDFLARE_CALLS_API_TOKEN` / `CLOUDFLARE_TURN_KEY_ID` to both. **No TURN server runs on the host** (`coturn` is in the LOCAL compose only). Whether the production secrets are set today is _(unverified: read from the compose, not the box)_. | `main.rs` `fetch_cloudflare_ice_servers`, `calls.service.ts`, `infrastructure/docker-compose.prod.yml` |
| TURN path | **Both ends are relay-only**: the client sets `iceTransportPolicy: 'relay'`, the SFU selects `RTCIceTransportPolicy::Relay` when a TURN server is configured. So **every media byte, broadcaster in and each viewer out, crosses Cloudflare TURN** - viewers do not pull from the SFU directly. Whether the host may reach Cloudflare TURN over UDP at all is _(unverified)_: its outbound traffic is filtered upstream (TCP 7844 to Cloudflare was found blocked, [estate-migration](../../infrastructure/estate-migration.md)). | `CallService.ts`, `main.rs` `create_peer_connection` |
| TURN budget | chat-delivery refuses new credentials once a monthly counter reaches `CLOUDFLARE_TURN_MONTHLY_BUDGET_GB` (default 950, "Cloudflare free tier is ~1000 GB" per its comment, _(unverified)_ against Cloudflare's current terms). It concerns the TURN product only, so **it binds option A alone**. | `apps/chat-delivery-service/src/services/calls.service.ts` |
| Inbound UDP on the host | Not requested: TURN/UDP to the Portail-etu host "goes in its own request when calls are revived". | [estate-migration](../../infrastructure/estate-migration.md) |
| Host capacity | 4 vCPU, 11 G RAM shared with prod, dev, Le Cercle, Authentik and the DSI's co-tenant sites. **The uplink speed and any egress cap are not documented anywhere** _(unverified)_. | [estate-migration](../../infrastructure/estate-migration.md), [storage-and-retention](../../infrastructure/storage-and-retention.md) |
| Followers | Both relations exist: `user_follows` and `association_follows`, plus `association_push_mutes`. | `apps/social-service/src/follows/entities/` |
| Reports | `content_reports` (social-service) is the only report store. | [moderation-and-blocking](../../moderation-and-blocking.md) |
| State of calls | `CALLS_ENABLED = false` since 0.14.15; the switches move in two groups since 2026-10-21 (`CALLS_COMPILED` for in-app calls, `CALLS_NATIVE_RING_COMPILED` for the native ring, which the first production calls ship without); the SFU has never placed a real call; webrtc 0.20 is a port, not a bump. | [calls](calls.md) |

**The egress arithmetic.** The ~1.5 Mb/s per viewer
of C9 was a planning figure; **WP-L1 measured ~3.1 Mb/s from an Android broadcaster and ~2.3 Mb/s from an iPhone** ([below](#wp-l1---measured-2026-10-19)), so use 3.1. Whatever the path, **the host sends one copy per
viewer**:

```
egress(Mb/s) = viewers x bitrate(Mb/s)          (summed over simultaneous lives)
max viewers  = usable uplink(Mb/s) / bitrate     usable = the share of the host's link left to Canari
```

At 3.1 Mb/s (720p from the Mi 9T, measured), 100 Mb/s of usable uplink is 32 viewers and 1 Gb/s is 322 - **and the
usable figure is unknown**, because the link speed is undocumented and the link is shared with the
DSI's co-tenants. For option A the same bytes are also billed to Cloudflare TURN: 30 viewers for
60 minutes at 1.5 Mb/s is 45 Mb/s x 3600 s = about **20 GB per live-hour**, so the default 950 GB
budget is roughly **45 such lives a month**, shared with every call. Whether Cloudflare counts the
SFU-to-TURN leg and the TURN-to-viewer leg separately is _(unverified)_.

## Architecture options for an uncapped audience

L8 (no viewer cap) and L9 (no cap on simultaneous lives) cannot be met by the call path as it is
built, and **no path on this host removes the cap: it moves it to the uplink** (formula above).
Three shapes, compared honestly.

| | A - WebRTC through our SFU | B - what Twitch and Facebook do | C - B without server transcoding (Canari variant) |
| --- | --- | --- | --- |
| Ingest | WebRTC to `call-service` | RTMP or WebRTC (WHIP) to an ingest server _(unverified: public descriptions, not read)_ | the broadcaster's phone encodes ONE quality (720p, as C3 for reels) into short fMP4 segments, seals each with the live key, uploads them like encrypted media parts |
| Server work | forwards every packet to every viewer | **transcodes** into several qualities, packages HLS/DASH | **stores only** - no transcoding, consistent with C3 |
| Delivery | one stream per viewer, relay-only through Cloudflare TURN (verified above) | identical cacheable segments through a CDN | identical sealed segments served as files by **our nginx on the host** - there is no CDN in front of production |
| Latency | sub-second | ~2-6 s with low-latency HLS, more with classic HLS _(unverified)_ | **5.8-7.3 s glass-to-glass, p50, measured on dev** with 2 s segments ([WP-L1](#wp-l1---measured-2026-10-19)) |
| Quality | one bitrate for all (no simulcast) | adaptive bitrate, several tiers | **one quality for all**; a viewer on a weak network stalls or buffers rather than dropping to a lower tier |
| Cost per extra viewer | a WebRTC peer connection in the SFU process, plus a full stream through the host AND through TURN (~950 GB/month shared with calls) | a CDN hit | one file read answered by nginx (no app, no database, no media process) - but still **one copy out of the host's uplink** |
| Scales to | **tens** of viewers | very large audiences | **uplink / bitrate** viewers (formula above), unknown until measured; not the whole network |
| Chat and reactions | in step with the picture | slightly ahead of the picture | **slightly ahead of the picture** (6-7 s measured); reactions shown against the viewer's playback position need a timestamp in the segment |

**What the repository says about C, read 2026-10-15.**

- **The pieces exist.** Media is already sealed in independently authenticated segments (`segmented-v1`,
  `frontend/src/lib/mediaSegmented.ts`), uploaded in parts by a resumable session
  (`PUT /api/media/upload/session/:id/parts/:index`), and read while downloading
  ([media-service](../../services/media-service.md#segmented-media-play-while-downloading-canareels-r2---the-reader-release-2026-10-01),
  [media-streaming-upload](../../services/media-streaming-upload.md)). A live segment would be one
  more object of this kind, keyed by the live key rather than a per-file CEK. What is NOT there: a
  growing object (a live has no known end, while `segmented-v1` binds its last segment), and a
  manifest viewers poll.
- **Serving segments cheaply is nginx's job, not the app's.** `GET /api/media/:id` today is
  JWT-gated, `no-cache`, and streamed by media-service out of Garage on every request; only
  `/api/media/public/:id` is unauthenticated and cached a year. For C the segments of a live are
  identical for every viewer, so they can be answered by nginx without reaching media-service or the
  database: either a `proxy_cache` in **Canari's own nginx** (the frontend container,
  `infrastructure/local/Dockerfile.frontend`), or files written to a directory nginx serves with long
  cache headers. **Not in the host's nginx**: its `http` block is the DSI's shared `conf.d/`, and any
  change there needs their written agreement first ([estate-migration](../../infrastructure/estate-migration.md),
  where an nginx `proxy_cache` was already weighed and set aside for the shell). Which of the two fits
  the container is _(unverified: not tried)_. Sealed segments served without per-request auth is the
  C9 model: ciphertext readable by anyone with the URL, plaintext only by holders of the live key
  from the row.
- **That saves CPU, not bandwidth.** nginx sends one copy per viewer out of the host's uplink; an
  nginx cache is "one hop above" the origin and removes local work, not a metre of network path -
  the same reasoning estate-migration recorded for the shell.
- **A real "no cap" needs a CDN or a paid streaming product, and we have neither.** Putting a CDN in
  front of this host would need the School to delegate the `emse.fr` zone, which it refused (*"the
  School owns the zone and will not delegate it"*, estate-migration section 4). A hosted product
  (Cloudflare Stream or similar) would do B for us, but it transcodes and sees the plaintext (no E2E),
  costs per minute delivered, and is a new service for the DSI to accept _(all unverified: no price,
  no DSI answer, nothing in the repo uses it)_.
- **Playback in the WebViews** goes through Media Source Extensions in the segmented reader today.
  **Read 2026-10-18 in Chrome and Safari**: a MediaRecorder fMP4 chunk appends to a growing
  `MediaSource` / `ManagedMediaSource` for 36-42 min with no error
  ([bench readings](../../device-readings-calls-live-2026-10-18.md#2-live-wp-l1---capture-into-short-fmp4-segments-and-a-growing-mse-source-30-42-min)).
  **Read 2026-10-19 through the dev ingest**, in the Android app's WebView and in iOS Safari, as
  broadcaster and viewer: 0 append errors, 0 refusals ([WP-L1](#wp-l1---measured-2026-10-19)).

**Recommendation.**

- **C, and say plainly what "no cap" becomes: a cap set by the host's uplink, to be MEASURED
  (WP-L1).** Its price: **one quality, about 6-7 s behind real time (measured), chat and reactions slightly
  ahead of the video.** C still beats A on this host: no TURN relay and no TURN budget, no per-viewer
  WebRTC peer in a media process, nginx serving files.
- **A only as an optional small-audience, low-latency mode** (a few viewers, sub-second), if the user
  wants it at all. It reuses the revived call path and nothing else needs it.
- **On quality, the answer to L8's question**: Twitch and Facebook deliver several tiers because their
  servers transcode. With C the bitrate per viewer is the broadcaster's single encode, **measured
  at 3.1 Mb/s (Mi 9T) and 2.3 Mb/s (iPhone 12) at 720p** ([WP-L1](#wp-l1---measured-2026-10-19)). Adaptive bitrate needs server transcoding,
  which contradicts C3 (*"il faut que la charge serveur soit minimale"*), unless the phone encodes two
  tiers itself, which doubles its uplink and its battery cost. So **one tier in v1**.

## WP-L1 - measured (2026-10-19)

**The transport works end to end, in the Android app's own WebView, on the dev ingest built by
WP-L2/L3, with both phone engines as broadcaster and as viewer.** Nothing in it refutes C. The
latency is **about 6-7 s glass-to-glass**, the upload costs a fraction of a segment's duration on
Wi-Fi, and the two real costs are the Android broadcaster's battery and what the app does when it
leaves the foreground. The 2026-10-18 capture-only readings (no upload, in Chrome and Safari) are on
[device-readings-calls-live-2026-10-18](../../device-readings-calls-live-2026-10-18.md#2-live-wp-l1---capture-into-short-fmp4-segments-and-a-growing-mse-source-30-42-min);
this section adds the network half and the in-app engine.

**The rig** ([`tools/live-bench/`](../../../../tools/live-bench/README.md), throwaway, not shipped): a
script evaluated in an inspectable page records with `MediaRecorder` (H.264 + AAC fMP4, a timeslice
equal to the segment length, `videoKeyFrameIntervalDuration` the same), seals each chunk with
AES-GCM-256, and `PUT`s it to `/api/lives/:id/segments/:i` on `dev.canari-emse.fr` (`LIVE_ENABLED`
is on there). Viewers poll the manifest every 500 ms, `GET` each new segment from media-service,
open it and append it to `MediaSource` / `ManagedMediaSource`, joining at the newest segment. Every
page syncs its clock to the manifest's `serverNow` (min-RTT, error under 90 ms), so
**glass-to-glass = now - (recorder start + the media time on screen)**, across devices. Pages:

- **Mi 9T, the Canari app** (`fr.emse.canari` 1.3.0 tester build, Android System WebView 152): its
  WebView is inspectable and the app talks to dev. Uploads went through the app's own Tauri HTTP
  `fetch`, as product code would.
- **iPhone 12, Safari** (iOS 27.0.1), signed in to dev with a test account: the TestFlight
  WKWebView is NOT inspectable, so iOS is Safari's WebKit, not the app's.
- **PC, Chrome** on dev (a third viewer on a wired link).

All on Wi-Fi, both phones on USB power. Runs: **A** Mi 9T broadcasting, 21.8 min clean then a
background test; **B** iPhone broadcasting, 22.2 min clean then a background test (36.5 min in all);
**C** four 4-5 min variants from the Mi 9T (1 s and 4 s segments, 480p, 720p at a lower target).

### The broadcaster

| Reading | Mi 9T, app WebView (run A) | iPhone 12, Safari (run B) |
| --- | --- | --- |
| Capture | 720x1280 portrait, 30 fps, `video/mp4;codecs=avc1.42E01F,mp4a.40.2` | 1280x720 landscape, 30 fps, the same string |
| Bitrate for a 2.5 Mb/s target | **3.08 Mb/s mean**; every 2 s fragment 3.11 p50, 3.76 max | **2.32 Mb/s mean**; 2.35 p50, 2.64 max per segment |
| Encoder floor (run C) | a **1.5 Mb/s** target at 720p gives **2.60 Mb/s**; **480p** (480x854) at 1.2 Mb/s gives **2.59 Mb/s** - the Android encoder does not go lower with 2 s keyframes, whatever the size | not measured |
| Segment size (2 s) | 780 kB p50, 1 583 kB max (a merged pair, below) | 587 kB p50, 661 kB max |
| Segment cadence | 2.03 s p50 but **82 of 567 chunks (14 %) carry TWO 2 s fragments** at once (4.0 s) | 2.029 s p50, 2.056 s max - regular |
| Segment structure | segment 0 is the **init alone** (`ftyp,moov`, 1.2 kB); 567/567 media segments box-aligned and **starting on a keyframe** | segment 0 is **init + first media**; 657/657 box-aligned, starting on a keyframe |
| Seal (AES-GCM per segment) | 5.3 ms p50, 19 ms p90, 40 ms max | 2.0 ms p50, 25 ms max |
| Upload (`PUT`, ready -> stored) | **650 ms p50**, 1.05 s p90 (10.3 Mb/s); one Wi-Fi hiccup of 22.6 s left a 14-segment backlog that drained by itself | **286 ms p50**, 434 ms p90 (17 Mb/s) |
| Refusals by the ingest | 0 in 567 (no 409, 413, 429, 503) | 0 in 1 070 |
| Battery, on USB (a 400 mA port) | **100 -> 88 % in 17.8 min, ~40 %/h DRAINED while plugged**; battery 30.6 -> 38.1 C; thermal status 0 throughout | not readable: at 100 % on the charger |
| App to the background for 20 s | the camera track **ENDS** 5.9 s after `hidden` (no `mute`), and stays ended on return: capture is dead until a new `getUserMedia`. The Tauri `fetch` fails (`TransportFailureError`) while hidden. The live then **ended itself 77 s after its last stored segment** (the 60 s window plus the 30 s sweep), viewers got `410` | the track **mutes** at once and **unmutes** on return; capture resumed, a 22 s gap, the live survived (under 60 s) |

### The viewers

| Reading | iPhone Safari watching the Mi 9T (A) | Mi 9T app watching the iPhone (B) | PC Chrome (A / B) |
| --- | --- | --- | --- |
| Engine | `ManagedMediaSource`, `isTypeSupported` true, appends 0 errors | `MediaSource`, 0 append errors | `MediaSource` |
| Join | init, then the newest segment, seek to its end - 0 failures | same | same |
| Recorder handover -> playable here | 1.9 s p50, 3.0 s p90 | 1.9 s p50, 2.2 s p90 | 1.9 / 1.7 s p50 |
| Segment `GET` | 0.94 s p50 (780 kB) | 1.26 s p50 (587 kB) | 0.97 / 1.14 s p50 |
| **Glass-to-glass** | **7.3 s p50, 7.5 s p90** | **5.8 s p50, 5.9 s p90** | 7.3 / 6.2 s p50 |
| Stalled | 3.2 % of the time (23 stalls in 19 min) | **0 stalls in 21 min** | 4.8 % / 0.2 % |
| Dropped frames | 1 of 33 828 | 123 of 37 904 | 860 of 31 765 / 123 of 37 997 |

**Where the 6-7 s goes** (run B, the regular encoder): the segment's own 2 s; the upload, 0.3 s;
half a poll, 0.25 s; the `GET`, 1.2 s; and the player sitting **3.0 s behind its buffer's end**
(p50). Run A is a second worse because one Android chunk in seven is 4 s long. The download leg is
the dev path's: a segment `GET` is TTFB 0.10 s then 1.1 s of transfer (~4.2 Mb/s, HTTP/3), the
manifest 0.10 s, and a 2.1 MB static asset from nginx over the same path reads at ~7.9 Mb/s - so the
`GET` is bound by dev's route (Cloudflare tunnel and the old VM's relay) and by media-service
streaming from Garage, **neither of which is production's path**.

### Segment length and quality (run C, Mi 9T broadcasting, 4-5 min each)

| Variant | Uplink | Upload p50 | Glass-to-glass p50 (iPhone / PC) | Stalled (iPhone / PC) |
| --- | --- | --- | --- | --- |
| 720p, **1 s** | 3.09 Mb/s | 0.46 s | 6.3 / 6.1 s | 6.8 % / 7.3 % |
| 720p, **2 s** (run A) | 3.08 Mb/s | 0.65 s | 7.3 / 7.3 s | 3.2 % / 4.8 % |
| 720p, **4 s** | 3.15 Mb/s | 1.00 s | 7.7 / 7.7 s | **14 % / 15 %** |
| **480p**, 2 s, 1.2 Mb/s target | 2.59 Mb/s | 0.58 s | 7.2 / 7.2 s | 7.6 % / 6.4 % |
| 720p, 2 s, 1.5 Mb/s target | 2.60 Mb/s | - | - | - |

**Recommendation, from these numbers.**

- **Quality: 720p, one tier, the target asked at 2.0 Mb/s.** 480p saves 16 % of the Android uplink
  (3.08 -> 2.59 Mb/s) because the encoder floors at ~2.6 Mb/s, and buys no latency; a 720p request
  under 2.5 Mb/s already lands on that floor. Plan the egress on **~3.1 Mb/s per viewer for an
  Android broadcaster and ~2.3 Mb/s for an iPhone** - so the host-uplink formula above uses 3.1, not
  1.5.
- **Segment: 2 s, keyframe every 2 s.** 1 s saves about a second but doubles the requests (an
  ingest at the server's one-per-second floor, a `GET` per second per viewer) and stalled twice as
  often; 4 s is worse on every column.
- **For WP-L5's player** (_superseded 2026-10-27 by [the buffer policy](#the-buffer-policy-l-f1-2026-10-27): a measured target, 3 s at least_): hold about one segment of buffer (the bench's 1 s-behind-the-end target
  starved at 4 s segments and drifted to 3 s behind at 2 s), and **seek to the live edge after any
  gap** (seen after both background tests: 22 s behind, then caught up by a seek). Join on the init
  plus the newest segment - it worked on every join, on both engines, because every segment starts
  on a keyframe.
- **For WP-L5's broadcaster**: retry an index until it lands and never skip one (the ingest is
  in-order; the bench lost an index to a 14 s background failure and every later one was
  `409 LIVE_SEGMENT_OUT_OF_ORDER`); show the Android broadcaster that leaving the app ends the camera
  (re-acquire on return, inside the 60 s window); warn below ~60 % battery on Android.
- **GO for WP-L5 on this transport.** No iOS blocker was found: Safari's WebKit records fMP4 with
  keyframe-aligned segments, uploads at 17 Mb/s, and plays a growing source through
  `ManagedMediaSource` with no append error; the app's WKWebView already plays `ManagedMediaSource`
  for segmented posts (the iPhone 12 column of the R2 table in
  [media-service](../../services/media-service.md#segmented-media-play-while-downloading-canareels-r2---the-reader-release-2026-10-01)).

**What could NOT be measured, and why.**

- **The iOS app's WKWebView as broadcaster or live viewer**: the TestFlight build is not
  inspectable, and a bench build (`ios.yml` with devtools) would replace it. Safari and WKWebView
  share WebKit; `getUserMedia` + `MediaRecorder` in the WKWebView are already exercised by the
  CanaReels camera, and `ManagedMediaSource` by the segmented reader - but **a background test of the
  app's camera on iOS** (does the track mute, as in Safari, or end, as in the Android WebView) is owed.
- **Battery unplugged**: both phones stayed on USB, so the Mi 9T figure is a drain the port could not
  cover (a floor, not the real rate) and the iPhone's is unreadable. The 2026-10-18 unplugged capture
  without upload was ~59 %/h on the Mi 9T and ~14-28 %/h on the iPhone; with the upload it can only
  be higher. A 30 min unplugged run with the upload needs the cables pulled by hand.
- **Heat on the iPhone** (no temperature in `diagnostics battery`), and the Mi 9T's CPU and GPU
  temperatures during run A (the sampler read a cached value; fixed for run C: CPU4 up to 56.5 C,
  GPU up to 49.8 C, thermal status 0).
- **Cellular**: no SIM in either phone; every number is Wi-Fi.
- **Production's path and the host's usable uplink** (Q3): dev goes through a Cloudflare tunnel and
  the old VM's relay, so the `GET` times above say nothing about production; the uplink is the
  DSI's answer, and WP-L4's nginx serving is not built.
- **Many viewers**: three at a time here, which says nothing about the server at 30 or 300.

## Uncapped audience - the plan (2026-10-20)

> **Revised 2026-10-21 by [live-scaling](live-scaling.md)** (the owner: no VISIBLE ceiling): Cloudflare's terms are now read and restrict the Cache Rule below, so the delivery recommendation there is an R2 bucket; the bounds, the options and the staged path are on that page.

The user, 2026-10-20: *"Je ne veux pas de plafond."* **Restated 2026-10-21 as a STANDING WISH: no
visible audience ceiling for a live, "the technique must follow".** The cap of 24 is a TEMPORARY
technical bound, and the "live complet" screen is NOT a product feature - nothing is to be built on
it or around it, and it goes with the cap. Nothing here is built and no infrastructure is
touched; this is the work an uncapped audience needs, in the order it should be measured. **What the
cap protects.** The cap of 24 ([the viewer cap](../../services/lives.md#the-viewer-cap-wp-l4)) exists because every
viewer's copy of every segment leaves the school host's uplink (~90 Mb/s measured, 3 Mb/s a viewer) from
Canari's own nginx. Removing the number without removing that cost makes the host the victim: 1 000
viewers are 3 Gb/s, 1.35 TB per live-hour (3 Mb/s x 3 600 s = 1.35 GB a copy), against a link shared
with production, dev and the school's other sites.

### What makes it possible: the segments are identical for every viewer

A segment is ciphertext under the live key; its URL is two uuids, the second chosen at random by the
server and learned only from the manifest; the public route checks nothing per viewer
([lives](../../services/lives.md#serving-a-segment-from-the-nginx-cache-wp-l4)). The content is protected by the KEY and
the MANIFEST, never by the fetch, so a cache anywhere may hold the bytes without learning anything:
**delivery can be offloaded without touching the seal, the key route or the removal rule.** What an
edge copy adds to the threat model is retention outside the host: an ended live's ciphertext may
outlive the live, harmless without a key (deleted with the row) but to be said in the register (C19)
and bounded by a short edge TTL.

### The delivery: sealed segments from a Cloudflare cache

| Question | Reading |
| --- | --- |
| Can Canari put Cloudflare in front of `canari.emse.fr`? | **No.** The school owns that zone and refused to delegate it ([estate-migration](../../infrastructure/estate-migration.md)); production answers from the host's nginx with no `cf-ray` ([realtime-media-feasibility](../../infrastructure/realtime-media-feasibility.md) 1b). A CNAME-only setup of a subdomain is a paid-plan feature _(unverified, not read)_ and still needs the school's DNS record |
| What can? | **A hostname on the `canari-emse.fr` zone, which is ours** and already proxied to a Cloudflare Tunnel: a name dedicated to segments, with a Cache Rule on `starts_with(http.request.uri.path, "/api/media/public/live/")` (the field is the PATH and the wildcard matches the whole path, [cloudflare-edge](../../infrastructure/cloudflare-edge.md#the-edge-caches-by-file-extension-not-by-what-the-origin-asks-for): a segment has no extension, so the default extension list never caches it) |
| Who chooses the host? | **The server, in the manifest**, as a single `segmentBase` per estate: no client-side fallback to the origin (a fallback is a signal, never a path). Dev, where the edge is the only path, and a local estate answer their own value. The web app's CSP `connect-src 'self'` then needs that host added, and CORS must stop varying (below) |
| Cache key | The path and nothing else: two uuids, so already unique per segment, immutable once written. The origin route already 404s any query and any non-canonical spelling, so no query can fan out keys |
| Headers the origin must send | `Cache-Control: public, max-age=<short>` on a 200 only; **`no-store` on every other status** (a 404 for a not-yet-visible segment or a 410 for an ended live must never be cached); today media-service sets none and nginx's own cache decides locally. **No `Vary: Origin`**: the segment location echoes the caller's origin for CORS, and a shared cache holds ONE variant per key, so the first origin to fill it would be served to every other. A segment fetch needs no credentials, so a fixed `Access-Control-Allow-Origin: *` on that one location is the shape to measure |
| TTL | Short, minutes: a viewer lags the live by 5-10 s and a manifest lists 10 segments, so a segment is useful for about a minute. Short TTL is also the bound on retention outside the host. A single-file purge by URL at the end is possible but is not the control (the key is) |
| The path from edge to host | **The tunnel, which measured ~19 Mb/s on a MISS whatever the parallelism**, and it also carries dev and the SSH path ([realtime-media-feasibility](../../infrastructure/realtime-media-feasibility.md) 2b, 3d). Only MISSES cross it: one fetch per segment per edge location. At 3 Mb/s a live that one location fills costs the tunnel 3 Mb/s, so **about six lives whose segments are all missed**, whatever the audience - this is the number that replaces the cap, and it moves with how many edge locations the audience spans (**tiered caching** collapses them to one upper tier; its availability on this plan is _unverified_) |
| The tunnel's weakness | It dropped in a 22h band in September and was not re-observed since ([cloudflare-edge](../../infrastructure/cloudflare-edge.md#the-tunnel-drops-in-the-22h-band-and-nothing-on-this-page-can-fix-it)); a 1033 stops every live's segments at once. Viewers already past the cache would keep playing for the TTL. An accepted, stated failure mode, not one to hide behind a second path |
| Cloudflare's terms | **READ 2026-10-21: video through the CDN needs a Paid Service (Developer Platform, Images, Stream) unless Enterprise - this Cache Rule is the restricted case ([live-scaling](live-scaling.md#a-segments-from-cloudflare-not-from-the-host)).** Was: **The risk to settle FIRST.** The self-serve terms have restricted serving video or a disproportionate share of non-HTML content through the CDN unless a Cloudflare video or storage product carries it _(from memory of the published text, unverified against today's)_. Segments are exactly that content. Read the current terms and, if in doubt, ask Cloudflare before building: an account action would take the whole zone, production's old name included |
| Cost | No per-GB charge for CDN traffic on the plans in use _(unverified)_; the alternatives that the terms bless are **R2** (an object store with no egress fee: sealed segments written there instead of Garage - a second store, a second erase path, and a change to the ingest) and **Stream** (transcodes, sees plaintext, per-minute price: refused by the E2E design). R2 is the one to price if the terms refuse the cache |
| What it does NOT remove | Everything that is not a segment: the manifest, the key, the chat, the seats, below |

### The manifest poll grows with the audience too

Every viewer polls once a second, and each poll costs an `auth_request` sub-request, the watch-rule
query, a Redis script renewing the seat and, with `chat=1`, the chat reads. **N viewers are N
requests a second into social-service and Postgres, whose pool is 10 connections** (ingest alone may
hold 4). At 24 that is invisible; at 1 000 it is the next wall, and the edge does nothing for it
because the manifest is per-viewer by design (the segment names are the capability).

- **Split the gate from the tail.** The decision "may this account watch" (spaces, blocks, removal,
  seat) changes rarely; the tail (the last segments, the chat after a cursor, the reactions sums) is
  the same for every viewer of a live. Check the gate on a lease (the 30 s seat lease already is one:
  a poll inside it need not re-run the watch rule) and answer the tail from a one-second micro-cache
  of Canari's nginx or a per-live in-process snapshot, keyed by the live id. One database read a second
  per LIVE, not per viewer.
- **What the tail may not carry per viewer today** and must stop carrying: the chat filtered by the
  viewer's blocks (C10) and the viewer's own reaction bursts removed (C7). Both become the CLIENT's
  job (it knows its blocks and its burst ids), which changes a statement: a blocked author's sealed
  lines are then SERVED to the blocker's client and dropped there. Ciphertext the viewer holds the
  key to, but it is a decision of the user's, not a refactor.
- **Poll interval.** The picture is 5-10 s behind; a 2 s poll costs a second of chat latency and halves
  the load. A server-told `pollAfterMs` (as `retryAfterMs` is told, never a constant in the client)
  lets load shape itself without a deploy.
- **Connections, the ceiling that remains.** A seated viewer holds up to four connections, three once
  its segments come from the edge (app, WebSocket and its upstream leg). The shared host's proxy has
  one connection budget for ALL its sites and raising it is the school IT department's decision. **So even
  with the edge, "no cap" is an audience of several hundred, not unbounded**, until the manifest too
  stops reaching the host. That figure goes to the user as it is.

### The viewer count is a signal, not a gate

The seat sorted set (`live:seats`, one Lua script a poll) already knows who is watching within the
30 s lease. Uncapped, the grant stops refusing and the set only COUNTS: `ZCARD` per live (one set per
live then, since the count walks the shared set today), shown to the broadcaster and to viewers -
**the owner decided 2026-10-21 that viewers see it, EXACT and not rounded (confirmed by the owner
2026-10-21)** ([the viewer count](#the-viewer-count-2026-10-21)). It stays
the removal point (a removed viewer's seat is freed and its key refused) and the load figure the
bitrate choice of D2 reads. A seat renewed every poll is N Redis scripts a second: renew once per
lease interval, as the gate-on-a-lease change above does. `LIVE_FULL`, its screen and
`LIVE_SEATS_UNAVAILABLE` (Redis down refused everyone, to protect a cap that no longer exists) change
meaning: with no cap, a Redis outage should not stop playback - **a decision to state when the cap
goes, not before**.

### Abuse limits that are not a viewer cap

A cap refuses a person; these refuse a behaviour and keep the door open to the next honest viewer.

| Limit | Shape | Why it is not a cap |
| --- | --- | --- |
| Segment fetches per address | nginx `limit_req` exists (30 r/s burst 60). **`limit_conn ... 24` per address is the cap in disguise**: a lecture hall behind one campus address with 24+ viewers is refused. It must become a rate, or rise to a figure measured against the campus NAT | The same address may host a whole room |
| Manifest polls per account per live | a floor on the interval (a poll faster than the told `pollAfterMs` / 2 answers `429` with `retryAfterMs` from the rows' clock, as the chat limits do) | Per account, so one viewer cannot cost a thousand |
| Key reads per account per live | a count in durable state per rolling minute | A key is read once; a script reading it in a loop is the abuse |
| Admission RATE per live | at most R new viewers a second per live, over that a `429` with a jittered `retryAfterMs` | **The push to the followers is a thundering herd**: a hundred notifications open the live in the same second. A rate smooths it and refuses nobody for good |
| Chat and reactions | already per account per live (C6) | unchanged |
| A global ceiling on the HOST's egress | a measured alarm, never a gate: when the origin's egress passes a threshold, a person decides | The alarm says "the plan failed", the cap said "no" |

### Measurements before anything is activated

Run on the LOCAL estate with headless viewers first (Q3 of the plan; **a load test on the shared host
is not ours to run unasked**), then on dev behind its real edge, then one announced reading on
production.

1. **Cloudflare's current terms for video through the cache**: read, and the answer written here.
2. **Edge hit ratio** on segments (`cf-cache-status`: HIT, MISS, DYNAMIC; the first request of a path
   with no extension is DYNAMIC until the Cache Rule exists), per live, over 10 and 100 headless viewers.
3. **Origin egress per live-hour** on the tunnel and on the host's interface: the MISS bytes. It
   should be ~1.35 GB a live-hour per edge location filling it, independent of N.
4. **Tunnel ceiling with several lives**: segments of 2, 4, 6 simultaneous lives through the tunnel
   against its ~19 Mb/s, with dev's traffic running.
5. **Manifest QPS and its cost**: requests a second at N, social-service CPU, Postgres pool wait and
   Redis scripts a second, before and after the gate/tail split.
6. **Host connections held** at N viewers (`ss` on the host: the host-wide budget, read, never raised by us).
7. **Latency to the live edge** with the edge in the path: does the cache add to the 5-10 s?
8. **The admission spike**: the real size of a follower fan-out at the moment of a push.
9. **A 1033 during a live**: what a viewer sees, and for how long the cache covers it.

**Order of work once the user says go**: the terms (1), then the manifest split (it helps at 24 too and
needs no edge), then the cache headers and the segment host, then the abuse rates, and the cap goes
only when 2-6 hold.

## Decisions of 2026-10-19

User calls, taken after the server half (WP-L2, WP-L3) was built. They supersede L7 and change what blocks a stable.

- **D1 - lives come BEFORE the calls revival** (supersedes L7 of 2026-10-15). WP-L0 no longer precedes the lives; in-app calls were compiled in by the flip PR of 2026-10-22 (`CALLS_COMPILED = true`, held shut by the server's `calls_mode`; [calls](calls.md)).
- **D2 - bitrate is fixed at launch by the server.** v1 picks 720p or 480p from the TOTAL live load at the moment the live starts, and never changes it mid-live. The server transcodes nothing. Mid-live adaptive bitrate is NOT v1: MediaRecorder cannot reliably change resolution or bitrate without a new init segment.
- **D3 - any member may start a live in v1, so WP-L8 is a RELEASE BLOCKER.** Moderation (hide message, remove viewer, block, report a live, staff remote cut) and the per-account limits already built must exist before any stable. Apple guideline 1.2 and the Play UGC answers (Q2) precede any store submission.
- **D4 - a "X est en live" notification**, like "X a publié", is wanted. The server half (WP-L7) is built (#2106, spaces respected like a post); a tap lands on the feed, and the client LIVE card and the live's own viewer route are owed.
- **D5 - live comments and floating reactions are wanted** (WP-L6: encrypted with the live key, ephemeral).
- **D6 - moderation works like posts.** A live is reported through the same `content_reports` path as a post ([moderation-and-blocking](../../moderation-and-blocking.md)); where a post's action is "delete the post", a live's is "cut the live" (staff remote cut, WP-L8). The broadcaster's own remove-viewer and message hiding stay. The posts moderation code is REUSED, not duplicated.

**Open question (user, 2026-10-19): "why ask the school IT department for agreement?"** Only raising the SHARED HOST's nginx connection budget (about 1500 across all the host's sites, a host-level setting owned by the school IT department) needs it, under the standing rule of CLAUDE.md. Canari's own edge container is ours. Not needed until an audience would exceed the current budget.

## Decisions of 2026-10-20

The user's answers to the moderation questions, in full on [lives](../../services/lives.md#decisions-of-2026-10-20-moderation-reactions-the-audience) (**the server half of the ladder, the 90 days, the reported chat line, the five reactions and the rules version 2 are BUILT 2026-10-21, WP-L8b** - [the ladder](../../services/lives.md#the-strike-ladder-wp-l8b), [the reported line](../../services/lives.md#a-reported-chat-line-wp-l8b); the 24 h alarm and the viewer cap are not): **strike policy** warning, then suspension of the right to broadcast, then withdrawal by staff; a cut is kept **90 days**; **no automatic cut** on N reports; live reports answered within **24 h**; **a reported chat line is kept (encrypted, for staff) until handled - this REVERSES C2** ([the consequences](../../services/lives.md#a-reported-chat-line-is-kept-until-handled-reverses-c2)); the **floating reactions** are heart, laugh, bravo, fire and the canary chick; the **first-live rules are the posts' rules**, no live-specific clause; **no viewer cap** ([the plan](#uncapped-audience---the-plan-2026-10-20)).

## The client foundation (2026-10-19)

`frontend/src/lib/live/`, shared by the viewer and the broadcaster of WP-L5. No screen, no
user-visible string.

| File | What it holds |
| --- | --- |
| `types.ts` | The wire shapes, read from `apps/social-service/src/lives/` (dates are ISO strings), every refusal `code`, and `LiveRefusalKind` - what a screen does with a refusal. |
| `api.ts` | One function per route over `apiFetch` (`startLive`, `fetchLive`, `fetchLiveManifest`, `putLiveSegment`, `endLive`, `leaveLiveSeat`, `removeLiveViewer`, `listOpenLives`, `fetchLiveLimits`), the token-free segment fetch (`fetchLiveSegment`, no custom header so no CORS preflight), and `LiveSegmentUploader`, the broadcaster's one sender: in index order, the same index retried on a transport failure, a `retry-segment` code or a `429`, stopped by any other verdict (a `410` once the server ended the live). It is the ONE index counter: the caller reads `nextIndex` BEFORE sealing (the seal binds the index), then calls `enqueue(index, sealed)`, which throws a `RangeError` unless `index === nextIndex` - a segment sealed for another index would be stored and never open for any viewer, silently. |
| `constants.ts` | The v1 capture and playback numbers from the WP-L1 bench (measured 2026-10-19, written up in draft PR #2109): 720p, 2.0 Mb/s asked, 2 s segments and keyframes, the player's smallest buffer target (one segment plus one poll) and its cadence window, a 1 s manifest poll (a choice: the bench polled at 500 ms), 3.1 Mb/s per viewer for planning. Every number the SERVER enforces comes from `GET /api/lives/limits`, never from here. |
| `liveCrypto.ts` | The segment seal: `sealLiveSegment`, `openLiveSegment`, `LiveSegmentOpenError` - [the format, v1](#the-segment-seal-format-v1). |

**Every refusal is a `LiveRefusalError`** (an `ApiRefusalError`, so `refusalCode` reads it), typed at
the throw with its `kind` and the body's `viewerCap`, `nextIndex`, `endedAt`. `full` (`503 LIVE_FULL`)
is the "live complet" screen; `seats-unavailable` (`503 LIVE_SEATS_UNAVAILABLE`) is a retry, never
"complet"; `rate-limited` is any `429`, coded or nginx's. A bare `404` on `/api/lives` is `disabled`
(the `LIVE_ENABLED` guard). A transport failure is never wrapped: it stays `TransportFailureError` /
`RequestDeadlineError`.

**The segment seal is `liveCrypto.ts`** (stacked on this foundation, draft), format in the next
section. The live KEY is 32 random bytes, 64 lower-case hex, generated by the broadcaster:
`generateMediaCek()` already produces exactly that.

## The segment seal format, v1

Decided by the lead on 2026-10-19; **reviewed adversarially on 2026-11-17 (gate G7): sound**, the
verdict and its findings [below](#the-adversarial-review-g7-2026-11-17). `frontend/src/lib/live/liveCrypto.ts` exports `sealLiveSegment(keyHex, liveId, index, plain)`,
`openLiveSegment(keyHex, liveId, index, sealed)` (both `Promise<Uint8Array<ArrayBuffer>>`) and
`LiveSegmentOpenError`.

| Part | v1 |
| --- | --- |
| Cipher | AES-256-GCM, 128-bit tag, the live key (the 32 bytes behind `LiveView.key`) |
| IV | 12 bytes, fresh from `crypto.getRandomValues` for every seal |
| Sealed object (concatenated) | `iv(12) + ciphertext + tag(16)` and nothing else - so at least 28 bytes |
| Plaintext | raw fMP4 bytes and nothing else: since the broadcaster (below), ONE segment = its recorder's init followed by ONE fragment ([why](#every-segment-is-self-contained)) |
| AAD (concatenated) | ASCII `canari-live-v1` + `0x00` + the live id as its 16 raw uuid bytes + the index as u32 big-endian (35 bytes) |

**Why each part.**

- **The index in the AAD** stops the storage, a cache or a path serving segment 12 as segment 5
  (reorder) or one segment twice (replay): a segment opens only at the index it was sealed for.
- **The live id in the AAD** stops a segment being replayed under another live. Distinct lives
  already have distinct keys, so this only matters if a key is ever reused - and binding the id costs
  16 bytes and makes the guarantee independent of key hygiene.
- **The version label** means a v2 changes `canari-live-v1`, so a v1 segment can never be read as a
  v2 one or the reverse: the format lives in the authenticated data, not in a byte a reader must
  remember to check.
- **No header in the plaintext.** The WP-L1 rig (`tools/live-bench/bench.js`, PR #2109) sealed a JSON
  header `{ i, recStart, segMs, mime, readyAt }`; v1 does not. The index is already the object's
  address and its AAD, the duration is `LIVE_SEGMENT_MS`, so the moment a chat line or a reaction
  (WP-L6) points at is `index x LIVE_SEGMENT_MS`, and whatever else a viewer needs comes from the
  manifest. A header is one more parser on bytes an attacker can reach, for nothing a viewer lacks.
- **No `segmented-v1` framing** (`mediaSegmented.ts`). That format splits ONE file into chunks; a
  live's segments are independent objects, each fetched, opened and discarded on its own.
- **WebCrypto, not WASM.** WASM holds the MLS group state; media content keys are SubtleCrypto
  (`$lib/mediaCrypto`), and the live key is a media key of that kind, so the media path is the
  precedent. The key is imported non-extractable for each call.
- **Random IVs under one key** are safe at this volume. The assumption: about 1000 accounts
  chatting at once, each at the C6 ceiling of 3 messages per 5 s (2160 per account per hour), so a
  live hour is about 2 million chat seals plus 1800 segments (2 s each), about 2^21 seals under one
  key. The collision chance for random 96-bit IVs is then about 2^-55, and the count far below
  GCM's 2^32 random-IV bound; ten times the chatters still leaves it below 2^25.

**A segment that does not open is a `LiveSegmentOpenError`**, typed at the throw, `reason`
`malformed` (under 28 bytes) or `unauthentic` (GCM refused it: wrong key, live, index, version, or a
changed byte - GCM cannot tell those apart, and no caller should try). An argument no caller should
pass (a key that is not 64 hex, a live id that is not a uuid, an index outside u32) is a `RangeError`.
Nothing logs key material, plaintext or ciphertext: an index and lengths only.

Both functions copy their input SYNCHRONOUSLY, before their first `await`: the bytes read at the
call are the bytes sealed or opened, even if the caller reuses its buffer while the promise runs.

**A retry re-sends the SAME sealed bytes, never a re-seal.** `LiveSegmentUploader` keeps the sealed
object it was handed and sends it again on every retry of that index. The server's repeat of a `PUT`
for an index it already stored is idempotent only for identical bytes (same sha256); different bytes
for that index are `409 LIVE_SEGMENT_CONFLICT`, a verdict the uploader does not retry, so a re-seal
FAILS CLOSED - the queue stops and `onStopped` is told - rather than replacing a segment a viewer may
already hold. The index itself cannot drift from the one sealed: the caller seals for
`uploader.nextIndex` and `enqueue(index, sealed)` refuses any other.

**What the seal protects against, and what it does not.** social-service stores the live key in the
row and serves it as `liveKey` to every account allowed to watch, exactly like a post CEK (Q4 below,
decision C9). So the seal protects segments against the media store, the nginx cache and anyone who
holds a segment URL - NOT against social-service, which holds the key next to the manifest. It is
not end-to-end encryption against the server, and no page may call it that.

### The adversarial review (G7, 2026-11-17)

A fresh reviewer was given the code (`liveCrypto.ts`, the uploader, the pipeline, the players, the
poster and chat seals, social-service's key path and media-service's segment route) and the format
table above, not this page's reasoning. **Verdict: sound - no critical, high or medium finding.**
Confirmed against the code: a fresh random IV per seal and a seal count far below GCM's random-IV
bound even with no duration cap (the ingest allowance bounds the index); no re-seal on a retry (the
same bytes, and other bytes for a stored index are a `409`); one index counter; an unambiguous AAD,
prefix-free against the chat's (`canari-live-v1\0` and `canari-live-chat-v1\0` part at byte 12) and
the poster's own HKDF key; reorder, replay and cross-live splicing fail GCM; the copy before the
first `await`; one typed refusal, no oracle; the key non-extractable, never logged, never in a URL,
sealed at rest under the live id.

| # | Finding | Severity | Disposition |
| --- | --- | --- | --- |
| S1 | **Completeness is not authenticated**: no segment says "last", and a viewer or a saved replay skips up to two missing or unopenable segments in a row, unmarked - a store or cache holder can drop chosen segments; a truncation reads as a normal end | low | **Accepted, stated here**: what is shown is authentic and confidential; only completeness is the store's word. A sealed end marker is a v2 change, not taken |
| S2 | **A removal revokes by name, not by key**: the key is never rotated and a segment `GET` needs no token, so a removed viewer who keeps the key watches again through any colluding viewer's manifest | low | **Accepted, a non-goal**: the removal is a moderation tool against the server-gated surfaces (seat, manifest, chat), never a cryptographic exclusion. Re-keying per removal is a v2 (a key epoch in the AAD), not taken |
| S3 | **The exported helpers trusted their callers**: `importLiveKey` would import 32 hex as AES-128 (WebCrypto ignores `length: 256` on a raw import) and `uuidBytes` read a non-hex digit as 0 | low | **Fixed**: both check the shape themselves (`liveCrypto.test.ts`) |
| S4 | One raw key both keys GCM (segments, chat) and feeds the poster's HKDF | info | **Accepted**: no known attack, the AADs are prefix-distinct. A v2 derives a subkey per use, as the poster does |
| S5 | A segment over the size bound is sealed again under the same index on the device (only one copy leaves) | info | **Accepted**, and it is why the IV must stay random, never a counter |
| S6 | The broadcaster does not check the start answer's key and `nextIndex` | info | **Accepted**: a server answering another live is a server bug the start's own specs cover; a mismatch would show as every segment unreadable, which viewers report |
| S7 | `POST /api/lives` echoed the key without `Cache-Control: no-store` | info | **Fixed**: the start says `no-store` like every route that answers a key (`lives.controller.spec.ts`) |
| S8 | A comment said a live lasts an hour at most; there is no duration cap since 2026-10-31 | info | **Fixed** (`live-key-at-rest.ts`) |

## The viewer (as built, 2026-10-19)

WP-L5's VIEWER half, **behind `LIVE_ENABLED` (`frontend/src/lib/features.ts`): on in every build
since the production flip of 2026-10-30** (dev builds only before it, by the `deployEnvironment()`
test). Whether a surface is drawn is the server's runtime kill switch, below. The
chat and reactions (WP-L6) are [below](#the-chat-and-the-floating-reactions-client-half-wp-l6-2026-10-19-draft); moderation (WP-L8) is merged.

### The viewer opens with sound, and the reactions lie down in landscape (owner, 2026-11-19)

Charter: principle 6 (kindness) and 7 (simplicity) - a live that opens silent asks every viewer for a tap the opening already was.

- **Sound at open.** `LiveViewer` calls `videoSound.startForLive()` before its `<video>` mounts, so `followVideoSound` opens the element at the answer. The verdict is `decideLiveStart`, from the hand-mute flag and the engine's activation (`active`, `inactive`, or `unknown` where `navigator.userActivation` does not exist): `muted-by-hand` (the viewer pressed mute in THIS page session; it wins over everything), `muted-engine` (activation `inactive` - a deep link opened cold), else `audible` (the default: a mute stored by an EARLIER session, or the feed's first-run silence, does not apply to a live, and nothing is written). `unknown` is tried audible and the `NotAllowedError` retry is the net, never a muted start on a guess. Both engine-caused muted outcomes raise `videoSound.startBlocked` and the viewer draws a centred "Activer le son" button (`data-live-enable-sound`, `live_viewer_enable_sound`). They are counted APART, each with a warn: `engineBlockedStarts` (a `muted-engine` open, before any `play()`) and `refusedStarts` (a `play()` rejected with `NotAllowedError`, classified by `err.name`), to be measured against the opens. Any other `play()` error is rethrown, not retried muted.
- **The live's sound is the live's only** (the owner's wish of 2026-11-19: *"activer le son directement"* on the LIVE only, never on the feed). `startForLive()` returns `release()`, which ALWAYS puts back the feed's previous in-memory answer (a stored "off" feed is silent again after a live closed audible). A sound choice made INSIDE a live - the speaker, the volume slider, the "Activer le son" button, the element's own `volumechange` - is NOT written to storage (`setMuted` skips the write while a live is open): it is held in memory only (`mutedByHand`), so the next lives of the session open as the reader left them (`muted-by-hand` really mutes: `muted = true`), and memory and storage never diverge because of a live. `release()` is idempotent (a `released` flag, like `holdPlayback`). Two lives in a row: the new viewer may mount before the old one is destroyed, so a live open when another starts keeps the app answer from before the FIRST (holder count, warned) and the last release restores it. The release is the TEARDOWN OF AN EFFECT created at init (`$effect.pre(() => liveSound.release)`, right after `startForLive()`), never an `onDestroy` (a deferred effect that does not exist when the init or the template throws, which would leave "a live is open" true for good and stop every sound choice from being saved: `LiveViewer.initThrows.svelte.test.ts`). It is created before the template's `followVideoSound` action, so it is destroyed first and the feed that action's teardown resumes never reads the live's answer (tested by recording `videoSound.muted` at the teardown's `commitLevel`, with no close callback); the close callback releases too, earlier, and the release is idempotent. A level picked inside a live (the volume slider) is held in memory, not written (`commitLevel` is a no-op while the live session is held), and the feed's level is put back at the release. Tests: `videoSound.svelte.test.ts` (fresh store seeded with a stored "off": audible, close, muted again, nothing written; second live muted; idempotence; overlap), `LiveViewer.svelte.test.ts`.
- **What holds where.** Browsers: a live is opened by a tap or a click, so `userActivation` is active and the audible `play()` is allowed (Safari, Chrome, Firefox). Android WebView: `setMediaPlaybackRequiresUserGesture(false)` (wry's `autoplay` attribute, default `true`, `src-tauri/patches/wry/src/android/main_pipe.rs`) - no gesture needed. iOS WKWebView: `mediaTypesRequiringUserActionForPlayback = []` under the same attribute (`wkwebview/mod.rs`) plus `allowsInlineMediaPlayback` - no gesture needed. Read from the sources; the device reading is owed (see the backlog entry).
- **The replay** (`ReplayPane`, the shared `VideoPlayer`) follows the app's one sound answer; a live no longer changes it (see `release()` above), so the replay and the feed keep their own start and are unchanged.
- **Reactions.** `LIVE_REACTIONS_CLASS` (`LiveReactionBar.svelte`): a column in portrait, `landscape:flex-row` with a wider gap in landscape (desktop and a phone held sideways), CSS only. In the bottom bar the chat panel is capped at `landscape:max-w-md`, so the row sits right after the comment field; the bar is `shrink-0`, the field shrinks first. Test: class choice and the sound decisions in `LiveViewer.svelte.test.ts`, `videoSound.svelte.test.ts` (happy-dom has no layout).

### The top bar at narrow widths (2026-11-16)

The bar is a wrapping flex row: the identity column (`data-live-top-identity`: name, then LIVE, time, count) has `min-w-40 flex-1 basis-40`, and the six actions (report, sound, rotate, chat, share, close) are ONE group (`data-live-top-actions`, `ml-auto shrink-0`, each `.ui-icon-button` at 44 px). With room (landscape, wide phones) they share a row; below the name's floor the whole group drops to its own row under the second line, so the name is never crushed to "Canari Te..." and no button sits over the count (Mi 9T, 436 css px, found 2026-11-16). Test: `LiveViewer.svelte.test.ts` (structure; happy-dom has no layout). A 360-436 px reading is owed (entry (entry deleted 2026-11-17)).

### What stacks over the viewer (2026-11-07)

**Since 2026-11-13 the viewer and what opens over it are on the overlay stack (`utils/overlayStack.ts`): whatever opens later is on top, with no rung and no mark. (The text below is the 2026-11-07 history, when `utils/viewerLayer.ts` and `--z-viewer-dialog` did this.)** **The defect (owner, Android, 2026-11-07):** a live's link shared "via Canari" arrives as an incoming share, whose picker (`IncomingShareHost`, mounted at the app root) is OUTSIDE the viewer's subtree, so no mark reached it and it opened on 280, under the viewer, until the live closed. `IncomingShareHost` now marks itself; the same fix covers the reel viewer and the broadcaster overlay. Test: `IncomingShareHost.svelte.test.ts`. The viewer has no other sheet (the header has a viewer COUNT, not a list; reactions are an in-page layer).

### The server's kill switch hides the live surfaces (2026-10-21)

The build switch is not enough once it ships: a store binary cannot be recalled. So every live
surface - the feed card, the viewer, the composer's Live chip - is drawn only when
`livesAvailable(serverLivesMode())` holds (`utils/livesAvailability.ts`): `LIVE_ENABLED` AND the
server's runtime kill switch `platform_config.lives_mode` set to `on`, as `/api/version` last
published it (`lives: { mode }`, parsed by `parseServerVersionInfo`; absent or unknown reads `off`).
It is reactive on the version check, so an admin closing lives takes the card and an open viewer away
at the next refresh (focus, reconnect, mount). An open BROADCAST screen is not torn down by it: its
next segment meets the server's `404`, classified `disabled` by `lib/live/api.ts` (what that screen
then shows on a flip was not read on a phone). The server refuses on
every request whatever the client draws ([lives](../../services/lives.md#the-two-switches-live_enabled-and-lives_mode));
the admin control is `/admin/platform`, built like the calls one (a save sends only the fields that
changed, and is refused when nothing loaded). `livesModesAgree.test.ts` holds the six spellings of
the two values together.

| File | What it holds |
| --- | --- |
| `lib/live/livePlayer.ts` | The MSE player and its state machine; everything outside it (API, seal, media source, timer, the monotonic clock) injected, so it is tested with fake MSE objects and a manual clock |
| `lib/live/liveBufferPolicy.ts` | [The buffer policy](#the-buffer-policy-l-f1-2026-10-27): `classifyLiveWait` (what a `waiting` means) and `LiveBufferPolicy` (the target from the measured delivery cadence). Pure, no timer |
| `lib/live/liveViewerState.ts` | The states, and `liveFailureOutcome`: the ONE decision from a failure to a screen |
| `lib/live/fmp4Segments.ts` | The ONE fMP4 box reader of the live: `initSegmentEnd` (where a segment's `ftyp` + `moov` stop), on the same box-header reader as the [broadcaster's](#the-broadcaster-as-built) `Fmp4Splitter`, and `Fmp4ParseError` (a box it cannot frame: "Live indisponible", `playback`) |
| `lib/live/openLives.ts` | The card's list (the reader's own live left out), `formatLiveElapsed` |
| `lib/live/liveCrypto.ts` | The seal of [format v1](#the-segment-seal-format-v1); the viewer calls `openLiveSegment` and skips a segment on `LiveSegmentOpenError` |
| `lib/live/livePosterView.ts` | `loadLivePoster`: fetch the preview the list named, open it under the `posterKey` served with it (never the live key), fetched once per name, a typed `LivePosterLoad` for every way it ends |
| `lib/live/livePosterCrypto.ts` | The preview's seal (`canari-live-poster-v1`, the segment seal's construction with its own label, so neither opens as the other) and `deriveLivePosterKey`, the HKDF that turns the live key into the poster key |
| `components/live/` | `LiveFeedCard`, `LivePosterImage` (one preview, object URLs revoked), `LiveViewer`, `LiveIdentity` (who is on air: picture and name, a member or an association), `LiveBadge` |

**The card (reshaped by the owner on 2026-11-07, [lives](../../services/lives.md#titles-and-the-preview-image-owner-2026-11-07)).**
At the top of the feed, under the tab row, FOLLOWING THE TAB (owner, 2026-11-19: "Organisations" lists association lives only, `associationId` set; "Pour toi", "Campus" and the custom tab every live the reader may watch - one predicate, `livesForTab`, on the list the server already filtered, never a second visibility rule); hidden during a search and when nothing
is on air. ONE live is a LARGE card (4:5): its preview still, the EN DIRECT badge, the viewer count,
the title (or "X est en live" without one), who broadcasts and the preview's age; SEVERAL are a
horizontal snap carousel of the same cards, compact (3:4). A tap opens the viewer. The preview is
loaded only when the list names a NEW poster (keyed on its name), swapped in once it opened, so the
card never flashes empty; a failed load keeps the picture it had. **A poster is fetched ONCE**:
`livePosterView.ts` keeps the newest opened still of each listed live by its name, so a card drawn
again (one live becoming a carousel, a tab switch) asks the network nothing, and each answered list
drops the stills of the lives it no longer names (`forgetLivePostersExcept`). The bytes come from
the poster's own path, `/api/media/public/live-poster/<id>/<name>`, counted by nginx apart from the
segments; a `429` there is `rate-limited`, a staler picture.

#### The width of the poster fetches (S14, 2026-11-20)

The `Live poster <id>: 429 - -> rate-limited` WARNs at the load of a feed were NOT the request rate
(`limit_req` 25 r/s, burst 50) but the CONNECTION bound of the same location: `limit_conn
lives_posters_conn 4` per address. A feed of about thirty replays mounted thirty covers, each calling
`loadLivePoster` at once, so thirty fetches were open together and everything past the fourth was refused
(the sealed still is small, but `limit_rate 250000` keeps each connection open). The fix is in the request
pattern, not the bound: `livePosterView.ts` holds a module-wide width, `LIVE_POSTER_MAX_CONCURRENT` (3, one
under the bound because nginx may count a request until it finishes, slightly after the client read the
body; the figure lives in the server's `live.constants.ts`, the client mirrors it, and
`live-segments-route.test.mjs` asserts it stays under `limit_conn`); a fourth load waits for a slot, handed straight to the
longest waiter, an abort while waiting never fetches, and a failed fetch frees its slot. No clock, no retry;
the live card and the replay covers share it because they share the loader. nginx is unchanged.

Three limits of this fix, stated so nobody reads more into it. (1) `limit_conn` is per ADDRESS
(`$binary_remote_addr`), not per tab: two tabs, or several readers behind one campus NAT, still add up past
4 and can still get a 429; the client cap cures the single-reader pattern only. (2) The `custom` tab keeps
EVERY live - the PR's own call (the owner's decision only named the `associations` tab). (3) The waiting
line is a plain FIFO with no priority: the live card's refreshed poster queues behind the replay covers
already waiting.

It asks `GET /api/lives` (no seat) when the FEED asks for its first page - the tab load and
`refreshPosts` (pull-to-refresh, retry, reconnect, a publish) bump one counter - AND, while the card
intersects the viewport (`IntersectionObserver`) in a visible page, every `previewPeriodMs` (16 s,
served by `GET /api/lives/limits`, read once and only once a live is on air) - the SAME period the
broadcaster sends a still on, so each read can name a new one. The next read is
scheduled when the last one answered, so two never overlap. **That timer decides nothing**: wrong,
it only makes the picture staler or the list read more often - which is why its period is the
server's. Off screen, in a hidden page or with no live, no timer runs. A lost answer keeps the cards
it shows; a refusal (or the switch's `404`) removes the card. The notification "X est en live" lands
on the feed (D4), where this card is; a deep link to one live is not built.

**The viewer** is an overlay like the reel viewer: a history entry through `bindHistoryOverlay` (Back
closes it, the feed underneath never leaves the page), `coversScreen`, `role="dialog"` named after
the broadcaster, focus on the close button, Tab kept inside (`focusTrap`) and focus back to the card's row on close, a final screen's button focused when it appears, Escape closes, no
other key is taken. The sequence is WP-L1's bench (`tools/live-bench/bench.js`):

1. A MediaSource FIRST - `MediaSource`, else `ManagedMediaSource` (the iPhone, which has no
   `MediaSource`; `disableRemotePlayback` set as it requires) - and `isTypeSupported` of
   `LIVE_RECORDER_MIME`, so an engine that cannot play never takes a seat.
2. `GET /api/lives/:id`: the key and the seat.
3. The join on the NEWEST `LIVE_PLAYER_JOIN_SEGMENTS` (three, the margin) segments. Every segment is SELF-CONTAINED - the recorder's init
   (`ftyp` + `moov`) then one fragment (`moof` + `mdat`), the [broadcaster's shape](#every-segment-is-self-contained) - so
   their init is appended, then their fragments, then a seek to `end - target`, the
   [buffer policy's](#the-buffer-policy-l-f1-2026-10-27) target (6 s at the join: [the margin](#the-margin-the-pace-and-the-last-resort-owner-2026-11-09) of three segments, over the 3 s floor wait plus a poll). Only the newest one is required;
   a first segment with no init is "Live indisponible" (`playback`).
4. A poll every `LIVE_MANIFEST_POLL_MS` from `last + 1`, segments taken in order. **A segment's init
   is appended only when its bytes DIFFER from the last one appended** (a camera re-acquired
   mid-live, e.g. a rotation); an identical one is skipped. MSE allows a new initialization segment
   in the same `SourceBuffer` while the codec STRING is unchanged - resolution, SPS/PPS and audio
   configuration may change; a different codec string would need `SourceBuffer.changeType()`, which
   is not called because the recorder's type is the fixed `LIVE_RECORDER_MIME`. `mode = 'segments'`
   keeps each fragment at its own timestamps, so a re-acquire (timestamps moved FORWARD by the time
   away) opens a second buffered range: the `waiting` at the end of the first seeks across at once,
   and a drift past the target plus `LIVE_PLAYER_DRIFT_SLACK_MS` does the same - one seek, never a loop.
   **The jump to the live edge**: a backlog behind the manifest's `nextIndex` whose media would put
   the video past the target plus its slack anyway (`LiveBufferPolicy.isBacklog`, sized by the
   longest segment measured - five 2 s segments at the margin are played, a sixth is a backlog) asks for the NEWEST window (`?from=` answers the OLDEST ten from that index) and
   takes only its newest segment; a STARVED `waiting` since the last segment (never the wait of a
   seek) is resumed by the next one, where the picture stopped - [never behind it](#the-margin-the-pace-and-the-last-resort-owner-2026-11-09). Each
   poll that brings media calls `play()` if something paused the video. What was played more than
   `LIVE_PLAYER_KEEP_BEHIND_MS` ago is removed.

### The buffer policy (L-F1, 2026-10-27)

**The cause of L-F1, read from the rig's own consoles** (LIVE-WEB-2 and -3, 2026-10-26, Mi 9T app
broadcasting to two Chrome viewers; the dev containers were redeployed since, so the server's side
of that run is gone). Two defects, each enough to freeze a viewer:

1. **The target was smaller than the producer's cadence.** The Mi 9T's recorder handed over its
   init alone at +2.1 s, nothing at the next 2 s tick, three fragments at the one after, then its
   fragments sealed 4-15 ms apart at EVERY other tick: `seal index 3` and `4` at 20.320/20.328, `5` and `6` at 24.326/24.341 - a pair every
   4.0 s, on every chunk of both readings (against 14 % of chunks in WP-L1). The viewer sat a fixed
   `LIVE_PLAYER_TARGET_BUFFER_MS` = 2 s behind, so between pairs it ran dry for ~2 s.
2. **The player read its own seek as a stall.** Every `seek to the live edge (...) at E` was followed
   IN THE SAME MILLISECOND by `stalled at E - 2.00` (`at 9.99` / `stalled at 7.99`, `at 12.01` /
   `stalled at 10.01`): the engine fires `waiting` while it completes a seek. The stall latched, the
   next delivery seeked again (`(stall)`), whose own `waiting` latched again - **a seek at every
   delivery for the whole live**, 3 to 5 seeks in 8 s per viewer.

**The policy** (`liveBufferPolicy.ts`, applied by `livePlayer.ts`):

- **A `waiting` is classified once** (`classifyLiveWait`, typed `LiveWait`): `seeking` when
  `video.seeking` holds (logged, nothing else); `held` when the range holding the playhead has more
  than 0.5 s of media past it; `time-gap` when media lies past a hole ahead (a re-acquired camera,
  crossed at once); `starved` otherwise, which latches the re-anchor.
- **A wait with media ahead is the engine's own, and is no stall** (LIVE-STALL-1, `1.5.1-alpha.8`,
  2026-10-29). W4 logged `stalled at 55.56` at 23:23:04.085. The delivery 3.5 s earlier had left
  52.03 -> 58.19 in ONE range (`ahead 6.17`, which is read from the range holding the playhead, so
  no hole lay before 58.19), and the playhead had advanced at exactly 1x since. It then played on BY
  ITSELF to 55.74 before the next delivery's line, which is printed before any seek. So nothing was
  missing ahead: Chrome fires `waiting` when its decoder or renderer underflows too, and a rig
  running three browsers and an emulator is where that happens. The old player latched it as
  starvation and the next delivery seeked FORWARD to 56.18. That skipped 0.44 s of media for a wait
  no seek shortens, and it failed the row. Now `held` logs `waiting at T with A s buffered ahead
  [ranges] - the engine's own wait`, with no latch and no seek. The NEXT delivery settles it. The
  wait ENDED only if the engine says it plays on: the playhead moved, `readyState` is at least
  `HAVE_FUTURE_DATA`, and the video is not paused. A sub-frame creep (WebKit), or a recovery that
  froze again without a second `waiting`, does not count as an end. An ended wait logs `the
  engine's own wait at T ended by itself after W ms, now at T': held about H ms (budget B ms)`.
  H is the wall time W minus the media played since. A wait that did not end writes the ordinary
  `stalled at T` line, and the delivery re-anchors as for any stall. The proof is the engine's
  state at a delivery the poll was making anyway, not a timer. A seek closes the open wait.
- **The budget, and the decision behind it** (owner, 2026-10-29). A wait of the engine's own that
  holds the picture for at most `LIVE_PLAYER_HELD_WAIT_BUDGET_MS` = 500 ms (`constants.ts`) is no
  longer a stall. No policy constant measures a freeze, so half a second was chosen: about where a
  viewer reads a pause as a hitch. **This moves the bar of LIVE-STALL-1, knowingly**: the old
  forward seek cost the viewer media for a wait that no seek shortens. The rig's judge
  (`liverows.mjs`) IMPORTS the same constant. It still fails a viewer on a hold over the budget,
  and on a wait no delivery showed ended, before the first delivery gap too. Still unknown: WHY the
  engine underflowed, which no line here can name.
- **The longest wait is BOUNDED from the shape of the deliveries, before a gap proves it**
  (LIVE-STALL-1, `1.5.1-alpha.7`, 2026-10-29). `longestWaitMs` is the largest of: the floor
  `LIVE_PLAYER_MIN_TARGET_BUFFER_MS` = one segment plus one poll (3 s, where the WP-L1 Mi 9T viewer
  played 21 min with 0 stalls); the longest wall-clock gap between two deliveries over the last
  `LIVE_PLAYER_CADENCE_WINDOW` (30); and the GROUP BOUND - the most segments one delivery brought,
  times the longest segment measured (the buffered end's growth, unless a hole opened), plus one
  poll. A delivery of K segments means the producer withheld K segments of media, so its next
  handover can come that much later, learnt up to a poll after. A pair of 2 s segments bounds the
  wait at ~5 s AT the pair. The clock is the injected monotonic `now()`: READ to measure a gap, never
  waited on.
- **The anchor sits one poll past that wait** (`targetMs`): a delivery's phase against the poll
  moves by up to one poll, so an anchor exactly at the wait would re-anchor on ordinary jitter. 4 s
  at the floor, ~6 s behind a paired producer.
- **_SUPERSEDED 2026-11-09 ([the margin](#the-margin-the-pace-and-the-last-resort-owner-2026-11-09)): this seek went BEHIND the playhead and replayed shown media; the pace rebuilds a short margin now._** **A delivery that leaves less media ahead than the longest wait re-anchors at once**
  (`reanchor` -> `short`, a seek line `(short)`), never left to stall. Before, the target grew only
  AFTER a longer gap had drained the buffer, and was applied only at a seek: W4 held 3.99 s after a
  delivery with its target at 4118 ms, the next gap was 4223 ms, and it stalled. A buffer that does
  not hold the target behind its edge is left to fill (a clamped seek would replay its start at
  every delivery). Drift seeks past target + `LIVE_PLAYER_DRIFT_SLACK_MS` (`drift`).
- **The replay** (`liveBufferPolicy.test.ts`, "LIVE-STALL-1, replayed"): W4's twenty recorded
  deliveries (gap, segments, media), played at the wall's pace from the state the first left (which
  reproduces every recorded "ahead" to 0.02 s up to the stall). The rule this replaced stalls at
  delivery 10, the rig's stall (and 10 ms short before delivery 13, where the rig's video, slowed
  70 ms by its stall seek, did not). This policy: one re-anchor at the first pair, no stall, and
  never under 1.3 s ahead after it.
- **A stall latched while a delivery is awaited is re-anchored on that delivery** (LIVE-STALL-1,
  2026-10-29). The poll reads the stall latch AFTER its segment fetches, opens and appends, never
  before them, and only the re-anchor it asks for (`seekToEdge` answering that it seeked) clears it.
  Before, the poll snapshotted the latch as the manifest arrived and cleared it unconditionally after
  the appends, so a `waiting` that fired DURING the fetch was wiped with no seek and the viewer
  stalled again seconds later (W4 on dev `1.5.1-alpha.6`: manifest 44.042, stall latched 44.471,
  segment opened 44.768, stalled again 48.794). A stall latched during the trim that follows stays
  latched for the next delivery. No timer is involved: the rule is the ORDER of the read.
- **One debug line per delivery** says what it did to the buffer: `delivery of N appended of M taken
  (a-b), gap G ms: end E0 -> E1, at T0 -> T1, ahead A0 -> A1 s, ranges [R0] -> [R1]` - `M` segments taken in `a-b`, of
  which `N` were appended (the rest skipped: gone or unopenable); the buffered end, the playhead and the
  media playable ahead of it, before the first fetch and after the last append (before any seek,
  which has its own line). At most one per poll, the bound of the seek line beside it. It separates
  a producer whose segments carry uneven media (`E1 - E0` against `N`) from a player
  that drifts (`T1 - T0` against the gap). `R0`/`R1` are EVERY buffered range (`[a-b c-d]`,
  `formatLiveRanges`), since 2026-10-29: a hole ahead of the playhead shows there and nowhere else.
  The rig forgives it on a viewer seat (`liverows.mjs`).
- **An outage is never a cadence** (`interrupt`, typed `LiveCadenceBreak`): a catch-up jump, a
  retried step, a broadcaster the manifest says is quiet. So a 20 s loss of network never leaves a
  viewer 20 s behind.
- **The join takes the newest three segments** (two until 2026-11-09), so the first frame starts with the 6 s margin ahead.

**The price**: a regular producer (iPhone) is watched 4 s behind its buffer's end (2 s more than
the first 2 s target), an Android producer delivering in pairs ~6 s; and the first pair costs one
backward seek of up to ~2 s (seen video replayed once) where it used to cost a stall. A paired
producer cannot be played smoothly with less buffer than its period plus the poll.

**Not changed, and unverified**: the PRODUCER. Why the Mi 9T's recorder (2 s timeslice, 2 s
keyframes) emits on every other tick only is not known; a shorter timeslice might hand each fragment
over as it completes, but that is a hypothesis no device has read, and installed broadcasters keep
their cadence anyway - which is why the viewer must follow whatever cadence it receives.

**Verified by tests** (`liveBufferPolicy.test.ts`; `livePlayer.test.ts`'s "the buffer policy"
block, whose cases fail against the old player - the `short` re-anchor among them; the mid-fetch stall case holds the segment
fetch open by hand and fails against the player that snapshotted the latch). **Owed on hardware**: L-F1's reading again on
the pre-release that carries it - the Mi 9T broadcasting, a phone AND a browser watching, 0
`stalled` lines past the first delivery gap and no `seek ... (stall)` loop.

### The margin, the pace, and the last resort (owner, 2026-11-09)

**The report** (owner, production, 2026-11-09): with the link bad, probably on the broadcaster's
side, the viewer REPLAYS THE CURRENT SEGMENT IN A LOOP until the next one arrives. He asked for a
few seconds of margin to hide it, a slower playback, and a loading screen as the last resort.

**The cause, in `livePlayer.ts` before this fix** (`seekToEdge`, `video.currentTime = Math.max(start,
end - target / 1000)`, reached from `poll`'s `why = stall ? 'stall' : ... : this.policy.reanchor(...)`):
two re-anchors put the playhead at `end - target`, which lies BEHIND it whenever the media ahead is
under the target - and that is exactly when both fired. `short` fired on every delivery that left less
than the longest wait ahead; `stall` on the first delivery after a dry buffer. A broadcaster on a bad
link delivers every segment late, so EVERY delivery seeked the viewer back over the ~2 s it had just
watched: the loop. "The price" above even named it ("one backward seek ... seen video replayed
once"), counted once, when a late producer makes it per segment. **Reproduced** by
`livePlayer.test.ts`, "a broadcaster on a bad link": the manifest stands still for three polls, then
five, the video plays at the wall's pace between polls and every write of `currentTime` before the
furthest media shown is a replay - **seven replays of ~2 s against the old player, none now**.

**The rule now: a seek goes forward or nowhere** (`liveSeekPoint`, `liveBufferPolicy.ts`, the one
place the playhead's next position is decided). The anchor `end - target` is taken only when it lies
AHEAD (a join, a backlog jumped, a drift past the slack, a hole crossed); a playhead with nothing under
it goes to the first media past it; one with media ahead stays. A frozen engine (its own wait that
never ended, media ahead) is seeked IN PLACE at worst, which restarts its decoder and shows nothing
twice. Margin is media not yet shown, so only two things make it: the join's anchor, and the pace.

**The margin** - `LIVE_PLAYER_MARGIN_SEGMENTS` = 3 (`constants.ts`): the target is never under three
segments of the length the deliveries measure (`LiveBufferPolicy.segmentMs`, 2 s before any), so 6 s
on a regular producer (4 s before), still `longestWait + poll` when that is larger (a paired producer:
~6 s, unchanged). Three, not two: two segments is the floor wait plus a poll, which ONE segment a
second late already drains; the third absorbs a late segment of the producer's own length. More would
add latency to every viewer for a lateness nobody measured. The join takes three segments
(`LIVE_PLAYER_JOIN_SEGMENTS`). **Price**: 2 s more latency on a regular producer.

**The pace** (`LiveBufferPolicy.pace`, typed `LivePace`; rates in `constants.ts`): read at every
manifest poll, the timer the player has anyway - no new one.

| When | Reading | Pace |
| --- | --- | --- |
| at a delivery (the media ahead at its peak) | under `target - poll` | `slow`, `LIVE_PLAYER_SLOW_RATE` = 0.9x |
| at a delivery | over `target + poll` | `fast`, `LIVE_PLAYER_FAST_RATE` = 1.05x |
| at a delivery, while `slow` / `fast` | crossed `target` itself | `steady`, 1x |
| between deliveries | under `target - longestWait` (the sawtooth's floor: the producer is later than its own shape) | `slow`, at once |

A band of a poll each side of the target (a delivery's phase against the poll moves its peak by up to
one), and back to 1x only at the target itself, so jitter never flips the rate; between deliveries the
pace only slows. One debug line per change (`pace slow (0.9x), A s ahead, target T ms`), never per
poll. 0.9x rebuilds a tenth of a second per second played - one 2 s segment back in 20 s - with the
voice kept: the viewer's adapter sets `preservesPitch` with every rate. 1.05x is gentler: being late
costs latency, never a stall, and a viewer past the drift slack is still seeked forward.

**The last resort - a dry buffer**: a STARVED `waiting` latches the stall as before, and now the player
tells the screen (`onBuffering(true)`); `LiveViewer` draws the kit's `MediaSpinner` over the frozen last
frame (no loop, no black) while the state is `playing` ("reconnecting" and the final screens say their
own thing). The next delivery that leaves media ahead of the playhead resumes it where it stopped,
`onBuffering(false)`, and ONE info line closes it: `stalled D ms (resumed), from a margin of M ms,
target T ms` - D from the latch (or from the start of an engine's own wait that never ended) to the
delivery, M the media ahead the last delivery had left. A stall a final state or a close ends says
`(ended)`, `(stopped)`, ... in the same line. One line per stall, never per poll: a log export counts
how often viewers stall and after how much margin. The rig's judge (`liverows.mjs`) skips that line
(the `stalled at` line before it is what it counts) and forgives the pace line on a viewer.

**Verified by tests** (`liveBufferPolicy.test.ts`: `liveSeekPoint`, the pace thresholds, W4 replayed
with the pace - no stall, no seek, never under 0.55 s before a delivery; `livePlayer.test.ts`: the
bad-link loop, the stall told and closed once each, a short margin slowed rather than seeked, a long
one sped up, a late manifest slowing before it runs dry; `LiveViewer.svelte.test.ts`: the spinner over
a dry buffer, gone on the next segment, 0.9x with the pitch kept). **Owed on hardware**: the owner's
case again, a broadcaster on a throttled uplink and a phone watching - no replay, a slower picture, the
spinner only when the margin is gone, and the `stalled` lines' count in the export.

**Failure -> screen** (`liveFailureOutcome`, one table, tested):

| What came back | Screen |
| --- | --- |
| `full` (`503 LIVE_FULL`) | "Live complet" with "Réessayer"; no automatic retry (never hammered); no seat to give back |
| `seats-unavailable`, `rate-limited`, `unavailable` (a bare 5xx), `retry-segment`, a transport failure | "Reconnexion...", the same step again after 1 s doubling to 8 s - **never "complet"** |
| `ended` (`410`), or `not-found` once the key was served | "Le live est terminé"; no timer left. Every final screen pauses the video, and gives the seat back: an ordinary end's purge waits for its seated viewers ([lives](../../services/lives.md#deletion-at-the-end-plus-a-sweep-q10-l3)), so a seated viewer reads `410` and fetches the segments its last manifest named; a viewer that joins after the purge reads `404` |
| `not-found` before the key, `removed`, `disabled`, `refused` | the neutral "Live indisponible" |
| An engine with no MSE or no `avc1`/`mp4a` support | "Live indisponible" (`unsupported`) |
| The joining segment that does not open, or three segments in a row | "Live indisponible" (`undecryptable`); one segment that does not open, or one the server no longer has (`404`), is skipped |
| Three failed appends in a row, or the `<video>`'s `error` event | "Live indisponible" (`playback`); the two failure counts are kept apart, so a segment that opens never hides an append that fails |

A `410` whose body says `endReason: 'cut'` (a moderator cut the live, WP-L8) is its OWN screen, `live_viewer_cut_title` ("Ce live a été interrompu par la modération"): `LiveRefusalError.endReason` carries the body's value (a value this build does not know is `null`, never a guess), `isLiveCut` is the one test, and the viewer state is `{ kind: 'ended', cut }`. A `404` after the join is still the plain end: nothing keeps a deleted live's reason to answer it with, so a viewer polling the second after a cut may read "terminé" - the cut screen is for the `410` the server's `live_cuts` row answers.

**"Reconnecting" for the broadcaster** is read from the manifest's `serverNow - lastSegmentAt`, BOTH the
database's clock, past `LIVE_BROADCASTER_QUIET_MS` (three segments); the end itself stays the
server's 60 s window. **The time on air** is `serverNow - startedAt` at each poll, the same clock, so
it needs no timer and never compares the device's clock with the server's.

**The seat** goes back by `DELETE /api/lives/:id/seat` when the viewer closes and on `pagehide` (best
effort: the 30 s lease is the bound); a key that arrives after a close gives its seat straight back;
a page restored from the back-forward cache starts again. **A close or a retry aborts the run's segment downloads** (`fetchLiveSegment`'s `signal`), so no fetch keeps a connection beside the next run's under nginx's per-address `limit_conn`. **Sound** is the app's one answer
(`videoSound`, `followVideoSound`), remembered per device since 2026-11-09; a `play()` refused with
sound is retried muted for this session only (`muteForRefusedStart`, the stored choice kept); the
kit's speaker or a tap on the picture unmutes, and a live has no hold-to-pause
([video-player](video-player.md#the-live-viewer-on-the-kit-step-e)).

**Logs** (`[LIVE]`): entry, every state change and decision at `debug`; refusals at `warn`; a defect
or an unopenable segment at `error`; segments SUMMARISED (one line per 30 played and at the stop),
never one line each; the key and segment bytes never.

**Verified by tests only** (`livePlayer.test.ts`, `liveViewerState.test.ts`, `fmp4Segments.test.ts`,
`openLives.test.ts`, `LiveFeedCard.svelte.test.ts`, `LiveViewer.svelte.test.ts`). **Owed on hardware**:
check Y of [device-verification](../../device-verification.md#y-watching-a-live---owed-on-both-phones-mi-9t-iphone-12),
with the [broadcaster](#the-broadcaster-as-built) on the other phone. **Known gaps:** `ManagedMediaSource`'s `endstreaming` hint is ignored
(read on the iPhone in check Y); **a live now has its own page, `/lives/<id>`** (2026-10-31): the Share button of both screens shares it (`live/shareLive.ts`, through the post mechanisms: system sheet in the phone apps, a copy elsewhere; whether the Android sheet backgrounds the page, which the broadcaster would read as `away`, is owed on a device), it is claimed as an app link (`/lives/*` in `appSiteAssociation.ts`, `tauri.conf.json`, the Android manifest) and it is where `fr.emse.canari://live/<id>`, the "X est en live" push, lands. The page opens the viewer; a 404/410 (ended, or not visible to the reader - the server answers both alike) reads "Ce live est terminé", never a raw error (`live/liveRoute.ts`). **The push skips devices known to run a build below `1.5.4`** (the lives floor): social-service puts `minAppVersion` in the push data (since 2026-11-10 from the key's floor in `notification-client-floor.ts`, [one table for every key](../../legacy-compatibility.md#the-client-floor-of-every-notification-type-owner-2026-11-10)), chat-delivery's `sendPushToUser` drops tokens whose `key_package.deviceAppVersion` is below it and strips the key; a device whose build was never reported is kept (and counted in the log). **Screens, 2026-10-31 (owner):** the chat has no box and scrolls (`live/chatScroll.ts`: follow only from the bottom, else a chip); a tap on a line opens its Report / Hide; the broadcaster's End is small at the top right and asks; "En direct" in the composer closes it and the posts page hosts the live.

## The broadcaster (as built)

WP-L5's broadcaster half, built 2026-10-19 on the client foundation and the seal above, **behind
the viewer's switch, the ONE `LIVE_ENABLED`: on in every build since the production flip of
2026-10-30**, with the server's switch in the same commit ([live-production](live-production.md)).
Chat and reactions (WP-L6) and moderation (WP-L8, WP-L8b) were built after this section was written.

| File | What it holds |
| --- | --- |
| `lib/live/fmp4Segments.ts` | The pure fMP4 reader: `Fmp4Splitter` turns recorder chunks into one init and its fragments (a box cut across chunks is carried), reads whether each fragment's video starts on a sync sample, `composeSegment`, and `rebaseFragment` (the media-time shift below) - and the viewer's `initSegmentEnd`, on the same box-header reader. |
| `lib/live/liveSegmentPipeline.ts` | Chunk -> fragments -> segment -> seal -> queue, ONE chunk at a time through one promise chain: the index is read from `uploader.nextIndex`, sealed for and enqueued with (no second counter). A summary line every 15 segments. |
| `lib/live/liveRecorder.ts` | `MediaRecorder` with `LIVE_RECORDER_MIME`, 2.0 Mb/s, 2 s timeslice and keyframe interval; no second container (an engine that cannot record that exact type cannot broadcast, said before Start). |
| `lib/live/liveDevice.ts` | The camera at 1280x720 + microphone (lens asked as the reel camera does: exact on a phone and on a switch, ideal on a desktop's first capture, `utils/cameraFacing.ts`), the Screen Wake Lock (every request carries a ticket, so a lock answered after a release or a newer hold is given straight back: hold -> release -> hold never leaks one), the Battery API reading. |
| `lib/live/liveBroadcast.svelte.ts` | The state machine: `preview -> starting -> live <-> away -> ending -> ended`, every dependency injected. |
| `lib/live/liveStudio.svelte.ts` and its parts | A desktop live's scenes: the composed stream the recorder records instead of the camera's ([scenes](#scenes-on-a-desktop-live-owner-2026-11-14)). |
| `components/live/LiveOverlay.svelte`, `LiveBroadcaster.svelte` | The full-screen layer (portal, `coversScreen`, one history entry, the edge swipe) and the broadcast screen. The viewer's identity chip is `LiveIdentity`, a different component. |

**One machine per screen, one screen per target (2026-11-20).** `LiveBroadcaster` makes its
`LiveBroadcast` ONCE, at mount (`untrack`), never as a prop fallback: a fallback is a `derived` of the
props it reads, and the feed passes `associationId={liveTarget.associationId}`, so a feed that assigned
`liveTarget` a new object under a mounted screen made a fresh machine whose limits were never read (the
pre-live sheet stuck on "Reading the live's rules", no request) while the machine it replaced was never
disposed. Measured on dev by "Publier" then "En direct" past an ended screen (the feed's button is
reachable past the layer by the keyboard or a script): two extra `[LIVE-BROADCAST] screen for` lines,
no `GET /api/lives/rules`, Start greyed. The feed's `onGoLive` now refuses to re-target an open screen
(a `[POSTS]` warning; the screen stays, closed by its own Close). Tests: `LiveBroadcaster.secondLive.svelte.test.ts`
(the feed's getter shape re-targeted after an end: one machine) and `page.goLive.svelte.test.ts`.

**The entry.** The post composer's chip row carries "En direct" when `livesAvailable(serverLivesMode())`
holds - `LIVE_ENABLED` AND the server's runtime kill switch on ([below](#the-servers-kill-switch-hides-the-live-surfaces-2026-10-21)). The live
goes out under the identity chosen in the composer: the member, or an association they may post as
(`associationId`; the server checks `POST_AS_ASSO`). Never anonymous: the chip is not drawn while
"anonymous" is chosen, nor while the chosen association is missing from the list read.

**The pre-live screen is the rules, shown before EVERY live (L11)**: visible like a post by the same
identity and only while on air; reportable and cuttable by moderation; with no longest duration (L4, 2026-10-31); the
camera may be away at most `reconnectWindowMs`, read from `GET /api/lives/limits`. A warning
under 60 % battery where the engine has the Battery API (Android; WebKit has none), charging or not
(WP-L1 drained ~40 %/h on a charger). Start is the acceptance; **nothing records the acceptance on
the server** (owed if L11's "accepted before a member's first live" must be provable).

**The pre-live screen reads the member's right to broadcast (2026-11-15).** `LiveBroadcast.loadLimits`
reads `GET /api/lives/standing` with the limits and the rules (`fetchLiveStanding`, `LiveOwnStanding`:
`cutsOnRecord`, `suspendedUntil`, `withdrawnAt`), and Start waits for the three. A running suspension
or a withdrawal is SAID on the sheet (`data-live-standing`: the suspension with its end date, the
withdrawal's sentence - the strings the two start refusals already had) and Start is disabled, so
the member no longer learns it from a refused `POST /api/lives`. Rules of the read:

- **No clock on the client.** `suspendedUntil` is non-null only while the server judged the
  suspension running; `standingBar` reads the field, never compares it to `Date.now()`. A sheet
  left open past the end keeps the sentence until its "Retry" button reads the three again
  (`loadLimits`), which is also how a withdrawal staff lifted is found.
- **The server still decides at the start.** A cut or a withdrawal that lands between the read and
  the Start is refused as before (`LIVE_BROADCAST_SUSPENDED`, `LIVE_BROADCAST_WITHDRAWN`); the
  standing is then read again and its sentence REPLACES the refusal's - one sentence, not two. If
  that re-read fails, it is the limits' "could not read" with its Retry, and Start waits.
- **Cuts on record with no suspension say nothing**: the first cut already told the member (the
  `live_cut` notice and push). No sentence was decided for it on this sheet.

Tests: "the right to broadcast, read before Start (WP-L8)" in `liveBroadcast.svelte.test.ts`, the two
standing cases of `LiveBroadcaster.svelte.test.ts`, the route in `api.test.ts`. Read on the web, the iPhone 12 and the Mi 9T
(2026-11-16, [readings](../../device-verification.md#the-mi-9t-readings-of-2026-11-16-fourth-sitting-the-pre-live-suspension)).

**The title and the preview (owner, 2026-11-07).** The pre-live sheet carries an optional title field
when the limits serve `titleMaxChars`: one line, cut at 80 CODE POINTS as typed (`liveTitle.ts`,
the server's rule mirrored - an `<input maxlength>` counts UTF-16 units and would refuse half the
emoji the server takes), sent with the start, blank as none. On air, a chip under the badge row
shows it (or "Ajouter un titre") and opens an inline editor; `saveTitle` sends `PATCH` and shows
`invalid`, `offline` or `failed` when it was not taken, keeping the previous title.

The preview still is grabbed from the screen's own `<video>` (the camera or a shared screen alike):
a canvas 480 px wide (never upscaled), JPEG at quality 0.7 - JPEG because WebKit has no WebP
encoder - sealed under the POSTER key (`deriveLivePosterKey`: WebCrypto HKDF-SHA256 of the live key,
salt the live id, info `canari-live-poster-v1`, derived once per live - a key that opens this image
and no segment or chat line, [lives](../../services/lives.md#titles-and-the-preview-image-owner-2026-11-07))
and `PUT` by `LivePosterSender`. **Its cadence is the segment index, not a clock**: segment 0, then
every `posterEverySegments(previewPeriodMs)` segments - the server's ONE preview period (16 s) in
2 s segments, so 8 - and a broadcaster with no segment going out sends no preview. One turn at a time
(a due index during a turn is skipped, not queued), no retry (the next turn is a fresh frame), an
ended live stops it for good, a frame over `posterMaxBytes` is skipped; every turn's outcome is
typed (`LivePosterTurn`) and logged.

### Every segment is self-contained

**ONE SEGMENT = the recorder's init (`ftyp` + `moov`, ~1.2 kB) + ONE fragment (`moof` + `mdat`,
~600-800 kB)**: 0.2 % more bytes, for three things no viewer has to work out - a join at ANY index
with no hunt for segment 0, the Android/iOS difference in the first chunk gone (Android's first chunk
is the init alone and produces no segment; iOS's is init + media), and a camera re-acquired after a
background (a new recorder, a new init) needing no signal. A chunk carrying two 2 s fragments (14 % on
Android in WP-L1) becomes TWO segments, so a segment is always about 2 s. Each fragment's keyframe
start is READ and counted (`not on keyframe` in the summary); one that does not start on a keyframe is
still sent (the ingest is gapless) and logged - WP-L1 measured none.

The [viewer](#the-viewer-as-built-2026-10-19) appends a segment's init only when it differs from the last one
appended; MSE would accept a repeated init, so that is economy, not correctness.

### Audio drifts ahead of the video under 15 fps (2026-11-19)

**The report** (owner, 2026-11-19, a desktop browser): in sync on arrival, then the sound runs further
and further ahead of the picture the longer one watches. A join or a seek puts it back.

**The cause is one guessed duration and MSE's discontinuity rule.** Chromium's MediaRecorder MP4
muxer writes each video sample's duration from the next frame's timestamp; the LAST frame of a
fragment has no next frame yet, so it is written as **999/30000 s (1/30 s) whatever the camera runs
at**. Audio's last sample is written short by 1.6 ms only. MSE's coded frame processing calls a frame
a DISCONTINUITY when its decode time lies more than **twice the previous frame's duration** after
that frame - so once the camera runs **under 15 fps** (an Android camera in a dim room drops to
12.5), every fragment boundary is a discontinuity: the next frame comes 80 ms after the last one,
against a stated 33 ms. MSE then restarts every track's coded frame group; Chromium's recorder writes
the AUDIO track first, so part of the audio already appended is dropped and the audio renderer plays
what remains back to back. **The sound gains about one frame gap per fragment, ~23 ms a second**,
cumulative until a seek or a join empties the buffer.

**Measured** on dev, with a content-agnostic meter (the played sound cross-correlated against the
segment's own audio at the presented video frame) and with a known-sync source (a flash and a beep on
the same clock): a Mi 9T broadcast at 12.5 fps drifts **+23 ms/s** in both the live and the replay
append paths; the beep led the flash by a further **~520 ms over 61 s**. The same segments with the
rule below: **flat, -32..+31 ms over 80 s**. iPhone segments (WebKit's recorder writes real
durations, video timescale 600) and Chromium segments at 30 fps measured flat over 300 s. **Camera
flips are not the cause**: a generation boundary is a gap the live player's `time-gap` seek crosses
(or an overlap MSE trims), and gaps of 0.7 s and overlaps of 0.3 s measured flat.

**The rule, applied by the viewer to every fragment it appends** (`holdLastFrameInterval` in
`fmp4Segments.ts`, both `LivePlayer.take` and `ReplayPlayer.appendMedia`): when the last video sample
is SHORTER than the one before it, it takes that one's duration - the interval the camera was
actually running at - capped at the fragment's own end (where its audio ends, `tfdt` plus its
durations, read from the same fragment), so a stall before the last frame is never stretched over the
next fragment. The duration appended is at most the previous interval and never past the fragment;
the error stays inside one fragment and never accumulates, and the gap to the next fragment stays
under MSE's threshold, so no discontinuity is declared. On the Mi 9T's 12.5 fps output the audio
ends 127-149 ms after the last frame starts, against a 78-83 ms interval: the cap does not bind on
ordinary output. A last sample as long or
longer is a frame really held and is left alone. It is **stateless, one fragment at a time**: nothing
is carried from the previous fragment, so no interval crosses a recorder generation, and a fragment
with ONE video sample (no interval of its own) is left as written. No periodic re-anchor: the cause is
in the bytes we append, not inside the engine, so it is removed there. The players count in their summary line
(`N last frames held`) the corrections that more than DOUBLE the written duration - the ones that
remove a discontinuity, under 15 fps - and log the first of a run at debug, with the values; the
millisecond nudges at 30 fps are applied and not counted. The rule assumes nothing about the number
of `trun`s (Chromium and WebKit write one per track per fragment; several are read in order).

**Why the viewer and not the broadcaster**: the viewer is the only place that also fixes the replays
already stored (three days) and lives from app versions already installed; a second copy at the
broadcaster would be duplication. **A replay saved to the gallery** (`replaySave.ts`) is a file of the
recorder's bytes and is NOT corrected - and does not drift: a native player places each fragment by
its `tfdt` and has no MSE discontinuity rule to drop audio by. **Read (S13, 2026-11-20, `1.7.1-alpha.5`)**: the Mi 9T broadcast 14.6 min watched in desktop Chrome, its front camera in the dark delivering 12.4-12.9 fps for the last 6.4 min (a dark surface and a saturated CPU left the back camera at 30 fps; flipping to the front camera did it); the viewer logged `191 last frames held` and the stream-level offset (audio end minus video end) went 58.6 ms at the start, 78.9 ms at the first fragment under 15 fps, 50.3 ms at the end: it did not grow ([S13](../../device-verification.md#the-readings-of-2026-11-20-s13-171-alpha5-replays-sound-under-15-fps-messages-and-the-iphone)). The method is the stream's own timestamps, not a clap.

### Background, a lens taken, and the same live

The camera is **given back when the app is hidden, on both platforms** (the reel camera's rule), the
recorder stopped first so its last chunk still goes out. That makes WP-L1's two behaviours one path:
the Android WebView ENDED the track ~6 s after `hidden`, Safari MUTED it - neither reaches a recorder
that no longer exists. On return the server is read first (`GET /api/lives/:id`): ended (`410` /
`404`) is the end screen "stopped while the camera was paused"; any other answer, or none, re-opens
the camera and starts a NEW recorder on the SAME live - the index continues, the screen is held again.
**A new recorder restarts its media time at zero, so its fragments' `tfdt` are shifted by the time
since the first recorder started** (`rebaseFragment`): the timeline viewers append stays monotonic and
the pause is a GAP the player seeks over, never a jump back. A lens ENDED while visible (another app
took it) and a recorder `error` go `away` the same way, with a Retry. A `mute` on air is logged and
nothing else: nothing records twice.

**Each recorder's chunks are pushed with ITS pipeline generation, fixed when the recorder is
created** (`push(generation, chunk)`): the old recorder's last chunk, delivered by its `stop` after a
new generation began, still lands in the old splitter with the old init and offset. The return also
WAITS for the paused recorder's `stop` (bounded) and closes its generation before starting the next
one; a generation closed with bytes still in its splitter (a box cut short) is LOGGED as lost. A
generation BREAKS on two things - the chain itself never rejects: a chunk it cannot read (a Blob
read that rejects) or frame, and `MAX_CONSECUTIVE_DROPS` (3, ~6 s) fragments IN A ROW that could not
be sent (a rebase that failed, a seal that threw, a segment over the server's `segmentMaxBytes`). A
single dropped fragment is a gap in the picture and is only counted; a run of them is a recorder
whose output does not get through. Either way the pipeline TELLS the state machine (`onBroken`),
which goes `away` with the camera given back, a sentence saying what the camera records could not
be sent (`awayProblem = 'unsendable'`) and a Retry that starts a fresh recorder. **Before
2026-10-19's review a drop was only counted**, so a recorder whose every segment was over 4 MB stayed
"on air" with nothing sent. **That a new recorder restarts its media time at zero is an ASSUMPTION** WP-L1 did not measure:
LIVE-B1 row 8 reads it.

### The screen stays on while broadcasting on the iPhone (2026-11-08)

The broadcaster holds the screen from on-air to the end (`liveBroadcast.svelte.ts`: `hold()` when
the recorder starts, `release()` on every stop and finish). WKWebView refuses the Screen Wake Lock,
so the holder is chosen by platform: `screenAwakeHolder('live')` (`mobile/screenAwake.ts`) - the
iOS app's idle timer through the `canariIdleTimer` handler, `ScreenWakeLock` tagged `LIVE-WAKE`
elsewhere. Native keeps a SET of owners (`call`, `live`), so a call ending during a live never lets
the screen sleep under the broadcast, and the other way round; the mechanism, the page-load reset
and the tests are in [calls](calls.md#the-screen-stays-on-during-an-iphone-video-call-2026-11-08).
The viewer takes no hold on any platform, before or after this change; whether the screen
dims while WATCHING on the iPhone is not read.

**Owed on the iPhone 12:** a live broadcast left untouched past the auto-lock delay - the screen
stays on; `[LIVE-WAKE] iOS idle timer held` and `owners=[live] disabled=1`; at the end `released`
and `disabled=0`; and a video call received during a live (if the bench allows it) - hanging up
leaves `owners=[live] disabled=1`.

### Upload health and the end

`LiveSegmentUploader` gained `onRetry(index, attempt, error)`: a retried send shows a quiet
"Reconnexion..." badge with the backlog (a plural), and the next stored segment clears it.

**The backlog is CAPPED in this layer, not the uploader's** (the queue in `api.ts` is unbounded,
~230 MB in ten minutes offline), and **the cause is read from the last segment the server STORED,
not from the count**:

- nothing stored for longer than `reconnectWindowMs` (since the start, before the first, and RESET on every return to air - nothing is stored while
  away, so an absence is never read as silence): the
  broadcast ends itself as `connection-lost` - the server has ended a live that silent anyway;
- still storing, but past `ceil(reconnectWindowMs / LIVE_SEGMENT_MS)` +
  `LIVE_BACKLOG_MARGIN_SEGMENTS` (5) segments waiting: an uplink slower than real time. At 80 % of
  real time the queue grows one segment in five and crosses the cap in ~6 min while the server
  still receives; the live ends as `upload-too-slow` ("the connection sends more slowly than the
  camera records"), never as a lost connection.

Either end drops the queue (`uploader.stop()`) and asks `/end` best-effort. The clock is the
injected monotonic `now`, read only when a segment is queued, stored or retried.

**The End button** (confirmed; Back and the edge swipe ask the same question) stops the recorder -
waiting for its last chunk at most `LIVE_RECORDER_STOP_BOUND_MS` (one segment + 1 s; a recorder
that never fires `stop` is logged and abandoned) - flushes the pipeline, and **gives back the camera
and the screen lock THEN**, before any network wait. What is left is the queue reaching the server,
waited for at most `reconnectWindowMs` (past it the server ended the live by absence; the unsent
queue is dropped, logged); the "ending" screen says so and offers "Quitter sans attendre", which
disposes the screen and ends the live best-effort. Then `POST /end`; a `410` the uploader hears
while the End drains labels the end screen as the server's (or as a cut, below), never as
the member's. On air, a `410` from the uploader ends the screen with no end call - the cause is
`cut` when its `endReason` says so (title `live_broadcast_cut_title`, no sentence under it:
"Votre live a été interrompu par la modération"), `server` otherwise (the sentence no
longer mentions moderation); a cut read on return from the background (`fetchLive` answering `410`
`cut`) and one answering the End are the same cause; any other stopping refusal ends it as failed and calls `/end`; the screen unmounting or
`pagehide` ends what is on air best-effort; a killed app is the server's absence rule. A start now ENDS the account's own
open live on the server (2026-11-25), so a previous screen killed never blocks it; `LIVE_ALREADY_OPEN` only
means two starts raced, and is not resumed.

**What the server does not give, so the client does not show it:** who watches - only how many
([the viewer count](#the-viewer-count-2026-10-21), since 2026-10-21). The reason of a `410` is in the body (`endReason`) since WP-L8, and the
two ends that are not the hour or the broadcaster's own (`dropped`, `erased`) still share the
generic sentence.

**A live that seemed to stay up after "Terminer" (iPhone, `1.6.8-alpha.3`, seen once, low
certainty).** The alert it showed, `server-while-away`, only the phase `away` produces, so it
cannot come from the End path; the one defect found there (the screen awaiting the server's answer)
is fixed by #3173 (`#deliverEnd`, in `v1.6.9`). Closed 2026-11-14 without a reproduction
(production had held no live at all). If it is seen again, two lines decide it:
`[LIVE-SCREEN] end asked in <phase>` with no `end returned` means the confirmation never reached
`broadcast.end()`; `end returned in ended (broadcaster)` followed by `ended (server-while-away)`
means a second live.

### The moderation client (WP-L8's client half, 2026-10-19)

Behind `LIVE_ENABLED` (every build since 2026-10-30). The `live_cut` bell row (type `live_cut`, `postId` = the live,
`actorId`/`actorName` empty, `text` = the reason CODE): `NotificationRow` builds the sentence
(`notif_live_cut_text`) and appends the `moderation_reason_*` label, draws a neutral disc instead of
an avatar of nobody, and is NOT activatable (`notificationHref` answers `null`: the live is deleted).
No push yet. The admin queue (`/admin/moderation`, content moderators only - the page already
redirects anyone else, and the server answers `403 LIVE_CUT_FORBIDDEN` regardless): a `live` report
renders `ModerationLiveBlock` (state `open`/`ended`/`cut`/`gone`, broadcaster, start and end, the cut
reason, the live id with a copy control - there is no admin route that opens a live, the viewer is
an overlay - and "N coupures précédentes" when the broadcaster was cut before) and, only on `open`
and `ended`, the "Couper le live" button. It opens `ModerationLiveCutDialog`: reason (the four report
reasons), details (500), then a CONFIRMATION step naming the broadcaster with the repeat count, and
only then `POST /api/lives/:id/cut` through `cutLive`. A repeat (`newlyCut: false`) is still a
success and the page says "already cut"; a refusal gets its own sentence by `code` and returns to
the form.

**The strike ladder's staff half (2026-10-21, built; server #2172).** A `live` report row also carries
the broadcaster's standing (`ReportedLive.broadcasterStanding`, the server's `LiveStanding`: cuts on
record over the rolling 90 days, `suspendedUntil`, `withdrawnAt`, `withdrawalDue`), drawn by
`ModerationLiveBlock` as "N of 3 cuts on record", the suspension's end or the withdrawal's date, and
"the withdrawal is due" - a standing view that needs NO new endpoint, because the queue already reads
it per broadcaster. The "Retirer le droit" button exists ONLY while the server says `withdrawalDue`
(never from a client-side count; `LIVE_WITHDRAWAL_FROM_CUTS` and `LIVE_STRIKE_WINDOW_DAYS` in
`live/constants.ts` only draw the "N of M") and stays offered on a `gone` live, where the broadcaster
is all that is left to restrict. It opens `ModerationLiveWithdrawDialog` (reason, details, one red
confirm) and calls `withdrawBroadcaster` = `POST /api/lives/broadcasters/:userId/withdrawal`; refusals
are sentenced by `code` (`LIVE_WITHDRAWAL_FORBIDDEN`, `LIVE_WITHDRAWAL_NOT_DUE`, the two invalid-input
codes); a repeat (`newlyWithdrawn: false`) is a success the page words "already withdrawn".
**Lifting a withdrawal (2026-11-17, built):** on a row whose standing carries `withdrawnAt`, the same
people who may withdraw (`canMuteReportedUser`) get "Rétablir le droit"; ONE `showConfirm` naming the
broadcaster says a running suspension stays (the standing is derived from the cuts, which the lift
leaves on record), then `liftBroadcasterWithdrawal` = `DELETE /api/lives/broadcasters/:userId/withdrawal`.
The answer goes to the page, which toasts "rétabli" or, on `lifted: false` (a repeat, or another
moderator first), "n'était plus retiré", and re-reads the queue; a refusal is a sentence under the
row by `code` (a reach refusal such as `MODERATION_OUT_OF_SCOPE` through `describeModerationRefusal`,
as the withdrawal and the cut do, then `LIVE_WITHDRAWAL_FORBIDDEN`, `LIVE_ACCOUNT_INVALID`, anything
else a retry); the button is taken before the confirmation opens, so a double tap asks once. The lift
control is ONE component, `LiftWithdrawalButton` (confirmation, call, typed refusal), drawn on the
report row AND on the list below. **A standing without a report (1.7.0, built):** the withdrawal is a
standing of the MEMBER, so it is read where it lives. The tab "Diffusion retirée" of `/admin/moderation`
(`ModerationWithdrawnList`) lists `GET /api/lives/broadcasters/withdrawn` (`fetchWithdrawnBroadcasters`:
name, date, reason, cuts on record, newest first, narrowed server-side to the people the caller may
act on), each row with the lift; it is read on every visit, and a lift re-reads it and the queue.
`GET /api/lives/broadcasters/:userId/standing` (one account, same door and scope as the withdrawal) has no
UI yet and no client function: add one with its first consumer. The page's success toasts (cut,
withdrawal, lift) are `'info'`: `showToast` defaults to `'error'`, and the three were drawn red until
1.7.0. The member is told of the lift by a `live_reinstated` notice
([lives](../../services/lives.md#the-three-pushes-a-broadcaster-gets-wp-l8b)). Tests: the standing,
withdrawal and lift blocks of
`ModerationLiveBlock.svelte.test.ts`, the route in `live/api.test.ts`.

**The viewer's report control (2026-10-19, built).** `LiveReportControl` sits in the viewer's TOP BAR
(the strip above the picture: it never covers the video, a double-tap region or the chat panel), a
`Flag` icon button named `live_report_button`, hidden on the broadcaster's own copy
(`getSavedUserId() === live.broadcasterId`). It opens the posts' `ReportReasonDialog` (one reason list)
with `createReport('live', live.id, reason)`; the dialog was raised on the `critical` layer through the (since retired: the overlay stack puts what opens later on top)
new `layer` prop of `Modal`/`ReportReasonDialog`, because `--z-viewer` sits ABOVE `--z-modal` and a plain
modal would open behind the live it is about. Outcomes by TYPE, never by message: `409 ALREADY_REPORTED`
("already reported", closes), `404 LIVE_NOT_FOUND` (`ModerationApiError.isLiveNotFound`: "the live is
over", closes), anything else (a retry, the dialog stays open). Only a report that was FILED offers
"block the person who is broadcasting" through `showConfirm` (danger) and `blockUser(broadcasterId)`;
a block leaves the live through the viewer's own dismissal. The offer says "the person", not the
name: on an association's live the displayed name is the association's, the block lands on the member
who broadcasts. **Reporting ONE chat line is built (WP-L8b client half, 2026-10-21):** a `Flag` button
(`data-live-chat-report`) on every numbered line that is not the reader's own in `LiveChatPanel`, wired
by `LiveViewer` (`report={(line) => (reportedLine = line)}`) to `LiveChatReportDialog`
([decisions of 2026-10-21](#decisions-of-2026-10-21-reactions-rules-and-the-chat-line-report-client-half),
[lives](../../services/lives.md#a-reported-chat-line-wp-l8b)). The viewer's TOP-BAR control still
reports the live or the person. Tests: `LiveReportControl.svelte.test.ts`, the flag in
`LiveViewer.svelte.test.ts`.

**Verified by tests** (fakes for the recorder, camera, uploader and server; no clock, no sleep):
`fmp4Segments.test.ts`, `liveSegmentPipeline.test.ts`, `liveBroadcast.svelte.test.ts`, `liveDevice.test.ts`,
`LiveBroadcaster.svelte.test.ts`, the composer chip in `PostComposerBar.svelte.test.ts`. **Owed on the
phones**: [LIVE-B1](../../device-verification.md#live-b1-the-broadcaster-on-both-bench-phones---owed-on-both) -
ten minutes on air watched, background and return, past the window, a network cut, the end, battery
unplugged, the screen kept on; and whether the iOS app's WKWebView honours
`videoKeyFrameIntervalDuration` (WP-L1 read Safari only).

## The chat and the floating reactions, client half (WP-L6, 2026-10-19, draft)

The server half and its sixteen decisions (C1-C16) are on
[lives](../../services/lives.md#live-chat-and-floating-reactions-wp-l6); this is what the client
does with them. Behind `LIVE_ENABLED` like the rest: the chat exists only inside the viewer.

| File | What it holds |
| --- | --- |
| `lib/live/liveChatCrypto.ts` | The chat seal (C12): `sealLiveChatMessage` / `openLiveChatMessage`, AES-256-GCM under the live key, AAD `canari-live-chat-v1` 0x00 + live id + clientId (16 raw bytes each) + author id; `LiveChatOpenError` (`malformed`, `unauthentic`, `not-text`). A label distinct from the segments', so a segment never opens as a message |
| `lib/live/liveChat.ts` | `LiveChatSession` (no timer of its own), `liveChatSendFailure` (the ONE classification of a failed send), `LiveBroadcasterChatPoller` (the broadcaster's one loop), the five kinds mapped onto the post reactions' emoji and names |
| `lib/live/livePlayer.ts` | The `chat` hook (`LivePlayerChatHook`): `onKey` at the open, `query()` before each manifest request, `receive(block)` after it |
| `components/live/LiveChatPanel.svelte` | The lines (a `log` live region) and the composer; a hide button per line for a moderator |
| `components/live/LiveReactionBar.svelte`, `LiveReactionsLayer.svelte` | The five buttons; the rising floats, at most 24 on screen |
| `components/live/LiveBroadcasterChat.svelte` | The broadcaster's view with hide buttons, mounted by `LiveBroadcaster.svelte` while on air with the live's id and `LiveBroadcast.chatKey` |

**One loop, not two (C3).** The viewer's chat rides the player's manifest poll: the player asks the
session for its cursors before each request (`?chat=1&messagesAfter=&reactionsAfter=`) and hands it
the answer's `chat` block. The session owns no timer, so a stopped player (closed, ended, removed,
full) stops the chat with it; the catch-up's second fetch of the newest window asks no chat, so one
tick never answers a cursor twice. A broadcaster plays nothing, so `LiveBroadcasterChatPoller` is ITS
one loop: the same request once a tick, stopped for good by the server's `410` (or the `404` of a
live deleted at its end), any other failure retried after the player's backoff. The broadcaster
screen mounts it while on air (live or away: the away layer paints over it, and its lines and cursors
survive the camera being taken away), between the top third and the End button.

**A chat refusal that ends the live goes to the screen's OWN decision, never a second rule.** A
write (a message, a hide, a burst) answered `410`, `404` or `403 LIVE_VIEWER_REMOVED`
(`isLiveOverRefusal`) is handed by the session to `onLiveOver`: the viewer passes it to
`LivePlayer.refusedElsewhere`, which runs `liveFailureOutcome` - the player's one decision - and
stops on the screen its own next poll would have shown; the broadcaster's loop and writes pass it to
`LiveBroadcast.chatHeardEnd`, which ends exactly as an uploader `410` does. So a chat `410` whose
`endReason` is `cut` (`isLiveCut`) shows the cut screens - `live_viewer_cut_title` for a viewer,
`live_broadcast_cut_title` for the broadcaster - and any other `410`
the ordinary end, through the same decision the player's poll and the uploader use. A refusal that
is only a retry (`429`, no answer) is the one write's, never the live's.

**Order and idempotence.** **The cursors move when a block ARRIVES** (`receive`, synchronously), not
when its asynchronous opening ends: the next tick's `query()` can run first, and asking from the old
cursors would bring the same rows back - the same reactions floating twice. The rows are then drawn
in arrival order (a promise chain), **each in its own try**: a malformed row (a `null` author, a
missing field) is dropped and logged, and the rest of the block and every later one are still
drawn - one bad row never freezes the chat. A block that arrives before the key is NOT applied and
its cursors do not move (logged at `error`: a wiring defect). A message that does not open is
dropped and logged, never drawn. **Rows are deduped on `author:clientId`**, the server's idempotence
key, not only on the server's id, so a replay under a new id is not drawn twice. My message is drawn
at once as `pending` and replaced by the server's copy matched on its `clientId`, whichever of the
answer and the poll comes first - never drawn twice. **My own echo from the poll is OPENED once**, as
every other viewer opens it; if it does not open, or the server's answer names another author than
the one the seal bound (the account id the client holds differs from the gateway's), the line says
`unreadable` ("Les autres ne peuvent pas lire ce message") and an `error` is logged - never "sent".
A failed send keeps its line with its reason; **a retry re-sends the SAME sealed string**, because
the server's repeat is idempotent for identical bytes only and a re-seal (a fresh IV) would be a
`409 LIVE_MESSAGE_CONFLICT`. Retry is offered for `too-fast` and `network` only; the other failures
offer discard. The list keeps the newest 200 lines. **The account is read at each use**, and the
composer's `canWrite` reactively, so an account that loads after the screen opened enables it then.

**Reactions.** A tap floats at once and is summed; the sums leave as ONE burst on the next `query()`
(one per tick at most, C7), fire and forget - a refused or lost burst is dropped and logged, never
retried (a moment). Past the server's `reactionTapsPerWindow` a tap still floats but is not sent,
since the server would refuse the whole burst. Everyone else's sums float with their counts as each
poll brings them; the server already left my own out (C10). **The layer draws at most 24 floats**
and drops the rest; **with reduced motion nothing moves** - one static counter per kind, the total
since the viewer opened.

**What a line is (C11, C15).** Text, through `EmojiText` (Noto SVG for each emoji): never markup,
never a link; a mention is the one exception ([below](#mentions-in-the-chat-owner-2026-11-09)); the name and the text are each a `<bdi>` (the text `dir="auto"`), so a U+202E in a message cannot reverse the line around it. The composer's `maxlength` is the server's `chatMessageMaxChars`
(read once from `GET /api/lives/limits`), and `send` refuses an empty or longer message before
sealing. Every string is Paraglide (`live_chat_*`, `live_reaction*`).

**Hiding (C14).** The broadcaster's view (`LiveBroadcasterChat`) has a hide button on every line;
the line goes at once on the server's answer, and every viewer's next poll carries the tombstone.
**Staff hide from the viewer** draws the button for the tier the moderation page opens to: a platform
admin, or a member whose BDE holds `MODERATE` (`ensureContentModerator`, probed once at the
viewer's open, cached for the session, read reactively) - the client mirror of the server's
`isContentModerator`, which the hide route checks. A failed probe draws no button and is logged.

**Logs** (`[LIVE_CHAT]`, `LiveChat`): entry and decisions at `debug`, a dropped message, a dropped
burst and a failed send at `warn`, a wiring defect at `error`; lengths and ids only, never the key,
a text or a ciphertext.

**Verified by tests only** (`liveChatCrypto.test.ts` against real WebCrypto, `liveChat.test.ts`,
`livePlayer.test.ts`'s chat block, `api.test.ts`'s chat routes, `LiveChatPanel.svelte.test.ts`,
`LiveViewer.svelte.test.ts`'s chat cases, `LiveBroadcaster.svelte.test.ts`'s on-air chat, `liveBroadcast.svelte.test.ts`'s `chatHeardEnd`). **Owed**: the crypto review of the chat seal, and a phone
reading of the panel, the bar and the floats on the Mi 9T and the iPhone 12 ([backlog](../../backlog.md)).

## The chat readable over the video, and the host mark (2026-11-07)

The owner's two axes of 2026-11-07: readable over the picture, and more alive.

- **Built, readable.** The bottom block of the viewer carries a taller dark gradient (`via-cn-scrim/30`, `pt-24`, tokens only); a line is medium weight with a double shadow (a tight edge and a soft halo); the oldest lines already fade out at the top of the list (mask). Each line already showed the author's avatar and name; a test now pins it.
- **Built, the host marked.** `LiveChatPanel` takes `hostId` (the viewer passes `live.broadcasterId`): that account's lines carry a "Host" pill (`live_chat_host`). Nothing new is disclosed: the broadcaster's id is already in the live's list item, and the chat shows authors to its whole audience.
- **Arrival lines: DECIDED 2026-11-07 (owner), built.** "X a rejoint" lines are visible to every viewer, rate-limited (option (c)); the owner answered knowing it shows everyone who joined. It deliberately reverses the standing rule of [lives](../../services/lives.md#arrival-lines-owner-2026-11-07) ("a count, never an identity"), recorded as decision 12 of the owner's 2026-11-07 list (`docs/wiki/decisions/owner-decisions-of-2026-11-07.md`); the server half, the filters and the rate rule are there. **Client:** `LiveChatSession` sends `arrivalsAfter`, and draws each `arrivals` row as a line of `kind: 'arrival'` (the joiner's avatar, the name resolved like an author's, "a rejoint") and the fold as `kind: 'arrivals-more'` ("et N autres ont rejoint", singular for 1). They carry no id, so the panel offers no report and no hide on them; they sort a half step after the poll's message cursor, so a later message lands under them; they never raise the "new messages" chip; only the newest 20 stay (`LIVE_ARRIVAL_LINES_KEPT`). A withheld block carries no arrival fields and resets the cursor, so the next served poll is a joiner's. The privacy policy and the terms were updated with the register (C19).

## The first rig readings, and what they hold against the `lives_mode` flip (LIVE-WEB, 2026-10-27)

Production serves `lives.mode = off`, dev `on`. A finding here **blocks the FLIP of `lives_mode` on
production, not a stable**. Readings on dev `1.4.1-alpha.6`: the Mi 9T (build `349f092c9`) broadcast
as a member, two browsers watched ([board](../../cross-client-testing.md)).

**What held** (LIVE-WEB-2 and -3, both `PASS-DIRTY` on undeclared `[LIVE]` narration):

- Rules accepted, then on air within one second.
- Both viewers saw the feed card on their first refresh, joined, and played 720x1280.
- The broadcaster's count showed 2.
- After End, both viewers showed "Le live est terminé" within 1.5 s.
- Seven segments were sent, none dropped, none off a keyframe.
- The announcement was computed once per live: `[LIVE_ANNOUNCE] ... followers=1` with one follower.
- Chat-delivery answered `No token` for a browser account: a web seat registers no push token, so
  delivery to a follower's DEVICE is owed on a phone signed in as a follower.

| # | Finding | Severity | Owed |
| --- | --- | --- | --- |
| L-F1 | **The viewer freezes about every 4 s.** The Android recorder hands over TWO 2 s fragments at once every ~4 s (paired seals 40 ms apart, on every chunk of the reading, against 14 % of chunks in WP-L1). The viewer plays at `end - LIVE_PLAYER_TARGET_BUFFER_MS`, so it runs dry before the next pair: `[LIVE] viewer ... stalled at N` then `seek to the live edge (stall)`, 4 seeks in 14 s on one viewer, 7 to 11 stall or seek lines per viewer in the next run | **P2, blocks the flip** (a visible freeze); **CAUSE PROVEN AND FIXED 2026-10-27** - the 2 s target against the 4 s pair cadence, AND the player reading its own seek's `waiting` as a stall, which re-seeked at every delivery ([the buffer policy](#the-buffer-policy-l-f1-2026-10-27)) | The same reading on the pre-release that carries the fix, with a PHONE and a browser as viewers |
| L-F2 | Segments of ~45 kB per 2 s (~180 kb/s) against WP-L1's 600-800 kB at 2 Mb/s | observation | A reading with a lit, moving scene before it is called anything: the bench phone's front lens saw a dark, static scene |
| L-F3 | The viewer's manifest poll after the End meets `404` (the row is deleted at the end, [above](#the-viewer-as-built-2026-10-19)), and the BROWSER logs `Failed to load resource ... 404` at error level | designed | The browser's own line cannot be demoted by the app. The rig's LIVE-WEB narration must match it EXACTLY (that live's manifest, after End only, on a viewer) |
| L-F4 | On a phone's first live, the OS camera and microphone prompts send the app to the background in preview (`[LIVE-BROADCAST] app hidden in preview`); the preview recovers once granted | observation | Nothing |
| L-F5 | A desktop browser cannot broadcast: `facingMode: { exact }` in `liveDevice.ts` meets a camera that reports no facing (`OverconstrainedError`, "Canari ne trouve aucune caméra utilisable"). LIVE-WEB-1 `ERROR`. The same request is in `reels/cameraAccess.ts` | **P2**, fix in flight (one shared constraint builder: ideal facing first, exact only on a switch) | LIVE-WEB-1 and a desktop reel-camera row on the pre-release that carries the fix |

## Open questions for the user, each with a recommendation

Answered on 2026-10-15 and moved to the decisions table: viewer cap (L8), simultaneous lives (L9),
followers (L10), safety and age (L11).

| # | Question | Recommendation |
| --- | --- | --- |
| Q1 | **Which architecture** (above)? | **C**, with A as an optional small-audience mode later. |
| Q2 | **Apple / Google policy for live UGC.** | Apple's guideline 1.2 asks UGC apps for a way to filter, report and block, and published contact info; Google Play has a UGC policy of the same kind _(both unverified against today's text - read them during WP-L0)_. L6 and L11 cover report, block and cut-off; say so in the review notes, with the video Apple asks for. |
| Q3 | **The bench, and the uplink figure.** | For C: a phone publishing segments to the LOCAL estate, read by 1 then 30 headless viewers, measuring latency, nginx CPU, the phone's uplink, battery and heat over 30-60 min. **The host's usable uplink is a separate reading, and asking the DSI for the link speed and what share Canari may use comes first** (a load test on a shared host is not ours to run unasked). Dev is no stand-in for it: `dev.canari-emse.fr` still goes through the old VM's relay and a Cloudflare tunnel. For A (if kept): the SFU with 1 then 30 subscribers, CPU/RSS and TURN bytes. |
| Q4 | **The key design** (key in the row, rotation when a viewer is removed). | A random 32-byte **live key** in the live row, served like a post CEK to any member who may watch (L2; spaces respected since 2026-10-19). It protects against the storage, a cache and the SFU, **not against a removed viewer**, who already holds it and could re-read the row. So removal is enforced **by the server** (the manifest and the key refused to that account), and rotation is NOT the mechanism: state that limit rather than rotating a key every member can fetch. |
| Q5 | **The broadcaster's network drops.** | With C, the upload is resumable: a **60 s window** in which viewers see "reconnecting"; after it the live ends. **Measured on dev (WP-L1)**: a live whose broadcaster stopped sending ended 77 s after its last stored segment (the window plus the 30 s sweep) and viewers read `410` on their next poll; a 22 s gap was survived and caught up by a seek to the edge. The end is a DURABLE state on the row (`ended_at`), not a timer on the clients. |
| Q6 | **Background and screen lock on phones.** | The broadcaster's camera stops when the app leaves the foreground. **Measured (WP-L1)**: in the Android app's WebView the track ENDS ~6 s after `hidden` and stays ended (a new `getUserMedia` is needed) while the app's `fetch` fails; in iOS Safari it MUTES and resumes on return; the iOS app's WKWebView is not measured. Treat it as a drop (Q5) and say so on screen. No background modes are added for live - they are what App Review refused once. |
| Q7 | **TURN usage.** | Only path A uses TURN (Cloudflare's TURN product; nothing on the host). If A is kept, first check that the host may reach it over UDP at all (outbound is filtered upstream), then ask the DSI for an inbound UDP range in the same request as the calls revival, so viewers reach the SFU directly and TURN relays only those who need it. |
| Q8 | **What does the broadcaster's local save record?** | Its own segments, kept on the phone and offered to the gallery at the end (the C6 save path), never the chat. Confirm. |
| Q9 | **Can a live be scheduled / shown as "upcoming"?** | Not in v1. |
| Q10 | **Live segments' retention.** | Deleted when the live ends (L3), by the same durable state, plus a sweep for any live whose `ended_at` was never written. |

## The work packages, in order

Each starts from a named point and ends on a test that would fail without it. The order assumes
Q1 = C; since 2026-10-19 WP-L0 no longer precedes the lives ([D1](#decisions-of-2026-10-19)).

| WP | What | Starting point | Done when |
| --- | --- | --- | --- |
| **WP-L0** | **Calls revival**: `CALLS_COMPILED`'s switches in one commit (the native ring's `CALLS_NATIVE_RING_COMPILED` later, on its own readings), the SIXTH (no names in a silent invite) and the SEVENTH (`none` level vs. a ring) decided, rung 15 CALL + CALL-13 on real hardware, the by-hand relay-path call, then **the screen recording App Review asks for**. | `frontend/src/lib/features.ts` `CALLS_ENABLED` and the switch table in [calls](calls.md) | the board rows `PASS`; the video recorded; a build accepted with calls on |
| **WP-L1** (**the phone half measured 2026-10-19, [above](#wp-l1---measured-2026-10-19); the host's uplink and the unplugged battery are owed**) | **The C feasibility bench, before any product code**: on both phones, record 720p into short fMP4 segments for 30-60 min, seal and upload them, and play a growing source through MSE in the WebView. **And the host's usable uplink**, from the DSI's answer first (Q3), which sets the viewer cap L8 turns into. | `frontend/src/lib/mediaSegmented.ts`, the camera of [reels](reels.md), the segmented reader | latency, phone uplink, battery and heat measured on Mi 9T and iPhone 12, and the host's usable uplink, written here; or a refutation of C |
| **WP-L2** (**built 2026-10-18, server only, [lives](../../services/lives.md)**) | **The live row and its key**: a `lives` record (broadcaster, as-association, key, `started_at`, `ended_at`), removed-viewer list, the end as durable state. | social-service posts / reels server ([reels (server)](../../services/reels.md)) | API tests: key served as a post CEK to members; refused to a removed viewer; nothing after `ended_at` |
| **WP-L3** (**built 2026-10-18, server only, [lives](../../services/lives.md)**) | **Segment ingest and the manifest**: a growing sealed object or one object per segment, a manifest viewers poll, deletion at `ended_at` plus a sweep (Q10). | the upload session ([media-streaming-upload](../../services/media-streaming-upload.md)) | specs: a segment out of order is refused; the manifest stops at `ended_at`; everything is gone after the sweep |
| **WP-L4** (**built 2026-10-19, server and nginx, [lives](../../services/lives.md#serving-a-segment-from-the-nginx-cache-wp-l4); cap 24 viewers from the measured ~90 Mb/s, [viewer cap](../../services/lives.md#the-viewer-cap-wp-l4)**) | **Segments served by nginx**: an unauthenticated route for sealed live segments answered by Canari's own nginx (cache or static files), never reaching media-service or the database; the per-host viewer cap from WP-L1's uplink figure, refused with a clear "live full" screen. | `infrastructure/local/Dockerfile.frontend` (Canari's nginx), `GET /api/media/public/:id` as the model | a second viewer's fetch is served without a media-service log line; viewer N+1 past the cap is refused |
| **WP-L5** (**viewer and broadcaster built 2026-10-19 behind `LIVE_ENABLED` (dev builds only until the production flip of 2026-10-30), [viewer](#the-viewer-as-built-2026-10-19), [broadcaster](#the-broadcaster-as-built); the phone readings are owed**) | **Broadcaster and viewer UI**: composer "Live" entry, broadcast screen, viewer screen, reconnect state (Q5), first-live rules (L11). | the composer ([posts](posts.md)) and camera ([reels](reels.md)) | e2e on two browser contexts; phone readings on Mi 9T and iPhone 12 |
| **WP-L6** (**server half MERGED (#2131), client half in review (#2136), 2026-10-19 - the client is [here](#the-chat-and-the-floating-reactions-client-half-wp-l6-2026-10-19-draft); the 16 decisions C1-C16 are on [lives](../../services/lives.md#live-chat-and-floating-reactions-wp-l6): PostgreSQL rows erased with the live, carried by the manifest poll, NOT the WS gateway**) | **Live comments and floating reactions ARE wanted (user, 2026-10-19, D5)**, encrypted with the live key, ephemeral. | the manifest poll (`lives.controller.ts`), the segment seal (`liveCrypto.ts`) | tests: messages unreadable without the key; nothing persisted after `ended_at` |
| **WP-L7** (**server half built 2026-10-19, [lives](../../services/lives.md#the-push-to-the-followers-wp-l7-server-half); a tap lands on the feed (`appRouteForDeepLink` owns the `live` host), where the LIVE card is (dev builds only, [viewer](#the-viewer-as-built-2026-10-19)); the live's own viewer route is still owed**) | **Announcement**: LIVE card at the top of the feed; push to followers (L10), sent at the first stored segment. | the feed, `PostNotificationsService` | tests on the follower set incl. mutes; one push per live, never on reconnect |
| **WP-L8** (**RELEASE BLOCKER before any stable, D3; moderation works like posts, D6: reuse the posts code path, no parallel mechanism. SERVER HALF BUILT 2026-10-19** ([lives](../../services/lives.md#moderation-wp-l8-server-half)): a live reported through `content_reports`, the staff cut `POST /api/lives/:id/cut` (410 `endReason: 'cut'`), the first-live rules acceptance recorded (L11), remove-viewer and blocks as built in WP-L2; **client half built 2026-10-19, the viewer's report control included** (cut screens, bell row, admin cut button: [the moderation client](#the-moderation-client-wp-l8s-client-half-2026-10-19); the broadcaster's rules sheet is built), chat hiding inside WP-L6 by the contract written there, and the strike policy and cut retention, the user's) | **Moderation**: hide message, remove viewer, block, report a live through `content_reports` like a post, staff remote cut (the live equivalent of "delete the post"). | `content_reports`, [moderation-and-blocking](../../moderation-and-blocking.md) | tests: a cut ends the live and the row; a report reaches staff while live |
| **WP-L9** (Q2 answers precede any store submission, D3; **the answers and what is missing: [store-ugc-answers](../../store-ugc-answers.md)**) | **Store review**: UGC answers (Q2), the review video for live, then a pre-release to testers. | [mobile](../mobile.md) submission notes | accepted builds on both stores |
| **WP-L10** (only if A is kept) | **Low-latency small-audience mode on the SFU**: a `broadcast` room kind (broadcaster-only publish, receive-only viewers, a cap, a server-side kick), frame E2E keyed by the live key with **no cleartext path**, the SFU bench with 1 then 30 subscribers. | `apps/call-service/src/main.rs` `on_track`, `tests/relay_path.rs`, `CallService.ts` `setupEncryption` | Rust tests: a viewer's track is refused, a kicked peer cannot rejoin; a missing transform refuses to broadcast; TURN GB per live-hour measured |

## See also

- [lives](../../services/lives.md) - the server half as built (WP-L2, WP-L3, WP-L7's push), and its switch

- [calls](calls.md) - the switches and why calls are held off
- [call-service](../../services/call-service.md) - the SFU
- [reels](reels.md) - the chantier this is stage R4 of
- [backlog](../../backlog.md) - the calls-held-off items

## Decisions of 2026-10-21: reactions, rules and the chat-line report (client half)

Built for the owner decisions of 2026-10-20 ([lives](../../services/lives.md#decisions-of-2026-10-20-moderation-reactions-the-audience)); behind `LIVE_ENABLED` (every build since 2026-10-30).

- **Reactions.** `LIVE_REACTION_KINDS` (`lib/live/liveChat.ts`) is `like` (heart), `laugh`, `clap` (bravo), `fire`, `canari`; `love` and `happy` are gone from the type, the bar, the layer and the tests. The emoji and names sit in one table there (`LIVE_REACTION_ART`): the three shared kinds reuse the posts' `post_reaction_name_*` labels, `clap` and `fire` have `live_reaction_name_clap` / `_fire`. Pictures are the Noto SVGs already in the set ([emoji](../emoji.md)); nothing was added. **The server's `LIVE_REACTION_KINDS` must become the same five, or a burst of `clap`/`fire` is refused `400 LIVE_REACTION_INVALID`.**
- **First-live rules.** The sheet shows the posts' rules, i.e. section 5 of the terms of use (`/legal/cgu#regles`): illegal/hateful/privacy, sexual content, harassment, malware and fraud, the sanction line, and a link to the terms. The four live-specific clauses (`live_rules_cut`, `live_rules_responsible`, the old wording) are deleted. **`LIVE_RULES_VERSION` lives on the server only** (the client reads `rulesVersion` from `/api/lives/limits` and `/rules`), so it must be raised there for everyone to re-accept.
- **Report a chat line.** `LiveChatPanel` takes an optional `report(line)` and draws a `Flag` on every numbered line that is not the reader's own; `LiveChatReportDialog` opens the posts' `ReportReasonDialog` on the `critical` layer and calls `createLiveChatReport` (`lib/moderation/api.ts`): `POST /api/moderation/reports { contentType: 'live_chat', contentId: <messageId>, liveId, reason, message: <plaintext> }`. Outcomes by type: `409 ALREADY_REPORTED`, `404 LIVE_NOT_FOUND`, anything else keeps the dialog open. The body shape is the contract agreed with the server half (#2172, below). Tests: `LiveChatReportDialog.svelte.test.ts`, the flag in `LiveChatPanel.svelte.test.ts`.

**Contract with server PR #2172 (2026-10-21).** The reported line has NO client-side length check (the server takes up to 900 UTF-8 bytes; the composer's 300 characters bind only what one writes). Typed outcomes: `409 ALREADY_REPORTED` and `404 LIVE_NOT_FOUND` close the dialog; `400 LIVE_CHAT_REPORT_MISMATCH`, `400 LIVE_CHAT_REPORT_MESSAGE_INVALID` (over 900 bytes) and `503 LIVE_REPORT_SIGNING_UNAVAILABLE` keep it open with their own sentence. The strike ladder's refusals of a start, `LIVE_BROADCAST_SUSPENDED` (with `suspendedUntil`) and `LIVE_BROADCAST_WITHDRAWN`, are LiveRefusalKinds `suspended` / `withdrawn` with a sentence on the pre-live screen, and the notice types `live_suspended` / `live_withdrawn` are known, inert rows like `live_cut`. The standing screen and its buttons are a later PR.

## The viewer count (2026-10-21)

**The owner decided (2026-10-21): viewers see HOW MANY watch a live, like Instagram, and so does the
broadcaster - a count, never a name or a list, to anybody.** The number is **EXACT, not rounded -
confirmed by the owner 2026-10-21**. The server side (what a viewer is, blocked accounts counted, the reasoning on
exactness, what happens when Redis does not answer) is
[lives](../../services/lives.md#the-viewer-count-2026-10-21), the only copy. Behind
`LIVE_ENABLED` (every build since 2026-10-30), like the rest of the live.

- **No new request.** The manifest carries `viewers` (`number | null`). The viewer's `LivePlayer`
  hands it to `onViewers` at the same two places it reads the clock (the join and each poll); the
  broadcaster's `LiveBroadcasterChatPoller` (its one loop, `chat=1`) hands it to its `onViewers`
  argument. `liveViewerCount` (`lib/live/liveViewerCount.ts`) is the one reader: a non-negative
  integer, or `null` - absent (a server older than the field) silently, anything else malformed with
  a `warn`.
- **No stale number.** A failed poll hands `null` too - the viewer's player on every failed poll
  (the reconnecting state), the broadcaster's loop on every failed tick - so a number on screen is
  always the last poll's. The broadcaster's screen also drops it when it goes off air and when a
  NEW live starts, so a second live never opens on the first one's audience.
- **`LiveViewerCount.svelte`**: an `Eye` and the number in a `cn-scrim` pill, in the viewer's top bar
  after the time on air (not on a final screen) and under the broadcaster's ON AIR badge. `null`
  draws nothing, never a placeholder. The number is `aria-hidden`; a screen reader reads
  `live_viewer_count` (`"{count} spectateur(s)"` / `"{count} viewer(s)"`, Paraglide plural forms:
  French singular for 0 and 1, English for 1 only) and is not told every change (`aria-live="off"`,
  which also mutes it inside the broadcaster's `role="status"` row).
- **Tests**: `liveViewerCount.test.ts` (the reader, both languages' plurals), `livePlayer.test.ts`
  and `liveChat.test.ts` (the count from each manifest, no extra fetch), `LiveViewer.svelte.test.ts`
  and `LiveBroadcaster.svelte.test.ts` (drawn, updated, hidden on `null`, on a failed poll, on the
  end screen, and reset for a new live).
- **Owed on hardware**: one look on both phones at the pill next to the badge (check Y's run).

## The viewer header and the rules sheet (2026-10-30, `1.5.2-alpha.1` readings)

- The LIVE pill and the elapsed time sit on a second line under the broadcaster's name, so the name
  takes the header's width and truncates only against the action buttons (`LiveViewer.svelte`).
- The pill is not drawn once the viewer state is `ended`: the ended screen already says so.
- The broadcaster's pre-live rules sheet is capped below the top safe-area inset and scrolls, so it
  never draws under the iOS status bar (`LiveBroadcaster.svelte`).

## Broadcasting the screen on a desktop browser (2026-10-31, owner)

Built 2026-10-31 as a choice made in the preview (camera OR screen, fixed once on air); **replaced on
2026-11-14 by the scenes below**, which keep its decisions and change three of them. What stands:

- **Where**: desktop only - `liveScenesAvailable()` (`liveDevice.ts`): `getDisplayMedia` and an
  `AudioContext` present, a mouse as the primary pointer (`isCoarsePointerDevice`), and **never in the
  Tauri shell** (`isTauriRuntime()`: its webviews have no reliable picker, and a desktop window has a
  mouse, so the pointer test alone would offer it).
- **The click is the gesture**: a browser runs `getDisplayMedia` only from one, so the picker is opened
  from the scene button's handler (`LiveStudio.selectScene`), never from an effect or a timer.
- **Audio, settled**: the microphone is kept (a live has a voice); `getDisplayMedia({ audio: true })`
  only ASKS, the picker offers tab or system sound where the browser has it (Chrome and Edge; not
  Firefox or Safari for the screen) and the member decides.
- **Size and rate**: ideal 1280x720 at 30 fps is asked of the share; since 2026-11-14 what the share
  answers no longer reaches the recorder (below).
- **Privacy sentence** under the scenes: viewers see everything shared, notifications and other
  windows included.
- **Testing lives locally**: the server refuses a lives request whose `X-Canari-Client-Version` is
  below `1.5.4` (404, as `lives_mode` off). A local `bun run dev` sends the package version
  (`frontend/package.json`, read by `vite.config.js` into `VITE_APP_VERSION`). There is no override
  and none is to be added: set `version` locally (never committed), or use a build cut after the bump.

**What the scenes changed**, each for a reason the owner gave: the source can change ON AIR (the
2026-10-31 rule fixed it at Start); the share stopped from the browser's bar no longer ENDS the live
but turns to "Je reviens" (the reason it ended - never put the member's face where they chose to show
something else - is kept: it does not fall back to the camera either); and the recorder records a
composed canvas instead of the share's own track.

## Scenes on a desktop live (owner, 2026-11-14)

The owner: *"j'aimerais bien pouvoir changer mes parametres de live en cours de live (passer de face
cam a partage d'ecran, mettre ma camera sur le live en meme temps que le partage d'ecran, pouvoir la
deplacer etc). Inspire toi de ce que permet de faire OBS (en beaucoup plus simple)"*. His answers:
ready-made SCENES switched in one click on air, not free layers; the camera overlay DRAGGED and
SNAPPED to a corner, three sizes, round or rectangle; desktop first (a phone's screen is
[an open question](../../open-questions.md#broadcasting-a-phones-screen-in-a-live-owner-2026-11-14-no-entry)); the microphone and the camera
switched off without ending; a "Je reviens" scene showing nothing by mistake. And from his reading of
`1.6.12-alpha.2` the same day: a window RESIZED while shared turned the viewer's picture into smeared
streaks for the rest of the live, and the preview, cropped, hid what was cut (*"pour éviter les angles
morts"*).

| File | What it holds |
| --- | --- |
| `lib/live/liveScenes.ts` | PURE: the four scenes, the fixed frame, each scene's layout, `containRect` / `coverCrop`, the overlay's box, `snapCorner`, the arrow keys, the preview mapping, and the scene state machine (`planSceneChange`, `sceneAfterScreenEnded`). |
| `lib/live/liveCompositor.ts` | The canvas: draws the scene on every clock tick and pushes one frame (`captureStream(0)` + `requestFrame`). |
| `lib/live/liveFrameClock.ts`, `workers/liveFrameClock.worker.ts` | The clock: a dedicated worker's `setInterval`, posting `tick` 30 times a second. |
| `lib/live/liveAudioMixer.svelte.ts` | The sound: microphone and share mixed in one `AudioContext` into ONE track, a gain per input. |
| `lib/live/liveStudio.svelte.ts` | The state: sources, scene, overlay, mutes, and the ONE stream recorded. |
| `components/live/LiveSceneBar.svelte`, `LiveOverlayHandle.svelte` | The scene bar (sheet and on air) and the overlay's drag handle. |

**One stream for the whole live.** `LiveStudio.stream` is the compositor's canvas track and the mixer's
track, made when the screen opens and never replaced; the recorder records it from Start to End.
Switching a scene, moving the overlay, muting the microphone, switching the camera off, granting the
screen, re-opening a lost microphone or a camera: each changes what is DRAWN or HEARD on those two
tracks, never the tracks, so the recorder never restarts and the viewer path is untouched -
`LIVE_RECORDER_MIME`, the seal, the segments are as before, and an old viewer plays it. What the
viewers see, what a replay keeps and what the member's preview shows are the same frames.

**The frame never changes size - the invariant the owner's reading asked for.** The canvas is sized
ONCE, at `STUDIO_FRAME` (1280x720), in the compositor's constructor and never written again. Every
source is fitted INTO its box: the screen always `contain` (the whole of it, black bars around), the
camera `contain` alone and `cover` (cropped) in a box of another shape (the overlay, the side column).
A window resized mid-share re-fits inside the same box; the recorder - and every viewer's decoder -
sees 1280x720 from the first frame to the last. Tested (`liveCompositor.test.ts`: a share resized
three times, canvas written twice in its life) and read in Chrome (below). The streaks were the
share's own track recorded directly: its size changed mid-recording. No keyframe change was added -
with the size fixed there is nothing for one to repair, and every segment already starts on its own
keyframe ([every segment is self-contained](#every-segment-is-self-contained)).

**The preview is the composed picture**, drawn `object-fit: contain` and never mirrored: the member
sees the black bars, the overlay where the viewers see it, and the camera as the viewers see it
(unmirrored, as OBS shows it). A phone keeps its mirrored, cropped camera preview.

**The scenes** (`LiveScene`): `camera`, `screen`, `screen-camera` (the screen whole, the camera as an
overlay), `pause`
("Je reviens tout de suite" on a dark card, nothing of either source). A camera switched off or not
open draws its "Caméra coupée" card in its box - a scene never shows a source the member did not put
in it. A fifth scene, `side-by-side` (the screen in the left 70 %, the camera in the right 30 %), was
REMOVED on 2026-11-16 (owner: "Cet agencement est un peu bizarre", [decision 23](../../decisions/owner-decisions-of-2026-11-16.md)).
The scene lives only in the broadcaster's own client: the viewer receives ONE composed stream and the
server stores and names no scene, so nothing on the wire or in the database carries the id and a live
already on air in it simply keeps its recorded picture; the next build offers four scenes.

**The control that draws them (owner, 2026-11-16, after a reading of the on-air bar: labelled pills
wrapped onto a second line and rode over the comment field).** ONE icon-only row, a rounded-full
track over the picture: camera, screen, screen + camera, then a rule and "Je reviens"
as the last icon. No label is visible - the name is each button's \`aria-label\` and \`title\` (the same
Paraglide keys as before) - and the chosen scene wears the bar's fill (\`aria-checked\`). It is one
\`radiogroup\`, one tab stop, arrows move focus and Enter or Space chooses (a screen scene opens the
picker, so passing over one never chooses it). The overlay's size (three squares of growing size) and
shape (circle, rectangle) are the same kind of icon-only row under it, shown only in screen + camera;
neither row wraps. On air the column sits at the bottom right, and the chat box and the
column share ONE flex row (the chat \`flex-1 min-w-0\`, the column \`shrink-0\`), so the chat takes
whatever the bar leaves and the two cannot meet at any window width - no width is written down; the camera-off and sound notices stay in the same column. Charter: principle
7 (simplicity). Tested in \`LiveBroadcaster.svelte.test.ts\` (aria-labels and tooltips, no text, one
row); read at 1280 and ~640 px on a desktop live on `1.7.0-alpha.11` and `alpha.12`
([readings](../../device-verification.md#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)).

**The control that draws them (owner, 2026-11-16, after a reading of the on-air bar: labelled pills
wrapped onto a second line and rode over the comment field).** ONE icon-only row, a rounded-full
track over the picture: camera, screen, screen + camera, then a rule and "Je reviens"
as the last icon. No label is visible - the name is each button's \`aria-label\` and \`title\` (the same
Paraglide keys as before) - and the chosen scene wears the bar's fill (\`aria-checked\`). It is one
\`radiogroup\`, one tab stop, arrows move focus and Enter or Space chooses (a screen scene opens the
picker, so passing over one never chooses it). The overlay's size (three squares of growing size) and
shape (circle, rectangle) are the same kind of icon-only row under it, shown only in screen + camera;
neither row wraps. On air the column sits at the bottom right, and the chat box and the
column share ONE flex row (the chat \`flex-1 min-w-0\`, the column \`shrink-0\`), so the chat takes
whatever the bar leaves and the two cannot meet at any window width - no width is written down; the camera-off and sound notices stay in the same column. Charter: principle
7 (simplicity). Tested in \`LiveBroadcaster.svelte.test.ts\` (aria-labels and tooltips, no text, one
row); read at 1280 and ~640 px on a desktop live on `1.7.0-alpha.11` and `alpha.12`
([readings](../../device-verification.md#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)).

**The scene state machine** (`planSceneChange`): the scene shown -> nothing; a scene showing the
screen while none is held -> ASK for one (the picker, from that click), switch only once granted, a
dismissed picker changes nothing; anything else -> switch at once. **The screen, once granted, is kept
for the live** and every later scene reuses it - switching never re-opens the picker. The share's own
sound is heard only in a scene showing the screen.

**The share stopped from the browser's bar (or the shared window closed) - DECIDED 2026-11-14: the
live goes on, in `pause`.** A scene showing the screen becomes "Je reviens" and the bar says so; any
other scene stays; the screen is let go, and the next screen scene asks again (a click). Not the end
(2026-10-31's rule): the owner now wants to switch freely, and an end throws away the live for a
click on the browser's bar. Not the camera: the 2026-10-31 reason stands - the member's face where
they had chosen to show something else is a surprise nobody agreed to.

**The overlay** (`OverlaySettings`): a corner, a size (22 %, 30 %, 40 % of the frame's height),
round (a square clipped to its circle) or a 16:9 rectangle. The handle over the preview is DRAGGED;
only its release reaches the picture, snapped to the corner of the dropped box's centre
(`snapCorner`), so viewers see a jump, never a drag. The arrow keys move it corner to corner, and
Enter or Space - the handle being a button - to the next corner clockwise (`cornerAfterKey`, named in
its `aria-keyshortcuts`). The five scene radios are ONE tab stop (the chosen scene) the arrows, Home
and End walk (`rovingTarget`, `ui/rovingFocus.ts`, the keys `SegmentedControl` answers); the arrows
move focus only and Enter or Space chooses, since passing over a screen scene must not open the
picker or change what viewers see.

**The two switches**: the microphone muted is its gain at 0 in the mixer, the camera off is its card
- neither stops a recorded track. The camera's lens stays open while off (the light may stay on in
Chrome; read in the owed reading); the microphone is a capture of its own (`openLiveMicrophone`), the
camera opens its lens alone (`openLiveCamera(..., false)`), so a desktop with no webcam goes live on
its screen: Start waits for the microphone, not the camera.

**The sound must run, or nothing is recorded - MEASURED.** Chrome 157 on Windows (2026-11-14): a
`MediaRecorder` on the live's MP4 with the audio of a SUSPENDED context wrote NO chunk at all - not a
silent live, no live. A context starts only inside a click (Safari) or after one (Chrome's autoplay
rule), so every click of the live screen calls `wakeAudio()` (a `resume()` read, never awaited: one
outside a gesture can stay pending for ever), Start first of all, synchronously. A live whose sound is
still not running when it goes on air is `away` with its own sentence (`awayProblem = 'audio'`) and the
Retry - a click - wakes it and starts the recorder on the same live. **A sound that STOPS on air is the
same `away`** (review of #3508): the context's `statechange` reaches the broadcast
(`LiveStudio.onAudioChange`), which pauses the recorder at once rather than staying "on air" with
nothing written until the server ends the live by absence; the red "Le son du live n'a pas démarré"
button and the Retry both wake it, and the state coming back to `running` - whoever caused it - starts
a new recorder on the same live through `reacquire`. The STATE is the trigger, so the return never
depends on whether the click's `resume()` settled before or after the check.

**A hidden tab keeps drawing - MEASURED, the risk this page named.** A member sharing their screen
spends the live in another tab or window, and the page's own timers die there. Chrome 157, Windows
workstation, a real tab hidden through the DevTools protocol (`Target.activateTarget` on another tab),
2026-11-14:

| Hidden | Page `setInterval` (asked 30/s) | `requestAnimationFrame` | Worker `setInterval` (30/s) | Detached `<video>` fresh frames | Recorder output |
| --- | --- | --- | --- | --- | --- |
| 90 s | 1 per second | 0 | 30 per second | ~30 per second | steady, ~1.6 Mb/s |
| 7 min (past Chrome's 5-minute intensive throttling) | ~1 per second | 0 | 28-33 per second, every minute | ~30 per second | steady, ~1.5 Mb/s |

So the clock is a DEDICATED WORKER's timer (`liveFrameClock.worker.ts`, imported `?worker`, checked
by `workerScope.test.ts` like the others), each tick a message to the page (a message is not a timer
and is not throttled), each tick one draw and one pushed frame. The source `<video>` elements are
DETACHED (never in the document) and keep delivering fresh frames hidden. `MediaStreamTrackProcessor`
was not needed, and would have been a Chromium-only path beside Safari's. Then the REAL compositor
(`liveCompositor.ts`, bundled as is) ran in Chrome 157 with a fake camera and a canvas standing in for
the share, RESIZED every 5 s through 1920x1080, 801x977, 3440x1440, 1280x720 and 640x1136, hidden
60 s: 30 ticks a second throughout, the track at 1280x720 at every chunk, and the 76.6 s recording
played back as ONE 1280x720 video. Screenshots of `screen-camera`, `side-by-side` (since removed) and `pause` matched
the layouts. Not measured: Edge, Safari, a real `getDisplayMedia` share hidden (only the owner's
reading can drive the picker).

**The drawing cost**: one tick measured 2.5-8 ms on this workstation (a desktop, the higher figure
including a pixel read-back the compositor does not do) - NOT a modest laptop, which the bench does
not have. The compositor logs its own average every 900 frames (`[LIVE-STUDIO] drew N frames, X ms each
on average`), the line the owed reading reads on the member's machine.

**A phone (no studio)** records its camera directly, as before, and gained three things the same
day: the microphone and the camera switched off by DISABLING their tracks (`track.enabled = false`: the
recorder writes silence and black frames, nothing stops; the broadcaster sees "Caméra coupée" over the
preview), and the lens flipped ON AIR - the recorder is paused, the lens flipped, a NEW recorder starts
on the SAME live, the path a return from the background takes ([background](#background-a-lens-taken-and-the-same-live)),
so the viewers see a short gap; a lens that does not open brings back the one that was on air (nothing
new shown), and failing that the screen is `away` with the camera's fault. The preview's double tap
flips only before the live: on air a stray tap would cut a gap. Whether a disabled track gives black
frames and silence in the Android WebView's and WKWebView's recorders is a phone reading, owed with
the others.

**Owed - the owner's real-browser reading**, one entry, re-filed 2026-11-16 on the `1.7.0`
pre-releases that carry the scenes:
the scenes read by the owner (entry deleted 2026-11-17).

### Screen share in a desktop live: what `1.7.0` carries (2026-11-16)

The roadmap's `1.7.0` line "screen share in lives on a desktop (the owner's reading)" (owner,
2026-11-13) IS the scenes above, built in #3508 and in every `1.7.0` pre-release; what the stable
waits for is the reading, not more code. Re-read against the brief of 2026-11-16, point by point:

- **The capture**: `getDisplayMedia` from the scene button's click, in a desktop browser
  (`liveScenesAvailable()`); ideal 1280x720 at 30 fps asked; the microphone kept, the share's sound
  only asked (the picker decides).
- **Camera <-> screen without ending the live**: not a track swap on the recorder (`replaceTrack`
  has no `MediaRecorder` equivalent, and a recorder restart is a gap on every viewer) but ONE
  composed stream - the canvas track and the mixed audio track made once and recorded from Start to
  End; a scene changes what is DRAWN, never the tracks ([one stream](#scenes-on-a-desktop-live-owner-2026-11-14)).
- **What the viewer sees**: the composed 1280x720 frames, the same `LIVE_RECORDER_MIME`, seal and
  segments as a phone's live - an old viewer plays it, nothing tells a viewer the source changed
  except the picture. A share stopped from the browser's bar shows "Je reviens", never the camera.
- **Moderation**: unchanged - report, cut, remove-viewer and blocks act on the live, whatever it
  shows ([the moderation client](#the-moderation-client-wp-l8s-client-half-2026-10-19)). Nothing is
  analysed server-side: the segments are sealed, so a screen is moderated exactly as a camera is,
  by reports. The privacy sentence under the scenes tells the member that viewers see everything
  shared.
- **The encoder and upload path**: unchanged by construction - the frame never changes size, every
  segment starts on its own keyframe, the bitrate is the recorder's (~1.5-1.6 Mb/s measured hidden),
  and a hidden tab keeps drawing through the worker clock. A screen of fine text at 1280x720 is the
  cost accepted: the frame is the viewers' decoders' and phones' size, and a larger one would raise
  every viewer's download for every scene.
- **Mobile**: nothing - a phone records its camera directly, no scene bar. A phone's own screen is
  [an open question](../../open-questions.md#broadcasting-a-phones-screen-in-a-live-owner-2026-11-14-no-entry) (native work on both).
- **The Tauri shell: nothing, DECIDED 2026-11-16 (reversible)**. No desktop app ships - the Linux
  AppImage is suspended ([cicd](../../cicd.md#the-linux-desktop-build-is-suspended-not-lost-2026-09-03))
  and no Windows or macOS bundle is released - so a desktop member broadcasts from a browser, and
  `liveScenesAvailable()` keeps refusing `isTauriRuntime()`: WebView2 and WebKitGTK answer
  `getDisplayMedia` differently or not at all, and a path no build ships cannot be read. Lifting it
  is one condition removed plus a reading on each desktop webview, the day a desktop app is released.

**Work packages**: none left to build for `1.7.0`. **Readings owed**: the one above, read by the bench on `1.7.0-alpha.5` (2026-11-16, a shared TAB through a
flag that skips the picker, [sitting](../../device-verification.md#the-desktop-screen-share-reading-of-2026-11-16-170-alpha5)); the owner keeps
only the hand rows (the real picker and window, the bar's own button, the camera light). Not measured and not owed for the stable:
Safari on macOS (it records MP4, so it would get the scenes; no Mac on the bench) and a modest
laptop's drawing cost (the reading's `[LIVE-STUDIO] drew` line answers it on the owner's machine).

## Why a desktop browser cannot broadcast, and Firefox (2026-10-31)

"Cet appareil ne peut pas diffuser en direct" had ONE cause in the code: `liveRecordingSupported()`
(`liveRecorder.ts`) is `MediaRecorder.isTypeSupported(LIVE_RECORDER_MIME)` and nothing else. The camera
facing (L-F5) is fixed (ideal facing first, `cameraFacing.ts`) and a camera that cannot open has its OWN
text (`CAMERA_FAULT_TEXT`), so neither can produce it. **The owner's browser is Firefox**, whose
`MediaRecorder` records WebM (VP8/VP9 + Opus), never MP4/H.264.

| Browser | Records `video/mp4;codecs=avc1.42E01F,mp4a.40.2` | Source |
| --- | --- | --- |
| Chrome 156, Windows | **yes** (also `avc1.42E01E`, bare `avc1`, `video/mp4`, WebM) | MEASURED 2026-10-31, `isTypeSupported` in the rig's Chrome |
| Edge (Chromium) | yes from 126, same engine as Chrome | not run here; Chromium shares the recorder |
| Chrome / Edge before 126 | **no** (no MP4 in `MediaRecorder`) | documented behaviour, not run here |
| Firefox (any) | **no** (WebM and Ogg only) | documented behaviour and the owner's report; not run here |
| Safari 14.1+ (macOS, iOS) | yes - the iPhone 12 bench used exactly this string | iPhone bench (WP-L1) |
| Chromium on Linux without H.264 | depends on the build | not run here |

**The format is not too strict where MP4 is recorded at all**: Chrome accepts any `avc1.*`, so a looser
recorder string would not admit one more browser. The VIEWER is the strict side: MSE needs the codec
string quoted in full (`avc1.42E01F,mp4a.40.2` plays, bare `avc1` and `video/mp4` do NOT, measured the
same day), and iOS plays through `ManagedMediaSource` on the same string. So the recorder string stays.

**Where the 126 comes from**: Chromium added MP4 containers to `MediaRecorder` in release 126 (Chrome
Platform Status, "MediaRecorder: MP4 support"; the same engine in Edge). It is the one number
`LIVE_CHROMIUM_MP4_FROM` in `liveRecorder.ts` holds, and it only chooses WHICH words the sheet shows - the
capability itself is always `MediaRecorder.isTypeSupported(LIVE_RECORDER_MIME)`, never the user agent.

The sheet now says why, by cause (`classifyRecordingGap`, a user-agent read, tested): Firefox is named,
a Chromium before 126 is told to update, anything else gets the generic text; all three point at Chrome,
Edge or the app.

### Supporting Firefox - options, costs, recommendation (NOT BUILT)

1. **A WebM recording path** (Firefox's MediaRecorder records WebM natively). Costs: the segment shape
   (every segment self-contained: init + one fragment, "The segment seal format") is built on fMP4;
   WebM segments cut by MediaRecorder are not independently decodable (only the first has the header,
   later chunks are clusters), so the "join on the newest two segments" playback breaks. And iOS Safari
   plays WebM through MSE only from 17.4 on some devices, not reliably through `ManagedMediaSource`.
   A server-side remux means media-service touches the media path it does not touch today. **Costly and
   risky: not recommended.**
2. **WebCodecs in the broadcaster** (`VideoEncoder` H.264 + `AudioEncoder` AAC, then a small fMP4 muxer in
   JS). It would give every browser the SAME container the viewers already play, and would also remove
   the dependence on `MediaRecorder`'s chunking quirks (L-F1). Costs: a muxer to write and test, a
   keyframe/segment cutter of our own, CPU on the main thread or a worker, and a new class of bug on a
   path now proven on phones. **Support in Firefox is NOT verified here**: its WebCodecs shipped on desktop
   in 130, but H.264 ENCODE depends on the platform codecs and **AAC encode is, to my knowledge, not
   offered by Firefox** (Opus is) - which would leave Firefox with H.264 video and no AAC audio, so the
   MP4 would need Opus-in-MP4, which iOS cannot play. Owed before any design: a probe of
   `VideoEncoder.isConfigSupported({codec:'avc1.42E01F'})` and `AudioEncoder.isConfigSupported({codec:'mp4a.40.2'})`
   in a real Firefox.
3. **Do nothing for Firefox** (the shipped answer): name it, point at Chrome, Edge and the app. Desktop
   broadcasting is a minority path; the phones (the audience of lives) are unaffected.

**Recommendation: option 3 now, and run the two `isConfigSupported` probes in Firefox before spending
anything on option 2.** If AAC encode is absent, option 2 is dead for Firefox and the answer stays 3.

## The switch-camera button needs two cameras (2026-10-31)

`CameraSession.canSwitch` gates the button of the live sheet and of the CanaReels camera (`CameraScreen`,
which also stands the double-tap flip down). **It fails open (review, 2026-10-31): the button and the
double-tap are hidden ONLY on a measured count of exactly 1.** An unknown count (list unreadable, or a
browser that listed no camera) keeps them: a phone that wrongly lost the front/back flip would lose it for
good, whereas a desktop with one webcam and a visible button merely does nothing on a tap. The count is
`countVideoInputs()` (`enumerateDevices()` filtered on `videoinput`, the ONE implementation - the call
screen's `CallService.refreshCameraCount` uses it too), read AFTER the camera is open (labels and devices
can be hidden before the grant) and again on `devicechange`; the listener is removed on `stop()`, and a
read that lands after `stop()` writes nothing (`#watchEpoch`).

**The real count is owed a reading on the Mi 9T and the iPhone 12**: every read logs one greppable line,
`[CAMERA_COUNT]` (logged once per session, again only if the count changes) `videoinput=N coarsePointer=.. facingMode=.. -> switch hidden|offered`. If a phone says
`videoinput=1`, the rule is wrong for that browser and the line is the evidence.

### Audio channels: the sound that plays out of one side

The microphone of a live or a reel is asked for ONE channel (`RECORDING_AUDIO_CONSTRAINTS.channelCount: { ideal: 1 }`, `utils/audio/recordingConstraints.ts`,
`reels/framedCapture.ts`). Raw (no voice processing) a phone mic can answer two channels with an empty second one, which
`MediaRecorder` wrote as a stereo file playing on one side only (owner, 2026-11-09). Nothing downstream changes the layout
(the transcode keeps the source's channel count, the player uses no Web Audio splitter or panner). Every capture logs one
line, `audio layout: mono|stereo|... (ch=N)` (`utils/audioLayout.ts`); a `stereo` answer to the mono request is the case to read
on the bench phones, an entry of [the readings owed](../../plan.md#readings-owed). Media already published
with a silent side are left as they are: a playback upmix would decode and measure every file on
every play, for few files, and live replays are not kept.

## Mentions in the chat (owner, 2026-11-09)

The composer of `LiveChatPanel` is the shared `MentionComposerInput` (`singleLine`, Enter sends) instead
of a plain input. `@` opens the ONE picker of the app: its roster is `liveMentionRoster` (the people the
chat shows, latest speaker first, then the broadcaster) and its `audienceFilter` (`liveAudienceFilter`,
from the `audienceOf` prop the viewer and the broadcaster's chat pass) tops it up from the name search
with accounts the server's `mention-audience` lets through; a failed ask offers nobody from the
directory and warns. The text carries `@[id]` tokens; `LiveChatSession.deliver` reads them from the line
it drew and sends them as `mentions` beside the sealed text, the same ones on a retry. A line draws
through `LiveChatLineText` and `LiveChatMention`; `mentionsViewer` tints the line of the account it names.
Server: [lives](../../services/lives.md#mentions-in-the-live-chat-owner-2026-11-09). Owed: a phone
reading of the picker over a playing live (the keyboard and the dropdown above the composer), and the
push on both phones.

**A defect found on the way.** `useMentionAutocomplete.suggestLocally` wrote `suggestions` and read it
back to set `open`, inside the effect that follows the roster prop: the first `@` of any roster-backed
picker ended in `effect_update_depth_exceeded` when the component was MOUNTED (no existing test did).
Fixed by reading the local value; pinned by `MentionComposerInput.roster.svelte.test.ts`.

## The feed card follows the live (2026-11-16)

Seen on `1.7.0-alpha.6` (iPhone sitting, PR #3715): after a broadcaster ENDED a live, its card stayed on a
follower's feed (web seat); and the carousel of a live that STARTED did not appear until a relaunch.

**How the feed learns.** There is no socket event for a live: `LiveFeedCard` reads `GET /api/lives` (no seat
taken). It read it (1) when the feed bumped `refreshKey` (a first-page load) and (2) on a timer
(`previewPeriodMs`, 16 s) armed ONLY while `lives.length > 0` AND the card was on screen AND the page visible.

**Why a start was missed (b).** With no live on air nothing was drawn, so there was no element for the
`IntersectionObserver`, so `onScreen` never became true and the timer never armed; the limits were also read only
once a card existed. A feed already open when a live began could therefore learn it only from the next
first-page load (a relaunch).

**Why an end was missed (a).** The timer stops when the tab is hidden or the card scrolled off, and nothing read
when it was watched again: the first read was a full period later, and never if the limits had not answered.
The stale card stayed in between.

**The fix, at the cause.** The observer watches an ANCHOR rendered whether or not a card is drawn, so the
watched state does not depend on what is drawn; the limits are read the first time the place is watched; the
timer runs whenever the place is watched; and each ENTRY into the watched state (tab visible, feed scrolled
back to the top) reads once at once, skipped only if a read is already out. Idempotence is the existing state
(`watching = onScreen && pageVisible`), not a clock: the timer stays a cost knob. Cost: a reader sitting on the
top of an open feed now reads the (small) list every 16 s even with nothing on air, as with one on air before.
A push event (a server-sent start/end) would remove that poll; it is not built (it would need a new
channel). Tests: `LiveFeedCard.svelte.test.ts` (a start with no card drawn; an end read on re-entry).
Read on the Mi 9T on `1.7.0-alpha.7` (2026-11-17, [readings](../../device-verification.md#the-mi-9t-readings-of-2026-11-17-170-alpha7-the-envoyer-a-retakes-on-section-22s-screens)): start, end and a backgrounded app all followed with no relaunch; the entry is deleted.


## The feed card is told, not polling (2026-12-17)

Owner web log `1.8.3`, an account with nothing on air: 307 `GET /api/lives` in two days (a read every 10 s
while the card's place was watched), none answering differently. The 2026-11-16 design above read the list on
a timer whenever the place was watched, because "there is no socket event for a live". There is one now.

**The signal.** Segment 0 of a live, once stored, publishes ONE content-free `live.list.changed` frame
(`signalLiveListChanged`, `apps/social-service/src/lives/live-list-signal.ts`, over `chat:channel_events` like
`admin.queues.changed`) to every account whose own list may carry that live. **The audience is the list's, not
the push's**: `liveListAudienceSql()` is `liveAudienceSql(true, { readGrants: true })`, the predicate of
`GET /api/lives` (`liveVisibleToViewerSql`) over every account, minus blocks and removed viewers - a member's
live reaches whoever shares a space with them, not only their followers, and read grants count. It is sent
whether or not the push was claimed (an association's 6 h slot may be taken: listed, never pushed), batched by
500 accounts per frame. The integration spec pins it: the audience equals the accounts whose own `listOpen`
carries the live. The END of a live is NOT a frame: while a live is listed the card still reads on the preview
period and sees the end there.

**The client.** `LiveFeedCard` follows `followLiveListChanges` (`frontend/src/lib/live/liveListSignal.ts`): a
frame, or the gateway socket (re)opening (`syncConnectionAfterWsOpen`: a frame sent while it was down is never
replayed), reads the list at once when the place is watched and owes the entry read otherwise. On the web only
the leader tab holds the socket, so it tells the others over a `BroadcastChannel` (`canari-live-list`), even
with no card of its own. **With nothing listed the card asks nothing**: no timer, no entry read on a return to
the place (an empty list stays empty until told), no `GET /api/lives/limits` (they only name the preview
period). The timer and the entry read run only while a live is listed (`lives.length > 0`).

**An account that gains the live later.** An accepted follow request tells that one account at once when the broadcaster is on air (`LiveListSignal.toAccount`); the other audience changes (a space joined, a read grant, a block lifted) heal at the next feed load or socket reopen ([decision](../../decisions/2026-12-17/boot-and-polling-told-not-asked.md)). A read that fails (transport, 5xx, rate limit) with an empty list is re-run by the link coming back, the place watched again or the next frame, never a timer.

**What is not built, on purpose.** A frame for the END (a second hook on every ending path: the broadcaster,
the sweeps, a cut); the timer covers it while a live is listed. Old installed apps ignore the frame: the routing
prefix `live.` is unknown to them, so each frame costs one `Unhandled channel event type` line in THEIR in-app
log, and their own poll still reads the list
([legacy-compatibility](../../legacy-compatibility.md#frames-an-old-app-does-not-route-2026-12-17)).

## The broadcaster's controls are one right-edge column (owner, 2026-11-19)

Seen on the iPhone 12 (390x844 pt, portrait, on air): the shared wrapping top bar
(`liveTopBar.ts`, 2026-11-16) dropped the six 44 pt controls under the identity block as a second,
right-aligned row, a staircase under the "Ajouter un titre" button. **Owner's decision: the controls
are a vertical column on the right edge, End on top, like Instagram and TikTok lives; the identity,
LIVE pill, timer, viewer count and title stay top-left.** Charter: principle 2 (the essential is never
lost: End is always reachable) and 7 (simplicity: one layout rule, no wrap to reason about).

**On air only; before going live the shared wrapping row is kept** (`ml-auto`, at most four buttons, clear of the pre-live sheet whose height cap leaves 4 rem plus the inset at the top).

**By construction, not by width.** On air the broadcaster no longer uses the viewer's wrapping bar:
`LIVE_BROADCASTER_ONAIR_BAR_CLASS` is ONE non-wrapping row, the identity is `min-w-0 flex-1` (its text
truncates) and the actions are one non-shrinking `flex-col` track
(`LIVE_BROADCASTER_ONAIR_ACTIONS_CLASS`, `p-1` so the scroll box does not clip the focus rings), so nothing can wrap at any width. The bar keeps `sideSafePadding`
and the top inset, so the column clears the notch and the home-bar side insets. The viewer keeps the
wrapping bar unchanged. Order in the column: End, flip, mic, camera, share, chat toggle (what each
does is untouched).

**Short screens (a phone turned, about 390 pt high).** Six 44 pt buttons and their gaps need about 310
pt, which would reach the comment bar. The column is capped to the height between the top and bottom
insets (minus the keyboard occlusion and 6 rem, which leaves 5.25 rem free at the bottom once the bar's 0.75 rem top padding is counted; the desktop studio's scene bar is the other right-edge column, at the bottom) and scrolls inside the cap (`overflow-y-auto`), so a
control is never pushed under the comment bar; End, first in the column, is always in view. Horizontally
the comment box is on the left in landscape (`landscape:max-w-sm`), so the column never covers it.

Test: `LiveBroadcaster.svelte.test.ts` pins the structure and classes (happy-dom has no layout, so the
pixels are NOT asserted). Owed: a phone reading, see the backlog entry.

## A refused camera on the pre-live sheet (2026-11-23)

**Seen on the Mi 9T (`1.7.0-alpha.2`, 2026-11-16):** with the `CAMERA` permission off the sheet said "another app is using the camera". On Android the WebView reports a camera the OS refused as `NotReadableError`, the name of a camera another app holds, so the error name alone reads `busy`. **The fact is asked, not guessed:** `classifyCameraRefusal` (`reels/cameraAccess.ts`, used at the throw of `openReelCamera` and `openLiveCamera`) keeps `classifyCameraError` for every name and, only on Android and only for `NotReadableError`, asks the gallery plugin's `camera_permission` command (Kotlin `GalleryPlugin.cameraPermission` over `getPermissionState("camera")`, reduced by the pure `CameraPermissionAnswer`). `faultForNotReadable` maps it: `denied` or `prompt` is `denied`, `granted` (or an unreadable answer, logged) stays `busy`. iOS reports a refusal as `NotAllowedError` and never asks. So the live sheet, the camera tab and the composer all draw the denied sentence for the right cause, and "Ouvrir les réglages" (`data-live-open-settings`) is shown only for `denied` on a phone app, never for `busy`. Pinned by `cameraAccess.test.ts`, `LiveBroadcaster.svelte.test.ts` and `CameraPermissionAnswerTest` (JVM). **Owed on the Mi 9T:** the camera permission off, then "Passer en direct" must show the denied sentence and "Ouvrir les réglages".
