# Live scaling - no visible audience ceiling (design, 2026-10-21)

> **The owner's standing wish (2026-10-21): NO VISIBLE AUDIENCE CEILING.** A viewer must never meet
> a "live is full" screen as a product feature; the technique follows the wish, not the other way
> round. This page is the decision-grade design for that: what really bounds the audience today,
> with the arithmetic, the five ways to remove the visible cap, and the staged path with the
> measurement each stage owes. **Built since: F1, F2 and F3 ([section 4](#4-the-follow-ups-this-design-writes-and-does-not-build)),
> and the swarm that measures them ([`tools/live-swarm`](../../../../tools/live-swarm/README.md)); no switch moves.**

**How this page relates to the others.** [live](live.md#uncapped-audience---the-plan-2026-10-20)
holds the 2026-10-20 plan (an edge cache in front of segments, the manifest split, the abuse limits);
[live-production](live-production.md#6-the-viewer-cap---from-24-to-none-in-measured-steps) holds the
cap ladder S0-S6 and the production gates; [lives](../../services/lives-viewers.md#the-viewer-cap) holds
the cap as built. **This page changes two things in them**: Cloudflare's terms are now READ (below),
which moves the delivery recommendation from a plain cache rule to an R2 bucket; and the owner's
wish turns "open production at 24 with a `live complet` screen" (D-4 there) into a decision to take
again ([O-3](#7-the-decisions-owed-by-the-owner)).

> **Superseded on delivery, 2026-11-17:** the owner refused R2 and Cloudflare Stream - the lives stay
> on the server and the quality steps down instead ([section 3](#3-the-recommendation),
> [section 7](#7-the-decisions-owed-by-the-owner)). And B1's ~90-107 Mb/s was the measuring
> workstation's path, not the host's: the host serves ~600 Mb/s and more to a close client
> ([realtime-media-feasibility 4](../../infrastructure/realtime-media-feasibility.md#4-network-capacity)),
> so arithmetic A below rests on the wrong number until `LIVE_HOST_EGRESS_BPS` is
> [re-derived](../../backlog.d/lives-replay-chat-cap-and-polling.md#live_host_egress_bps-90-mbs-rests-on-the-workstations-path-not-on-the-host-re-derive-it-and-the-24-seat-cap).

**Convention: a claim not read in this repository's code, measured, or read at a cited URL on
2026-10-21 is marked _(unverified)_.**

## 1. What bounds the audience today - every candidate, with its number

Read against `main` at `734ddf632` (2026-10-21). One table, one row per candidate the owner named,
then the arithmetic.

| # | Candidate | What the repo says | Binds at | Live-specific? |
| --- | --- | --- | --- | --- |
| B1 | **The host's uplink** | ~90-107 Mb/s out on 443, one outside client, two separate hours ([realtime-media-feasibility](../../infrastructure/realtime-media-feasibility.md#4-network-capacity) 4, 9 row 2a); 80 % of it given to lives (`LIVE_EGRESS_SHARE`); campus viewers unmeasured | **~23-31 viewers, all lives together** (arithmetic A) | yes - one copy per viewer |
| B2 | **The host proxy's connections** | a host-wide proxy connection budget set by the school IT department and shared by every site on the host ([realtime-media-feasibility](../../infrastructure/realtime-media-feasibility.md#5-nginx-as-the-segment-server-for-live-option-c) 5); 4 per seated viewer | Canari keeps its share under a quarter of it; `live-segments-route.test.mjs` holds the cap there: **93** | mostly no (arithmetic B) |
| B3 | **Our nginx, per client address** | `limit_conn lives_segments_conn 24` (= the cap) and `limit_req` 30 r/s burst 60 on the segment location (`Dockerfile.frontend`) | **24 segment fetches in flight behind ONE address** - a lecture hall behind the campus NAT | yes |
| B4 | **Our nginx, per process** | `worker_connections` not set: the `nginx:stable-alpine` default _(1 024, unverified for this image tag)_ | not near 24 | no |
| B5 | **media-service and Garage fan-out** | the `live_segments` cache with `proxy_cache_lock`: ONE upstream read per segment per 2 min, whatever the audience ([lives](../../services/lives-viewers.md#the-segment-fetch-is-the-same-request-for-every-viewer), read on a running container) | **does not bind on audience** - ~0.5 reads/s per live. It binds on the NUMBER OF LIVES through the cache size (arithmetic C) | per live, not per viewer |
| B6 | **Redis seats** | `live:seats`, ONE sorted set for the estate; one Lua script per key read and per manifest poll (`live-seats.ts`): `ZREMRANGEBYSCORE` + `ZSCORE` + `ZCARD` + `ZADD`, O(log S) | not at 24. **The walk of the whole set to count one live's viewers (#2202) is GONE since 2026-12-17 (F1 built): a live's count is `ZCARD` / `ZCOUNT` of its own set, O(log n)** (arithmetic D is history) | yes |
| B7 | **The per-viewer manifest poll** | 1 poll/s per viewer (`LIVE_MANIFEST_POLL_MS`, client), each: one `auth_request` to core-service (an HS256 verify), then in social-service up to **7 PostgreSQL queries** (`assertMayWatch`: the live with its visibility SQL, the block, the removal; the segment window; with the chat cursors: the viewer's blocks, the messages, the reaction bursts) and **1 Redis script**; pool of 10 connections, of which ingest may use 4 | **unmeasured**: invisible at 24, the wall at a few hundred (arithmetic E) | yes |
| B8 | **The broadcaster's encode and upload** | the phone encodes and seals; the server transcodes nothing (C3). 3.08 Mb/s from the Mi 9T app WebView at a 2.5 Mb/s ask, the Android encoder floored at ~2.6 Mb/s even at 480p - a `MediaRecorder` floor, WebCodecs on the same phone delivers 1.00 for 1.0 ([stage 0 (ii)](#stage-0-ii---the-bitrate-floor-measured-2026-11-17)); 2.32 Mb/s from iPhone Safari (WP-L1, draft #2109); 4 stores at once per social-service instance (`LIVE_INGEST_MAX_CONCURRENT`) | **never on audience** - a viewer costs the broadcaster nothing. It bounds the number of simultaneous LIVES and the live's own length (battery: ~40 %/h on a charger) | per live |

### The arithmetic

**A - the uplink (B1).** The code: `floor(LIVE_HOST_EGRESS_BPS x LIVE_EGRESS_SHARE / LIVE_VIEWER_BITRATE_BPS)
= floor(90 x 0.8 / 3.0) = floor(72 / 3.0) = 24`. Against what the encoders produce:

| Per-viewer bitrate | Source | 72 Mb/s / bitrate |
| --- | --- | --- |
| 3.08 Mb/s | Mi 9T app WebView, 2.5 Mb/s ask (WP-L1) | 23.4 |
| 3.0 Mb/s | `LIVE_VIEWER_BITRATE_BPS` (the code) | **24** |
| 2.6 Mb/s | the Android floor at a lower ask (480p, WP-L1) | 27.7 |
| 2.32 Mb/s | iPhone Safari, 2.5 Mb/s ask (WP-L1) | 31.0 |
| 1.06 Mb/s | WebCodecs H.264 `constant` at 1.0 Mb/s, 720p, both phones, plus 0.064 audio ([stage 0 (ii)](#stage-0-ii---the-bitrate-floor-measured-2026-11-17)) | 67.7 |
| 107 x 0.8 = 85.6 Mb/s at 3.0 | the upper measured ceiling | 28.5 |

One viewer-hour is 3.08 Mb/s x 3 600 s = 11 088 Mb = **1.39 GB out of the host**. A live of 100 viewers
would need 308 Mb/s, **4.3 times the share** - no tuning of the cap, the bitrate or nginx reaches that
on this link. **B1 is THE bound, and the only one that removing the visible cap cannot survive without
moving the bytes off the host.**

**B - the connections (B2).** A seated viewer holds up to four host-proxy connections: its app
connection (HTTP/2), its WebSocket and that socket's upstream leg, one segment fetch in flight
([lives](../../services/lives-viewers.md#the-viewer-cap)). **Three of the four are held by every
signed-in member whether or not they watch** (the app connection and the WebSocket pair), so a
live adds at most ONE connection per viewer - the in-flight segment or manifest request. The 4 x 24
= 96 of the test is therefore an upper bound that double-counts the online audience. With segments
off the host, a live's own increment is the manifest poll's short request: B2 becomes the budget of
**members online at once**, a question for the host whatever lives do.

**C - the cache size (B5).** A segment stays on our nginx's disk until 2 min after its last fetch
(`inactive=2m`), and it is fetched for about the 20 s of the manifest window (10 segments x 2 s), so
a live occupies ~140 s of its bytes: 3.0 Mb/s x 140 s = 420 Mb = **52.5 MB a live**. `max_size=512m`
holds **~9-10 lives** at once; past that the oldest segments go first and cost a refetch from Garage,
never an error. (The Dockerfile comment said "~20 lives" - corrected by this pull request; nothing
else moved.)

**D - the seat script (B6).** Today: O(log S) per call, N calls a second. With #2202's count: each
call reads the whole set, S members, so N viewers polling once a second cost N x S = N^2 member reads
a second inside Redis's single thread: 576 at 24, 10 000 at 100, **250 000 at 500**. The release of an
ended live (`CLOSE_LIVE_LUA`) already walks the whole set, once per end. Both stop growing
with one sorted set PER LIVE (`ZCARD` is O(1), the end is a `DEL`) - follow-up F1 below, owned by
whoever lands after #2202, since #2202 owns `live-seats.ts`.

**E - the manifest (B7).** At 1 poll/s: N requests a second, each up to 7 queries:

| Viewers | Polls/s | PostgreSQL queries/s | Mean time per query the 10-connection pool allows (all 10, nothing else running) |
| --- | --- | --- | --- |
| 24 | 24 | 168 | 60 ms |
| 100 | 100 | 700 | 14 ms |
| 500 | 500 | 3 500 | **2.9 ms** |
| 1 000 | 1 000 | 7 000 | 1.4 ms |

The visibility SQL is the post rule (spaces, associations, grants), not a key lookup, and every other
route of social-service shares the pool. **None of this is measured**; it says where to measure
(stage 0), and why the manifest has to stop costing a full watch check per poll before the audience
reaches the hundreds, whatever carries the segments.

**What follows.** In order of what binds first as the audience grows: **B1 (~24) -> B3 (24 behind one
address) -> B7 (hundreds, unmeasured) -> B2 (members online)**. B4, B5, B6 (today) and B8 do not
bind on audience.

## 2. The five options to remove a VISIBLE cap

Each with what it needs, what it risks, the end-to-end encryption, the cost, and moderation. The
invariant every option keeps: **a segment is ciphertext under the live key; its URL is two uuids,
the second random and learned only from the manifest; the KEY (`GET /api/lives/:id`) and the
MANIFEST stay per-viewer, authenticated, behind the watch rule, served by social-service on the
host** ([lives](../../services/lives.md#the-key)).
Caching ciphertext anywhere is therefore harmless to the content; what an option can break is the
key's or the manifest's per-viewer gate, and none of the five touches it.

### (a) Segments from Cloudflare, not from the host

**Cloudflare's terms, READ 2026-10-21** ([Service-Specific Terms](https://www.cloudflare.com/service-specific-terms-application-services/),
"Content Delivery Network", the page dated 2026-09-28): unless an Enterprise customer, *"Cloudflare
offers specific Paid Services (e.g., the Developer Platform, Images, and Stream) that you must use in
order to serve video ... and other large files via the CDN"*, and Cloudflare may limit CDN use *"to
serve video or a disproportionate percentage of pictures, audio files, or other large files"*
without them. **So the plan of [live](live.md#the-delivery-sealed-segments-from-a-cloudflare-cache) -
a Cache Rule on a `canari-emse.fr` name in front of the host - is the use the terms restrict**, and
an action would fall on the whole zone: dev, the legacy redirects, the admin names and our SSH path
all live on it ([cloudflare-edge](../../infrastructure/cloudflare-edge.md)). **Two shapes, then:**

| | (a1) Cache Rule in front of the host | (a2) **R2 bucket on a `canari-emse.fr` custom domain** |
| --- | --- | --- |
| Terms | the restricted case, read above | R2 is part of the Developer Platform the terms name; **whether a free-tier R2 bucket counts as the "Paid Service" the clause asks for is _(unverified)_ - one written question to Cloudflare** |
| Where viewers fetch | the edge; a MISS crosses the tunnel (~19 Mb/s, [realtime-media-feasibility](../../infrastructure/realtime-media-feasibility.md#9-probes-of-2026-10-16-servers) 2b) or, with a CNAME to the host's own name, the host directly - which needs a `server_name` in the host's nginx (the school IT department's file) or a Host-header override _(plan-dependent, unverified)_ | R2 directly (public bucket on a custom domain on our zone); **the host is never on the viewer's path** |
| Host egress per live | one copy per segment per edge location filling it (tiered caching _unverified_ on our plan) | **exactly one copy, the upload to R2: ~3 Mb/s a live, whatever the audience** |
| What it needs | the cache rule, `Cache-Control: public` on a 200 only, no `Vary: Origin`, `segmentBase` in the manifest | media-service writes the `live/` prefix to an R2 bucket instead of Garage (both speak S3: an endpoint, a bucket and two secrets, `MIGRATION.md`); the purge and the orphan reaper list and delete THERE (the same proof: list empty after delete); object `Cache-Control: private, max-age=120` (today's bound); the bucket's CORS for the web origin and the three WebView origins; `segmentBase` per estate in the manifest; the web CSP `connect-src` gains that host (Tauri has none) |
| Cost | none per GB _(unverified)_ | ([R2 pricing](https://developers.cloudflare.com/r2/pricing/), read 2026-10-21) egress free; a live-hour of 2 s segments is 1 800 writes (Class A, $4.50/M: **$0.008**, 1 M free a month = 555 live-hours) and N x 1 800 reads (Class B, $0.36/M: **$0.065 per 100-viewer live-hour**, 10 M free a month = 55 such live-hours); storage ~1.4 GB for the hour of a live then deleted, a few thousandths of a GB-month. Whether reads served from Cloudflare's cache in front of a custom domain are billed as Class B is not on the page _(unverified)_ |
| Risks | the terms; the tunnel's 22h-band drops ([cloudflare-edge](../../infrastructure/cloudflare-edge.md#the-tunnel-drops-in-the-22h-band)) stop every live at once | **a new processor** that sees each viewer's IP address, the live's id (it is in the object path) and the timing - the register (C19) and the privacy policy section 4 change with it ([live-production](live-production.md#5-the-privacy-policy-and-the-terms---written-2026-10-29-owed-the-owners-reread) already says so); whether the host reaches R2's S3 endpoint over 443 _(unverified - it reaches `rtc.live.cloudflare.com`)_; an R2 outage stops segments for every live (a stated failure mode, no second path); whether a public bucket refuses LISTING _(unverified - the names are the capability, a listable bucket would hand them out)_ |

**E2E.** Unchanged in both: R2 or the edge holds ciphertext only, the key never leaves social-service
except to an authenticated viewer. **Moderation.** A removed viewer is refused the key, the manifest
and its seat at once (unchanged), so it learns no new segment name. It can re-fetch the segments whose
names it already had - today from our nginx until 2 min after their last fetch, under (a2) from R2
until the live's purge deletes them, plus at most the `max-age` of a cached copy. **It already holds
the key** (Q4: removal is enforced by refusal, not by rotation), so nothing it can fetch was not
already sent to it. A CUT live: the purge deletes the objects; a copy cached at the edge lasts at most
its `max-age` (120 s). A purge by URL exists as a cleanup, never as the control.

### (b) A lower bitrate ladder per viewer, adaptive

Twitch-style tiers need a second encoding, and the server transcodes nothing (C3, *"il faut que la
charge serveur soit minimale"*). The only source of a second tier is **the broadcaster's phone
running two recorders** (720p and e.g. 360p), each sealed and listed in the manifest, each viewer
choosing by its own throughput.

- **Needs**: two concurrent `MediaRecorder`s on one camera track _(unverified on the Mi 9T's hardware
  encoder and on WKWebView)_; a manifest with tiers; the player's tier switch at a segment boundary
  (every segment already carries its init, [live](live.md#every-segment-is-self-contained)).
- **Risks**: the broadcaster's upload and battery grow by the second tier; storage doubles (there is no byte budget since 2026-10-31); **the Android encoder floored at ~2.6 Mb/s even at 480p** (WP-L1), so
  the low tier may not be low on Android at all - 360p and lower are unmeasured.
- **Capacity**: on the host link, at best 72 / 0.8 = 90 viewers if every viewer took a 0.8 Mb/s tier
  _(a hypothetical tier)_ - a factor of ~3, not "no ceiling". **With (a2) it is a viewer-network
  quality feature, not a capacity one.**
- **E2E / moderation**: unchanged (both tiers sealed under the same key, both names in the
  per-viewer manifest).

### (c) Seats become a counter, and quality steps down instead of refusing

The seat set stops refusing and only COUNTS (it is already the viewer count of #2202). Where a
budget must still be protected, the live's ONE tier steps down for everyone instead of a viewer being
turned away: the server tells the broadcaster a target in the answer to its segment `PUT`, and the
broadcaster starts a new recorder at the next segment boundary - the path a return from the
background already takes ([live](live.md#background-a-lens-taken-and-the-same-live)), and the viewer
already re-appends a changed init.

- **Needs**: F1 (one seat set per live) before the count is per poll at any size; a `targetBps` field
  in the ingest answer; the broadcaster's restart on a change; **D2 reversed** (today the bitrate is
  fixed at launch), [O-5](#7-the-decisions-owed-by-the-owner).
- **Risks**: the restart gap of a new recorder is unmeasured (LIVE-B1 row 8); the Android floor
  (above) may make the step down an illusion; **the marginal viewer degrades every viewer**. And it
  RAISES the ceiling rather than removing it: on the host link, 72 / 1.0 = 72 viewers at 1 Mb/s, 144 at
  0.5 Mb/s _(both tiers hypothetical)_.
- **E2E**: unchanged. **Moderation**: the count must never become a list (#2202's rule); a removed
  viewer's seat is freed at once, as today. **Redis down**: with a cap, the seat take fails closed
  (`503 LIVE_SEATS_UNAVAILABLE`, every viewer stops); with a counter, failing closed stops playback to
  protect nothing - [O-4](#7-the-decisions-owed-by-the-owner).
- **Where it fits**: **as the bound on the number of simultaneous LIVES once segments leave the host**
  - under (a2) each live still costs the host one upload copy (72 / 3.08 = ~23 lives at once), which
  is exactly D2's "pick the tier from the total live load", made continuous. Not as the audience
  answer.

### (d) Relay or peer assist

Viewers fetch segments from each other over WebRTC data channels, the server's copy only for what no
peer has (the peer-assisted CDN pattern). Nothing in the repository does this.

- **Needs**: signalling (the call-service relay or the WebSocket), a swarm per live gated by the
  watch rule, a STUN/TURN path, and a scheduler in the player.
- **Risks**: peers learn each other's IP addresses (the same trade as `iceTransportPolicy: 'all'`
  for calls, [realtime-media-feasibility](../../infrastructure/realtime-media-feasibility.md#82-the-four-paths-compared)
  8.2 A); viewers' mobile upload and battery spent for others; relayed pairs cost TURN, which defeats
  the point; a phone in the background stops serving; **school Wi-Fi often isolates clients from each
  other** _(unverified on the campus network)_, which removes the one case it would shine in (a hall
  behind one NAT).
- **E2E**: peers relay ciphertext they can already open (same key). **Moderation**: a removed viewer
  must be evicted from the swarm AND its open channels closed by every peer - a second enforcement
  point the server does not control, where today there is one.
- **Verdict**: research, not a path. The most code, the least control, and (a2) solves the same
  problem without a viewer paying for it.

### (e) A hard refusal only as the last-resort guard, framed as degraded quality

Something finite remains on every path: the manifest (B7), the admission spike of a follower push,
and (before (a2)) the uplink. A guard there is legitimate; a `live complet` screen is not.

- **The shape**: never `LIVE_FULL`. A guard answers `429` with a jittered `retryAfterMs` (the chat
  limits' shape), and the client shows **"Connexion au direct..."** and retries by itself, or - when
  the live has stepped down under (c) - a quiet **"Direct très suivi : qualité réduite"** badge. Both
  are new Paraglide strings, and neither names a number.
- **What it guards, in order**: the admission RATE per live (the push is a thundering herd -
  [live](live.md#abuse-limits-that-are-not-a-viewer-cap)), the per-account poll floor, the per-account
  key-read rate, and a host-egress ALARM (an alarm, never a gate: a person decides).
- **Honesty**: before (a2) a guard on the uplink is a ceiling with a softer face. It must be said to
  the owner as that ([O-3](#7-the-decisions-owed-by-the-owner)), and a viewer who retries for minutes
  has met the ceiling whatever the text says.

## 3. The recommendation

**DECIDED by the owner, 2026-11-17: the lives stay wholly on the server.** *"Rester totalement sur le
serveur, quitte a degrader la qualite si trop de spectateurs"* (principle 4 of
[the charter](../../../principes.md), independence;
[decisions](../../decisions/owner-decisions-of-2026-11-17.md)). **No R2 and no Cloudflare Stream**:
Stream must read the cleartext to transcode, which breaks principle 1, and it bills per viewer-minute;
R2 is refused for now. The storage stays S3-generic (media-service already speaks S3 to Garage), so
moving the segments to a SELF-HOSTED store, or to R2 if ever reopened, stays a configuration change and
never a redesign. The recommendation of 2026-10-21 - (a2), segments to an R2 bucket - is withdrawn; the
analysis of (a) above stays as the record of why it was weighed.

**So: F1-F3 for the manifest, (c) - the live's one tier steps down - as THE audience answer (D2
reversed, O-5), and (e) for what remains: the soft "Connexion au direct..." retry, never `live
complet`.** (b) and (d) are not capacity answers on this design. **The bytes stay on the host, so the
audience stays bounded by the host's egress** - and that bound is now known to be far above the
~90 Mb/s the code assumes (2026-11-17: ~600 Mb/s and more to a close client,
[realtime-media-feasibility 4](../../infrastructure/realtime-media-feasibility.md#4-network-capacity)),
so `LIVE_HOST_EGRESS_BPS` and the 24 seats are re-derived first
([entry](../../backlog.d/lives-replay-chat-cap-and-polling.md#live_host_egress_bps-90-mbs-rests-on-the-workstations-path-not-on-the-host-re-derive-it-and-the-24-seat-cap)).

| Stage | What changes | Measured on | Measured how | Moves on when |
| --- | --- | --- | --- | --- |
| **0 - measure, no code** | nothing | LOCAL estate (a load test on the shared host is not ours to run unasked), then dev | (i) a headless VIEWER load script - **owed: the WP-L1 rig (`tools/live-bench`, draft #2109) injects a broadcaster and collects, it has no viewer swarm**; with it, 24 / 100 / 300 viewers polling the dev-shaped stack: polls/s, social-service CPU, pool wait, Redis scripts/s, p95 manifest latency (B7, B6). (ii) the encoders' floor - **approved 2026-11-17, after the `alpha.8` readings:** `MediaRecorder` at 1 and 1.5 Mb/s, WebCodecs at a fixed bitrate at 720p and 480p, encode and decode support of H.264, H.265 and AV1 on the Mi 9T and the iPhone 12 (every viewer decodes the broadcaster's codec, the server transcoding nothing, so H.264 unless every viewer decodes another) - feeds (c). **Measured 2026-11-17 ([below](#stage-0-ii---the-bitrate-floor-measured-2026-11-17)) at 720p and 480p: the floor is `MediaRecorder`'s; WebCodecs holds about 1 Mb/s at 720p on both phones. 360p was not measured.** (iii) the host's egress from a client that is not the bottleneck (done 2026-11-17, above) | the B7 curve and the encoder floor are on this page |
| **1 - the manifest stops costing a full check per poll** | F1, F2, F3 below; helps at 24 too; no infrastructure | local, then dev | stage 0 (i) again, before / after | polls cost one indexed read + one O(1) Redis op |
| **2 - the cap re-derived** | `LIVE_HOST_EGRESS_BPS`, `LIVE_EGRESS_SHARE` and the cap from the measured egress and the school IT department's share (G14) | dev, then production | the host's interface bytes during a dev live (`/proc/net/dev`, read-only) against the viewer count | the constant reads a measured figure |
| **3 - quality steps down instead of refusing** | (c): seats count (F1), the server tells the broadcaster a `targetBps` in the ingest answer from the total audience, the broadcaster restarts its recorder at the next segment boundary; `LIVE_FULL` and its screen retired; (e)'s guards in place, "Connexion au direct..." for what is still refused | dev, then the first announced production live | the restart gap of a new recorder on both phones (LIVE-B1 row 8); the admission spike of a real follower push (stage 0's script firing N joins in a second); 429 rates; no `LIVE_FULL` in any log | stage 0 (ii) shows a tier below the current one |

**Five lines:**

1. The visible cap exists because every viewer's copy leaves the school host, at a figure (~90 Mb/s) that was the measuring workstation's path, not the host's.
2. The bytes stay on the host (owner, 2026-11-17): no R2, no Stream; the store stays S3-generic so a self-hosted one remains possible.
3. Make the manifest poll cheap first (per-live seat set, the watch rule checked once per seat lease, a server-told poll interval) - the next wall at a few hundred viewers.
4. Past the host's share, the live's one tier steps down for everyone (D2 reversed), bounded by the encoder floor stage 0 (ii) measures.
5. What still needs a guard answers "Connexion au direct..." with an automatic retry, never "complet"; Redis down still fails closed, since a cap remains.

### Stage 0 (ii) - the bitrate floor, measured 2026-11-17

**The question**: can a live go down to about 1 Mb/s, so that (c) - quality steps down when the
audience grows, the owner's choice of 2026-11-17 with lives kept on our own server - has room to
step into? Taken with [`tools/live-bench/codec-bench.js`](../../../../tools/live-bench/README.md#the-bitrate-floor-and-codec-bench-live-scaling-stage-0-ii-2026-11-17),
no network and no account.

**How.** Mi 9T **inside the app's WebView** (Android 16, WebView 152); iPhone 12 in **Safari**
(iOS 27.0.1: the TestFlight WKWebView is not inspectable, and a LAN `http://` test page gets no
camera; Safari runs the same WebKit and VideoToolbox). Each run: 60 s, video only, 30 fps asked,
**2 s keyframes** as the product asks. Two sources: the **back camera** (portrait track,
720x1280 / 480x848; both phones lie on a desk, so the scene is near-static and flatters every
encoder), and a **synthetic busy scene** (seeded circles and text panned 2 px a frame, a turning bar,
1280x720 / 848x480, the same on both phones - the worst case the camera could not give).
`MediaRecorder` (MR) runs exactly the product's shape: `video/mp4;codecs=avc1.42E01F`, a 2 s
timeslice, `videoKeyFrameIntervalDuration` 2 s. WebCodecs (WC) runs `VideoEncoder` with `bitrate`,
`bitrateMode: 'constant'`, `latencyMode: 'realtime'`, `hardwareAcceleration: 'prefer-hardware'`
(every probe answered supported on both phones), and a keyframe every 60 frames. **Delivered** =
bytes x 8 / wall time; **steady** leaves out the first 10 s; a segment is 2 s of output. Audio is
not in these numbers: the product adds `LIVE_AUDIO_BPS` = 0.064 Mb/s.

**Mi 9T (app WebView), Mb/s**

| API | Source | Codec | Size | Ask | Delivered (steady) | 2 s segment p50 / max | Keyframes | fps out |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| MR | camera | H.264 baseline | 720p | 1.0 | **2.49** (2.50) | 618 / 1 248 KB | 28/28 aligned | - |
| MR | camera | H.264 baseline | 720p | 1.5 | **2.48** (2.49) | 618 / 1 243 KB | 28/28 | - |
| MR | camera | H.264 baseline | 480p | 1.0 | **2.47** (2.58) | 614 / 1 245 KB | 25/25 | - |
| MR | camera | H.264 baseline | 480p | 1.5 | **2.47** (2.48) | 617 / 1 245 KB | 27/27 | - |
| MR | synthetic | H.264 baseline | 720p | 1.0 | 1.27 | 313 / 664 KB | 29/29 | - |
| MR | synthetic | H.264 baseline | 480p | 1.0 | 0.85 | 205 / 448 KB | 29/29 | - |
| WC | camera | H.264 baseline `avc1.42E01F` | 720p | 1.0 / 1.5 | **1.00 / 1.50** | 244 / 248, 366 / 373 KB | 1 per 60 frames | 30 |
| WC | camera | H.264 baseline | 480p | 1.0 / 1.5 | **1.00 / 1.50** | 244 / 249, 366 / 373 KB | idem | 30 |
| WC | camera | H.264 main `avc1.4D401F` | 720p | 1.0 / 1.5 | **1.00 / 1.50** | 244 / 248, 366 / 372 KB | idem | 30 |
| WC | camera | H.264 main | 480p | 1.0 / 1.5 | **1.00 / 1.50** | 244 / 249, 366 / 373 KB | idem | 30 |
| WC | camera | H.264 baseline | 720p | **0.6** | **0.60** | 146 / 149 KB | idem | 30 |
| WC | camera | H.265 `hvc1` | 720p | 1.0 | 1.00 | 244 / 248 KB | idem | 30 |
| WC | synthetic | H.264 baseline | 720p | 1.0 / 1.5 | 0.93 / 1.39 | 229 / 246, 341 / 369 KB | idem | 27.9 |
| WC | synthetic | H.264 baseline | 480p | 1.0 | 0.99 | 242 / 320 KB | idem | 29.8 |
| WC | synthetic | H.265 `hvc1` | 720p | 1.0 | 0.93 | 230 / 243 KB | idem | 27.9 |

**iPhone 12 (Safari), Mb/s**

| API | Source | Codec | Size | Ask | Delivered (steady) | 2 s segment p50 / max | Keyframes | fps out (frames skipped by the encoder) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| MR | camera | H.264 baseline | 720p | 1.0 / 1.5 | 0.94 / 1.34 | 232 / 237, 330 / 337 KB | 30/30 aligned | - |
| MR | camera | H.264 baseline | 480p | 1.0 / 1.5 | 0.88 / 1.34 | 217 / 221, 331 / 336 KB | 30/30 | - |
| MR | synthetic | H.264 baseline | 720p | 1.0 | **1.70** | 416 / 558 KB | 30/30 | - |
| MR | synthetic | H.264 baseline | 480p | 1.0 | **1.70** | 420 / 456 KB | 30/30 | - |
| WC | camera | H.264 baseline | 720p | 1.0 / 1.5 | 0.89 / 1.37 | 218 / 233, 330 / 360 KB | 1 per 60 frames | 29.5 (1.5 %) / 30 |
| WC | camera | H.264 baseline | 480p | 1.0 / 1.5 | 0.90 / 1.35 | 219 / 227, 331 / 339 KB | idem | 30 |
| WC | camera | H.264 main | 720p | 1.0 / 1.5 | 0.88 / 1.34 | 214 / 230, 326 / 345 KB | idem | 29.6 (1.5 %) / 30 |
| WC | camera | H.264 main | 480p | 1.0 / 1.5 | 0.89 / 1.35 | 217 / 226, 329 / 338 KB | idem | 30 |
| WC | camera | H.264 baseline | 720p | **0.6** | 0.51 | 125 / 133 KB | idem | 28.5 (5 %) |
| WC | camera | H.265 `hvc1` | 720p | 1.0 | 0.95 | 233 / 245 KB | idem | 30 |
| WC | synthetic | H.264 baseline | 720p | 1.0 / 1.5 | **0.94** / 1.41 | 230 / 248, 347 / 382 KB | idem | 25.8 (7 %) / 27.8 |
| WC | synthetic | H.264 baseline | 480p | 1.0 | 0.94 | 232 / 248 KB | idem | 27.8 |
| WC | synthetic | H.265 `hvc1` | 720p | 1.0 | **1.13** | 286 / 400 KB | idem (keyframes 146 KB) | 27.8 |

The synthetic source reached the encoders at ~27.8 fps (the page draws it), so a WC delivery of 0.93
there is the 1.0 ask per frame. Every MR chunk carrying a fragment started on a sync sample, on both
phones and every run; the Mi's chunks still come in pairs (the 2 x p50 maxima: L-F1).

**The picture.** A decoded frame of each run (~30 s; for WC the 15th frame after a keyframe, so a
predicted frame) was put full screen on the phone and screenshotted; the screenshots are not
committed (they carry the phone's status bar). Read by eye, at phone size: on the camera scene, WC at
1.0 and even 0.6 Mb/s shows no blocking on either phone, only a slight softening at 0.6 - which says
little, the scene being static. On the **synthetic** scene, **720p at 1.0 Mb/s (WC on both phones,
MR on the Mi at 1.27) is acceptable**: text from ~14 px up is legible, the 10 px text smears, the
moving bar has no blocking. 480p at 1.0 is softer still once scaled to the screen width and is not
better per bit, so at ~1 Mb/s 720p is the better use of the bits on this content. 0.6 Mb/s on a busy
scene was not measured.

**What it says.**

1. **The Android floor is a `MediaRecorder` artefact, and WebCodecs avoids it.** In the same app
   WebView, the same phone's hardware H.264 encoder delivers exactly what WebCodecs asks - 0.60, 1.00,
   1.50 Mb/s at 720p and 480p, 30 fps, nothing skipped - while `MediaRecorder` on the camera delivers
   ~2.48 Mb/s whatever the ask (1.0 or 1.5) and whatever the size (720p or 480p), as WP-L1 found
   (2.6). It is not the content: `MediaRecorder` fed the busier synthetic canvas delivers 1.27 for 1.0.
   It is the camera-to-recorder path. **Asking `MediaRecorder` for less on Android changes nothing.**
2. **The iPhone honours its ask only on an easy scene.** MR delivers 0.94 for 1.0 on the camera but
   **1.70 for 1.0 on the busy scene** - the ask is a target, not a cap. WC `constant` holds the rate
   (0.94 for 1.0 on the busy scene) by skipping frames when pressed (7 % at 720p 1.0; 5 % at 0.6 on
   the camera).
3. **The lowest delivered bitrate at acceptable quality: ~1.0 Mb/s at 720p, both phones, by
   WebCodecs H.264 (`constant`)** - Mi 0.93-1.00, iPhone 0.89-0.94. 480p at the same rate holds too
   and buys nothing. By `MediaRecorder` it is **~2.5 Mb/s on Android** (a floor) and **0.9-1.7 Mb/s on
   the iPhone** (scene-dependent), so a 1 Mb/s step-down is not reachable with the recorder the
   product uses today.
4. **Arithmetic A at 1.0 Mb/s**: 72 / 1.06 (with audio) = **~67 viewers** on the share, against 24
   today - the (c) step-down is real, but only through a WebCodecs broadcaster.

**What a WebCodecs broadcaster would owe (not built, not measured here):** an fMP4 muxer of our own
(WC hands out raw chunks; `MediaRecorder` muxed them), audio through `AudioEncoder` (AAC or Opus in
MP4 on both engines: unmeasured), and a sealed segment cut at each requested keyframe. In exchange,
the bitrate is a `configure()` away mid-live _(unverified: a reconfigure's gap was not measured)_,
which is what (c) and [O-5](#7-the-decisions-owed-by-the-owner) need instead of a recorder restart.

**Codec support** (S = supported; hw = the `prefer-hardware` probe; the iPhone answers `true` to
every hint, so its hw column does not discriminate):

| Codec | Mi 9T record (MR) | Mi 9T encode (WC, hw) | Mi 9T decode (MSE / WC) | iPhone record (MR) | iPhone encode (WC) | iPhone decode (ManagedMediaSource / WC) |
| --- | --- | --- | --- | --- | --- | --- |
| H.264 baseline / main | S / S | S, hw, `constant` | S / S, power-efficient | S / S | S, `constant` | S / S, power-efficient |
| H.264 high | S | hw only (no software) | S / S | S | S | S / S |
| H.265 `hvc1` / `hev1` | S / S | hw only | S / S, power-efficient | S / S | S | S / S, not smooth per `mediaCapabilities` |
| AV1 `av01` | no | no | S / S, software (not power-efficient) | no | no | no / no |

**Which codecs.** **H.264 stays** - everything encodes and decodes it in hardware, and the viewers'
desktop browsers decode it. H.265 encodes on both phones but saved nothing at the same rate here
(1.00 vs 1.00 on the Mi; on the iPhone its `constant` mode overshot, 1.13 for 1.0), and desktop
decode of it is not universal _(not measured here)_. AV1 is out: neither phone encodes it, and the
iPhone 12 cannot decode it.

## 4. The follow-ups this design writes and does not build

| # | What | Where | Why not here |
| --- | --- | --- | --- |
| F1 | **BUILT 2026-12-17.** One seat sorted set PER LIVE (`{live:seats}:live:<liveId>`): the count is `ZCARD` (take) or `ZCOUNT` over the lease (reads), the end is `DEL`. The host's set `live:seats` stays beside it and keeps the cap (a second "total" key would need its own lease sweep, which the set already does); the same scripts write both, `live-seats.spec.ts` keeps them in step against a real Redis ([lives](../../services/lives-viewers.md#the-viewer-count)) | `live-seats.ts` | done; **not yet measured** - stage 0 (a viewer swarm) is still owed, so the before/after figure is too |
| F2 | **BUILT 2026-12-31.** The gate on a lease: a poll inside the lease of its last FULL watch check, still holding its seat on an open live, not barred, skips the watch rule and reads the live's own row instead (one statement: the manifest's facts, the end, the two chat counters, and whether THIS viewer was removed). The lease is a stamp on Redis's clock that polls do NOT renew, so the rule runs in full at least once per 30 s; a block or a space change is seen within one lease ([O-6](#7-the-decisions-owed-by-the-owner)); a removal and an end are read in the light row, so both stay immediate even if Redis was never told ([lives](../../services/lives-viewers.md#the-lease-gate)) | `live-seats.ts` (`GATE_SEAT_LUA`, `STAMP_VERIFIED_LUA`), `lives.service.ts` `manifest` | done; the before/after is owed by the swarm |
| F3 | **`pollAfterMs` BUILT 2026-12-17** (tiers 1 / 2 / 3 s at 100 / 300 viewers, [lives](../../services/lives-viewers.md#the-poll-interval-the-server-tells)). **The tail BUILT 2026-12-31, without a clock and without moving the block filter**: the segment window is read once per segment written and shared by the live's viewers (`live-tail-cache.ts`, keyed by `nextIndex`, which is immutable: no time-to-live); the chat and reaction reads of a poll whose cursors are already at the live's own counters (`lives.chatSeq`, `reactionSeq`) cost no query and no block list ([lives](../../services/lives-viewers.md#the-shared-tail)). The one-second snapshot of the design is replaced by these two, because a snapshot of rows would have forced the blocked-author filter to the client ([O-7](#7-the-decisions-owed-by-the-owner)) | `live-tail-cache.ts`, `live-chat.service.ts` `read` | done; the before/after is owed by the swarm |
| F4 | `limit_conn lives_segments_conn` per address replaced by a rate measured against the campus NAT - or deleted at stage 3 when segments leave our nginx; `live-segments-route.test.mjs` then asserts the new shape | `Dockerfile.frontend`, the test | behaviour-changing; belongs to stage 3 |

**Built in the design's own pull request: nothing behavioural** (the cache-size comment of
`Dockerfile.frontend`, arithmetic C). **Built since: F1 and `pollAfterMs` (2026-12-17), F2, the tail of F3 and stage 0's swarm (2026-12-31).**
**Still open: every before/after figure** - the swarm has to run against an estate carrying the gate (dev after the next
pre-release), then S1 and stage 3.

## 5. What could not be verified

- Whether a **free-tier R2 bucket** is the "Paid Service" Cloudflare's CDN clause asks for, and
  whether cache reads in front of an R2 custom domain are billed as Class B.
- Whether a **public R2 bucket refuses listing** (the segment names are the capability).
- Whether the host reaches **R2's S3 endpoint** over 443, and at what rate (the ~90-107 Mb/s is egress
  to one outside client, not to Cloudflare).
- **Tiered caching** and a **Host-header override** on the zone's plan (only for (a1)).
- The **manifest's real cost** per poll (B7) - no load at more than one or two viewers has run.
- The **campus path**: whether campus viewers cross the border, and whether CrowdSec reads a hall
  behind one address as a crawl (G14 of [live-production](live-production.md#2-the-gates-each-with-its-evidence)).
- **Two recorders** at once on the bench phones, the encoder's floor below 480p, and a new recorder's
  restart gap (for (b) and (c)).
- **Client isolation** on the school Wi-Fi (for (d)).
- The `nginx:stable-alpine` default `worker_connections` (B4).

## 6. Not changed by any option

The seal format, the key route and its per-viewer authentication, the removal row, the block, the
watch rule, the staff cut and the strike ladder, the chat's seal, `LIVE_ENABLED`. **Every option
moves ciphertext and counts; none moves a key.**

## 7. The decisions owed by the owner

**Answered by the owner on 2026-11-17** ([decisions](../../decisions/owner-decisions-of-2026-11-17.md));
the recommendations of 2026-10-21 are kept in the third column as the record.

| # | Decision | Recommended 2026-10-21 | **Answer, 2026-11-17** |
| --- | --- | --- | --- |
| O-1 | **Cloudflare R2 as the store and the delivery of live segments** - a new processor that sees viewers' IP addresses, the live id and timing | Yes | **No, for now.** The lives stay on the server (principle 4); Cloudflare Stream is refused as well (it reads the cleartext - principle 1 - and bills per viewer-minute). The storage stays S3-generic, so a SELF-HOSTED store remains possible |
| O-2 | **Ask Cloudflare in writing** whether R2 on a custom domain may serve these segments under the CDN clause | Yes | **Moot** (no R2). For the record: the CDN terms ask for a paid service of the Developer Platform (or Images, or Stream) to serve video, as read in [(a)](#a-segments-from-cloudflare-not-from-the-host) from the [Service-Specific Terms](https://www.cloudflare.com/service-specific-terms-application-services/); whether a free R2 bucket qualifies is unresolved |
| O-3 | **Production before stage 2**: open at 24 with "Connexion au direct..." in place of `live complet`, or no public production live until stage 2 | (i) | **(i) is the standing state**: there is no R2 stage to wait for; the cap remains, re-derived from the measured egress (stage 2 of section 3), and a refused viewer meets (e)'s retry, never `live complet` |
| O-4 | **Redis down with no cap**: keep playing, or stop every viewer as today | Keep playing after stage 2 | **Moot**: a cap remains, so Redis down fails closed as today |
| O-5 | **Reverse D2** (bitrate fixed at launch) so the live's single tier steps down mid-live | Not now | **Yes**: the quality step-down (c) is the audience answer, bounded by the encoder floor stage 0 (ii) measures. Measured 2026-11-17: lower is reachable through WebCodecs only; the reconfigure gap is still unmeasured |
| O-6 | **A block or a space change takes effect within one seat lease (30 s)** instead of one poll, for the manifest's cost (F2); a removal stays immediate | Yes | Not asked again; **built 2026-12-31** |
| O-7 | **The blocked-author filter of the chat moves to the client**, so the tail can be shared | Yes | Not asked again, and **not needed so far**: F3's tail shares the segment window and answers an idle poll from the live's counters, so the filter stays on the server (a blocked line is never served to the blocker, and `blocked either way` stays decidable, which a client cannot do). It moves only if a busy chat's measurement asks |

## See also

- [live](live.md) - the plan and the 2026-10-20 uncapped-audience design this page revises on delivery
- [live-production](live-production.md) - the gates, the cap ladder S0-S6, the HELD privacy wording
- [lives](../../services/lives.md) - the server as built: the cache, the cap, the seats
- [realtime-media-feasibility](../../infrastructure/realtime-media-feasibility.md) - every network figure above
- [cloudflare-edge](../../infrastructure/cloudflare-edge.md) - the zone (a2) would add a bucket to
