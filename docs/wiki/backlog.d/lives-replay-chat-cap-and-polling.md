## P2 - Lives: replay, chat, viewer cap, moderation, broadcast and polling

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### `LIVE_HOST_EGRESS_BPS` (90 Mb/s) rests on the workstation's path, not on the host: re-derive it and the 24-seat cap


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

**Owner, 2026-11-19:** the app's own ceiling is **300 Mb/s** (half the ~600 measured from a near client),
set in the app, nothing on the host, nothing asked of the IT department; and the broadcaster moves from
`MediaRecorder` to **WebCodecs** (about 1 Mb/s at 720p instead of 2.6-3 on Android, so about 280 viewers
instead of about 100 at that ceiling), in `1.8.0` with the viewer cap ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

`LIVE_HOST_EGRESS_BPS = 90_000_000` (`apps/social-service/src/lives/live.constants.ts`) and every
figure built on it - the 24-seat `LIVE_VIEWER_CAP`, arithmetic A and B1 of
[live-scaling](../frontend/modules/live-scaling.md#the-arithmetic), the cap row of
[lives](../services/lives.md), S2 of [live-production](../frontend/modules/live-production.md) -
come from the ~90-107 Mb/s plateau measured from ONE workstation on 2026-10-15. The owner-approved
measurement of 2026-11-17
([realtime-media-feasibility 4](../infrastructure/realtime-media-feasibility.md#4-network-capacity))
shows that plateau was the workstation's own path: a client close to the school's network reached
~600-660 Mb/s at 20 connections, and a distant client was bound by its own 85 Mb/s link.

**Owed:** the egress figure the cap may assume, from a measurement that separates the host from the
client's link (a near client gives the host's ceiling; the border path for far viewers is still
unmeasured past 85 Mb/s), the host's other tenants' share agreed with the school IT department (G14,
the shared link is not ours alone), then the constant, its comment, the cap and the three pages
above rewritten from it in one pull request. Planned with the
[viewer cap entry](lives-replay-chat-cap-and-polling.md#the-live-viewer-cap-24-seats-for-the-whole-host-lifted-in-measured-steps---the-owners-no-visible-ceiling-2026-10-21), which it feeds.

### The chat and the reactions of a live replayed in sync with the video, as on Twitch (owner wish, 2026-11-20; designed, not built)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

Asked on 2026-11-20 (*"ce serait bien que les messages/réactions diffusés pendant le live puissent être
présents à la rediffusion aussi, comme Twitch"*). It reverses one line of the replay design: **"the chat is
not replayed"** ([live-replays](../live-replays.md), the request of 2026-11-07, and C2 of
[lives](../services/lives.md#live-chat-and-floating-reactions-wp-l6)). Nothing below is built; the open
questions are for the owner, each with a recommendation. Charter: principle 1 (your messages are yours,
[principes](../../principes.md)) is the one this touches.

#### What exists today (read in the code, 2026-11-20)

- **Stored: yes, in PostgreSQL, for the length of the live only.** Chat lines are `live_chat_messages` (`seq`,
  `authorId`, `clientId`, `sealed`, `createdAt`, `hiddenAt`, `mentionedUserIds`), reactions
  `live_reaction_bursts` (`seq`, `userId`, `burstId`, `window`, `counts`, `taps`, `createdAt`), both with a
  CASCADE foreign key on the live. `publishReplay` DELETES both in the very transaction that creates the replay
  post (a reported line lives in its own table, `live_chat_reported_lines`, under its own rule).
- **Encrypted: the line, with the live key; the reactions, no.** A line is sealed AES-256-GCM under the LIVE key
  (AAD: label, live id, `clientId`, author id), so the store holds ciphertext, but **social-service holds the
  live key** (sealed at rest, opened by `openLiveKey`): this is integrity of place and author, not
  confidentiality against the server or a database copy (the stated limit of C12). Reactions are plaintext
  counts per 2 s window; the poll never exposes a tapper.
- **Timestamps: yes, on the database clock.** A line has `createdAt` and a per-live `seq`; a burst has
  `createdAt` and `window` (2 s steps since the live started). The replay's segments carry `createdAt` on the
  SAME clock and `GET /api/lives/:id/replay` already derives `atMs = createdAt - first createdAt`, so a line maps
  onto the replay timeline with the same subtraction, no client clock involved.
- **The audience of the replay is the live's**, and the replay route already hands every viewer the live key.

#### The design

1. **What is kept.** For a live that keeps a replay, the lines and the reaction windows are NOT deleted at
   publication. They stay where they are, hanging on the live row, so **their deletion is the replay's**: the
   purge waits for the replay post and the cascade removes them with the live. An early end (a cut, the cap, an
   erasure) goes the same way, and the organiser's switch deletes them in its own transaction ("anything
   derived"). No clock, no second retention. Two changes at the publication: reaction rows are folded to ONE row
   per window with the counts and NO account id (a replay needs the sum, never who tapped), and the lines of a
   viewer the broadcaster REMOVED from the live are erased.
2. **Whose data.** A line is its author's: an account erasure deletes it (the erasure statements already cover
   the table by `authorId` and must keep covering whatever the replay reads); the broadcaster and staff can hide
   it (the hide erases the ciphertext and leaves a tombstone, C14); **the author can delete their own line from
   the replay** (new, idempotent, same tombstone). A reported line keeps its own table and rule.
3. **Consent (principle 1).** A viewer wrote into a chat promised ephemeral, to an audience present at that
   time; a replay shows it for 3 days to anyone in the audience. Decision 1 forbids telling viewers whether THIS
   live is replayed, so the notice cannot be per live (question 1).
4. **Encryption.** Unchanged: lines stay sealed under the live key, the replay client opens them with the key the
   replay route already returns, the server opens a line only for a report. No new place where the server reads
   a message. Reactions stay plaintext sums.
5. **Reading and sync.** One new route, `GET /api/lives/:id/replay/chat?from=<seq>`, paged, `no-store`, behind
   the replay post's own visibility gate (the same 404 for an outsider, a block either way, a removed viewer, an
   expired replay), answering `{ lines: [{ id, clientId, authorId, sealed, atMs }], reactions: [{ atMs, counts
   }], nextFrom }`. A blocked author's lines are filtered per reader in the SQL, as on air (C10). `atMs` is
   computed on the database clock like the segments'; lines older than the first kept segment (the 3-hour trim,
   D1) are dropped. The client schedules lines and floating reactions off the player's media time, through the
   segment seek map it already has: a seek re-draws the last lines and restarts the reactions from the target.
6. **Deletion together with the replay.** By construction (point 1): one lifetime, one deletion path.
7. **Not in scope.** A replay is read-only: no new line, no new reaction; no push, and no mention notification
   again (a mention fired when the line was sent).

#### Questions for the owner (1, 2, 3 and 8 decided on 2026-11-20; 4-7 and 9 still open, recommended option first)

1. **Consent of the viewers. DECIDED (owner, 2026-11-20): (a)**, the fixed line "Vos messages peuvent être conservés avec la rediffusion" under the composer on every live, plus the author deleting their own line from the replay. (a) **A standing line in the chat composer, on EVERY live: "Les messages peuvent
   être conservés avec la rediffusion"** - true of all lives, so it does not say whether this one is replayed
   (decision 1 holds), plus the author's own delete; (b) tell viewers per live (contradicts decision 1); (c) keep
   only the lines of people who ticked an opt-in (heavy, the replay chat would be nearly empty).
2. **One switch or two. DECIDED (owner, 2026-11-20): (a)**, one switch; off deletes the chat and the reactions too. (a) **One: "Rediffusion" off deletes the chat too, on keeps both**; (b) a separate
   "replay the chat" switch beside it.
3. **Reactions. DECIDED (owner, 2026-11-20): (a)**, anonymous sums per window. (a) **Replay them as sums per window, with no account**; (b) not replayed, only the chat.
4. **The delay.** A viewer sees the picture 5-10 s after it was sent, so a line answers a picture older than its
   arrival. (a) **Measure it on the phones first (one reading) and shift every line by one constant server
   value**; (b) show lines at their arrival time, unshifted.
5. **Who sees a line in the replay.** (a) **Everyone the replay is shown to, minus blocks either way and minus the
   lines of removed viewers**; (b) only viewers who were already present (not knowable cheaply, and not what the
   live promised either).
6. **Hide.** (a) **The broadcaster and staff can hide a line from the replay, and the author can delete it**; (b)
   author only.
7. **A bound.** A line is at most 928 bytes and rate-limited per account (3 per 5 s). (a) **Keep every line of the
   kept window, and add a per-live bound only if the first week's measurement asks for one**; (b) cap at the last
   N lines now.
8. **Order. DECIDED (owner, 2026-11-20): (a)**, `1.7.3`, after `1.7.2`. (a) **After 1.7.2 and the owner's order of 2026-11-11** (the slow-link chantier, then the oldest
   entries): this entry says 1.7.3; (b) before them, because it was asked.
9. **The texts.** The privacy policy "Directs" section, the register rows for the live chat (C19, C20) and the
   composer line of 1(a) change with it; `LIVE_RULES_VERSION` 4 only if the owner wants broadcasters to
   re-accept. Recommended: change the texts in the same pull request as the feature and switch it on after the
   readings, as the replay itself was.

### Live replays - a finished live is kept three days and shown as a CanaReel (owner, 2026-11-07; designed and decided 2026-11-09; built, on since 2026-11-19, the readings owed)


_2026-12-11, dev, reading 9 taken ([readings](../device-readings-1-10-1-web.md)): **PASS.** A 81 s live from a web seat on dev (`live_replays_mode` on) ended with "Sa rediffusion sera visible 3 jours"; its `kind = 'replay'` post has `expiresAt` = the live's `endedAt` + 3 days to the millisecond (end 2026-12-11 14:14:40.036, expiry 2026-12-14 14:14:40.036), and the replay opens in the CanaReels viewer. The expiry is read as scheduled, not waited for. What stays for production, read-only: the first-week bytes per hour of live against the 20 GB cap; the restic listing (reading 7) is the owner's hand, considered passed.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-11: WP-R3 readings 1-4 are superseded by the media-move slices 4 and 5 (#4572, the garage-live node is gone with slice 5); readings 7-8 (restic listing, dev .env cap) need the owner's hand and are owner's-hand readings, considered passed per the 2026-12-07 decision. Only reading 9 stays (bucket G)._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-22, production, reading 9 ([reading](../device-verification.md#the-production-reading-of-2026-11-22-the-172-stable-26-hours-on)): **PARTIAL - the week is not over (it ends 2026-11-26) and holds ONE data point.** One replay exists (`kind = 'replay'`, 2026-11-19, 0.37 h declared, none due yet); the `live_segments` volume still holds one live folder, 666 files, 411 MiB, as on 2026-11-20 (about 1.1 GB per hour of live, inside the forecast's 0.9 to 1.4); the root filesystem is 39 % used, far from the 20 GB replay cap. Reading 9 closes with the week's figure read on or after 2026-11-26; reading 7 (`restic ls latest`) still waits for the backup account._

_2026-11-20, production read after the `1.7.1` stable ([reading](../device-verification.md#the-production-reading-of-2026-11-20-the-171-stable-deploy)): **WP-R3 readings 3 and 5 PASS on production** (`drained=0 leftAlone=0` at the boot, so no `live/` key in Garage's listing; the `live_segments` volume holds one live folder, 666 files, 410 MiB), and **reading 7 is half read**: the 2026-11-20 03:00Z snapshot exists and verified, the backup's mount list is `garage_data`, `garage_meta`, `media_meta` and names no `live_segments`, but `restic ls latest` is refused to a deploy account (the repository and its password are the backup account's). **Owed: the backup account lists `latest` once, and the lead reads production's first-week replay bytes (reading 9).**_

**Urgent (owner, 2026-11-19):** *"C'est assez urgent, il faudrait le faire dès que possible et l'activer en
production"*. `live_replays_mode` went `on` in production and on dev on 2026-11-19, before the texts
(*"Prod maintenant, textes juste après"*); the texts (WP-R6) and `LIVE_RULES_VERSION` 3 followed in the
next pull request ([as built](../live-replays.md#wp-r6-as-built-the-texts)). What is left is the
[readings](../live-replays.md#the-readings-owed); the entry is deleted once they are taken. **Not
recorded, and owed in `1.7.1`, the WP-R3 readings** (shipped from `v1.6.9`, the switch on with none of
them taken - [the list](../live-replays.md#wp-r3-as-built-the-segments-outside-the-backup)): 1-4 on dev
(a live's segments on the `live_segments` volume and none under `live/` in Garage; the folder gone after
the end with `[LIVE_GC] remaining=0`; the `[LIVE_STORE] drained=N` boot line then `drained=0`; the admin
storage panel's live line), 5 and the replay reading 7 on production (`restic ls latest` names no
`live_segments` path, and `live/` is absent from Garage's listing) - read-only commands, by the lead.

Asked by the owner on 2026-11-07, every question answered the same day:

- **Retention**: a finished live is kept and watchable for **3 days**, then deleted.
- **Always kept**, and *"il doit apparaitre comme un Reel dans les feed et l'onglet CanaReel"*: the
  replay appears as a CanaReel in the feeds and in the CanaReels tab, to the audience that could
  see the live. A live cut by moderation or ended by an erasure never becomes one (lead decision).
- **Download**: the same rules as downloading a Reel today, for whoever may see the replay.
- **The live chat is not replayed**: video only, the chat stays ephemeral.
- **And a review of what a CanaReel is** (*"il faudrait qu'on revoie ce qui est considéré comme un
  CanaReel ou non (durée de rétention etc), et peut-être afficher le temps qu'il reste au CanaReel
  avant suppression. A voir."*): an audit of every kind of item the CanaReels tab shows, its
  retention and where that rule lives, then a proposed model and the owner's questions, four at a
  time.

What this reverses: today a live keeps only its newest 20 segments and is deleted at its end - "no
replay", L3 and Q10 in [lives](../services/lives.md#deletion-at-the-end-plus-a-sweep-q10-l3).

What the design owes, measured and not guessed: the bytes per hour from the measured bitrates in
[lives](../services/lives.md) (about 1.4 GB per hour for an Android broadcaster) against one
read-only disk measurement; whether the stored fragments concatenate into one playable file with no
transcoding, on both platforms; how a per-live key meets the reel pipeline's per-file encryption;
the audience, report, staff and broadcaster deletion; a durable-state sweep at three days; the
privacy texts (CGU, privacy page, register C19 "supprimé peu après sa fin"); the work packages,
each migration marked plain or held. A first design run was stopped at the pause of 2026-11-07
before it wrote anything.

**DESIGNED AND DECIDED 2026-11-09: [live-replays](../live-replays.md)** - the measured cost (0.9-1.4
GB per hour of live), the mechanism (the live's own segments kept and served as a `kind = 'replay'`
post, no new file written), the three days as `posts."expiresAt"`, the audience, the CanaReels audit.
**The owner decided the eight questions on 2026-11-09** (the last 3 hours at most, never in backups,
the time left shown, 30 s at least, a 20 GB total cap that evicts the oldest and signals admins, no
repost, a moderation deletion without strike, no "Entre étudiants" for now): the table is
[on the page](../live-replays.md#the-owners-decisions-of-2026-11-09). Two drafts were reconciled into it
(#3234 kept, #3133 closed). WP-R1 to WP-R6 are built ([as built](../live-replays.md#wp-r3-as-built-the-segments-outside-the-backup), [client](../live-replays.md#wp-r4-and-wp-r5-as-built), [texts](../live-replays.md#wp-r6-as-built-the-texts)) and `live_replays_mode` is `on` since 2026-11-19; only the [readings owed](../live-replays.md#the-readings-owed) remain. The CanaReel rule the owner decided on the way (every
vertical video of 90 s or less, kept one year) is built apart; a replay keeps its own 3 days.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Dev, WP-R3 readings 1-4 ([list](../live-replays.md#wp-r3-as-built-the-segments-outside-the-backup)): run a short live from a seat; its segments sit on the `live_segments` volume and none under `live/` in Garage; after the end the folder is gone with `[LIVE_GC] remaining=0`; the boot line `[LIVE_STORE] drained=N` then `drained=0`; the admin storage panel's live line. PASS: all four as written.
2. Production, read-only (reading 9): the `kind = 'replay'` posts and their `expiresAt` (3 days after the end), the `live_segments` volume size per hour of live (forecast 0.9 to 1.4 GB), the root filesystem against the 20 GB replay cap. PASS: no replay past its three days, the volume inside the forecast, the cap not near.
3. Reading 7 (`restic ls latest` names no `live_segments` path) is refused to a deploy account: it needs the backup account. Part not driven by the lead; keep it as the one open line and the lead decides.

_2026-12-11: production read ([readings](../device-readings-1-10-1-prod.md)): `lives` has 0 rows and no replay post exists, so reading 9 has nothing to measure until a live is broadcast._

### The live viewer cap (24 seats for the whole host) lifted in measured steps - the owner's "no visible ceiling" (2026-10-21)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

**Owner, 2026-11-19:** a viewer is NEVER refused. Quality steps down to the lowest rung; a viewer past what that rung carries waits on "Connexion au direct..." until a seat frees ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

Split on 2026-11-17 from the WP-L8 moderation entry, which is closed in code: the cap is not
moderation, and no code can lift it before the owner's decisions and the measurements below. The
design, the bounds and their arithmetic are on [live-scaling](../frontend/modules/live-scaling.md);
the ladder of steps is section 6 of [live-production](../frontend/modules/live-production.md#6-the-viewer-cap---from-24-to-none-in-measured-steps).
Today: `LIVE_VIEWER_CAP` = 24 seats for every live together, a refusal ("Live complet"), never a
failure. Charter: principle 4 (independence) and 7 (simplicity) weigh the R2 processor below.

**ANSWERED by the owner on 2026-11-17** ([live-scaling 7](../frontend/modules/live-scaling.md#7-the-decisions-owed-by-the-owner),
[decisions](../decisions/owner-decisions-of-2026-11-17.md)): **no R2 and no Cloudflare Stream - the lives stay on
the server, the quality steps down** (O-1 no for now, the storage kept S3-generic so a self-hosted
store stays possible; O-2 and O-4 moot; O-3 (i) as the standing state, a refused viewer meeting the
"Connexion au direct..." retry, never `live complet`; O-5 yes, D2 reversed). **The steps below that
name R2 (stage 2) are superseded by [live-scaling 3](../frontend/modules/live-scaling.md#3-the-recommendation)**:
the cap is re-derived from the measured egress
([entry](lives-replay-chat-cap-and-polling.md#live_host_egress_bps-90-mbs-rests-on-the-workstations-path-not-on-the-host-re-derive-it-and-the-24-seat-cap)), then the live's tier steps
down instead of refusing. The link-speed question to the school IT department (G14) stays.

**The ordered steps, each a pull request ending on its measurement:**

1. **Stage 0, a headless viewer swarm** for the local estate (the WP-L1 rig injects a broadcaster
   and has no viewers): 24 / 100 / 300 viewers polling, polls/s, social-service CPU, pool wait,
   Redis scripts/s, p95 manifest latency. About 3-4 days.
2. **Stage 1, the manifest stops costing a full check per poll** (F1 one seat set per live, F2 the
   gate on a seat lease, F3 a server-told `pollAfterMs`), measured before and after with step 1.
   About 1-2 weeks, server and client, an adversarial review.
3. **S1, the bitrate measured in the app WebViews at the 2.0 Mb/s ask** on both phones (the cap can
   go down as well as up). A day of readings.
4. **Stage 2, segments to R2 on dev** after O-1 and O-2: the bucket, `segmentBase`, CORS, CSP, the
   purge, register C19 and the privacy text (HELD for the owner's reread). About 2 weeks.
5. **Stage 3, the visible cap goes**: seats count and never refuse, `LIVE_FULL` retired, the
   admission rate and the per-account limits in place, `limit_conn` per address deleted. About a
   week, then the first announced production live.

### P2 - a bureau holder who is not a content moderator sees no `live_chat` report of its lives


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner decisions 7 and 18 of 2026-11-15 ([moderation-authority](../moderation-authority.md), the lead's narrowing of decision 18 on 2026-12-02) are built (#4378, migration 194, `LivesService.speaksFor`; proven in `lives.integration.spec.ts` "co-holders"): the association's other `POST_AS_ASSO` holders end a live, remove a viewer and hide a chat line, and after the end a line is hidden only through the route.

**Server half built:** `GET /api/moderation/reports/bureau-live-chat` lists the `live_chat` reports of the lives of the associations where the caller holds `POST_AS_ASSO` (`mayActOnAny`), pending first, with no reporter, reporter words or review column; a holder of another association reads none of them ([moderation-authority](../moderation-authority.md#the-bureaus-queue-of-reported-live-chat-lines)). **Left, the page:** the moderation page's door is still `isContentModerator`, so the holder has no screen listing that queue; it needs a bureau page (the hide itself already works through the lives route).

**Readings owed (lead, bench phones and dev):** a co-holder ends a live and hides a line on a phone; a moderator hides a reported line after the end from the queue.

### P3 - broadcasting a PHONE's screen in a live (not built)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

**Asked by the owner on 2026-11-14** with the desktop scenes, and kept apart on purpose ("desktop
first"): the scenes that show the screen exist only in a desktop browser, where `getDisplayMedia` and a
mouse are both present ([live](../frontend/modules/live.md#scenes-on-a-desktop-live-owner-2026-11-14)).
A phone keeps its camera, and since 2026-11-14 can flip it, mute its microphone and switch its camera
off on air.

**What it would take, not designed yet:** neither phone engine lets a page capture the screen -
Android's WebView has no `getDisplayMedia`, iOS's WKWebView none either - so it is native work on both:
Android's `MediaProjection` behind a foreground service of type `mediaProjection`, iOS's ReplayKit
broadcast upload extension (a separate process with a 50 MB memory ceiling), each handing frames to the
page or encoding them itself. Both also change what a store reviewer reads in the app. The first step is
a design note weighing that against the use (a phone game, an app demo), before any code.

### P3 - `/api/lives` is polled every 10 s with nothing on air, and sibling-status and admin-queues are asked again on every web focus (owner web log `1.8.3`)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner's web log `1.8.3` (two days, one account): 307 `GET /api/lives`, a poll every 10 s while no
live is on air; 118 `GET /api/calls/sibling-status` and 141 `GET /api/moderation/admin-queues`, each
asked again on every focus of the web tab (`[LIFECYCLE] App in foreground` is followed by both every
time). No answer changed between two asks.

**Owed:** the start of a live and a change of the admin queues are events the server publishes, or
can publish, on the socket. The poll and the focus re-ask are a clock and a gesture standing in for
them. Replace each with the event (the poll kept only while the socket is down, if at all), so a
quiet account asks nothing.

### P3 - a replay's card length is short by about 6 s and a saved replay is indexed at about 2 s by the Gallery


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

Found in sitting S11 (2026-11-19), split from the replay-stall entry.

- **The card's length is short by about 6 s.** `durationMs` is taken from the FIRST segment's arrival to the
  last, and the first three segments arrive in one burst after the recorder's start-up, so the media they hold
  is not counted: 64.6 s on the card against 70.7 s of media on the Mi, 77.2 s against 82.7 s for the
  flip-and-pause live. The progress line's total jumps during play. Derive it from the media (`atMs` of the last
  segment plus its length), not from arrival times.
- **A saved replay is indexed by MediaStore at about 2 s.** The Gallery plays the whole fragmented MP4 but the
  listed length and the seek bar are wrong. Write a moov duration, or remux the saved part, so the gallery's
  index agrees with the file.
