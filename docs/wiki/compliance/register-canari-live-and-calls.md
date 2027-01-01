# Register of processing - Canari: live broadcasts, their moderation, calls (C19, C20, C21)

Part of the [Art. 30 register](register-of-processing.md). Data subjects: members. **Lives are watched
and made by students, the youngest 16, not by "adults"; the Apple age rating is 13+ (owner).**

## C19 - Live broadcasts

Compiled into every build; the server's `LIVE_ENABLED` is open on both estates and
`platform_config.lives_mode` holds it at runtime ([live-production](../frontend/modules/live-production.md)).
The `/legal/privacy` paragraphs and the terms' lives paragraph (`/legal/cgu#directs`) are the public
face. Basis 6.1.b. Source: [lives](../services/lives.md).

**Purpose.** Let a member broadcast live video to the network; keep a live of at least 30 s as a REPLAY
post (3 days by default, to the live's own audience, always on, [live-replays](../live-replays.md));
tell the audience it started with ONE push per live through C7, carrying the broadcaster's display name
(or the association's), the live id, the association id for an association's live, as icon the
broadcaster's user id (a face) or the association's logo media id, and as text the live's TITLE when it
has one. The push goes to: an association's live, every member its rules or membership reach; a member's
live, their accepted followers ([engagement](../engagement.md)). An archived association cannot go live
and has at most one live announced per 6 hours. Minus blocks, removed viewers, a reader whose bell on that
account is `none` (C7) and whoever the live is not visible to (spaces, as for a post; an ACCEPTED
follower sees a member's live whatever their space and its card shows on every feed tab).

**Who reads what.**

- A signed-in member the live is visible to (the rule of a post by the same broadcaster or association:
  a shared space, an ACCEPTED follow, or the association's reach: member, its rules, a nominative read
  grant) reads an open live's key and manifest, except accounts the broadcaster removed and either side
  of a block. The feed's list of open lives serves that same audience WITHOUT taking a seat: title,
  viewer count, newest preview image and, with that image only, the derived preview key, never the live
  key.
- The same members read the chat, each message with its author's account id, minus messages and taps of
  an account blocked either way. The broadcaster and staff (a platform admin, or a BDE member holding
  the moderation right) may hide a message. **A named reader** (grant) sees an association's live only
  through the grant: they watch and send floating reactions but are served no chat line and may write or
  report none (C5).
- **The NUMBER of seats a live holds, never which accounts, is shown to its broadcaster and to every
  member watching it**, EXACT (owner, [lives](../services/lives-viewers.md#the-viewer-count)); a blocked
  account is counted (a block hides neither from the count, as it does not hide presence, C18); it is
  counted from the seats in Redis and adds no data or retention.
- **Arrival lines**: a viewer's FIRST arrival is noted once (account id in Redis,
  `live:{<id>}:arrived` / `:arrivals`, deleted at the live's purge, expiring after 6 h without a take)
  and shown as "X a rejoint" to the other viewers and the broadcaster, at most three names per poll, the
  rest folded into a count, minus an account blocked either way and a removed viewer, and never for a
  reader the chat is withheld from ([lives](../services/lives-viewers.md#arrival-lines)). The policy and
  terms say so, and that no feature lists who is watching at a given moment.
- A live cannot be reposted, so a repost never widens its audience.

**Data.**

- `lives`: broadcaster, association spoken for, **the live KEY stored ENCRYPTED at rest under a server
  secret** (migration 110; served to every member who may watch, as a post's CEK), start, last segment
  time, end and reason, when its start was pushed, its optional TITLE (plain text the server reads, at
  most 80 characters), the name and time of its current PREVIEW IMAGE, the name of the PREVIOUS one
  (`posterPreviousName`, migration 141) and of one being stored. `associations."lastLiveAnnouncedAt"`
  (no person; the one-announcement-per-6-hours limit). `live_removed_viewers` (accounts the broadcaster
  removed). `live_segments` (random name, size, SHA-256 of each sealed segment), the bytes stored and the
  segment being stored. `live_starts` (account, time of each start, for the 6-per-hour limit).
- The chat: `live_chat_messages` (author, client idempotence id, the message as CIPHERTEXT under the live
  key - the server holds that key, as for segments -, time, when it was hidden, which erases the
  ciphertext) and `live_reaction_bursts` (tapping account, reaction kinds and counts, the 2 s window).
- The segments and the PREVIEW IMAGE (one still frame sent about every 16 s, each replacing the last, the
  previous kept until the replacement after the next) in the media store, ciphertext under the live key
  (the image under a key DERIVED from it that opens that image only), and in Canari's nginx cache until
  two minutes after the last fetch. A viewer's SEAT (live id, account id, time of last poll) in Redis,
  counted against the host's viewer cap.
- **The replay**: `lives."keepsReplay"` (fixed at the start from the organiser's switch),
  `lives."replayPostedAt"` (published once, never twice), `posts."liveId"`, `live_replay_cap_evictions`
  (live id, bytes freed, total, cap, time; no person). `GET /api/lives/:id/replay` hands the key and
  segment list to the replay post's own audience (the live's, minus blocks and removed viewers), with no
  seat; `?moderation=true` is the MODERATION READ for whoever moderates the post (a platform admin, a BDE
  moderator in scope), logged.
- **Logs** (C13): social-service `[LIVE]` lines name a live by id and an account by the first 8
  characters of its id; `[LIVE_REPLAY] ... MODERATION READ by <8 characters>` names a moderating reader;
  nginx logs the IP of every segment and manifest read.

**Retention.**

- **A replay** (a live whose organiser switched "Rediffusion" off has none): a live of at least 30 s
  that was not cut and whose broadcaster was not erased becomes a `kind = 'replay'` post - at most its
  last 3 hours of segments, its key, last preview image and title - shown to the live's own audience (no
  repost, no "Entre étudiants", no push, removed viewers excluded), with the time left, downloadable as a
  reel, for the admin setting `retention_live_replay_days` read at PUBLICATION and counted from the live's
  end (3 days by default; `posts."expiresAt"`, deleted by the hourly worker, the segments by the next live
  sweep), or earlier: deleted by its author, the association or staff (a staff deletion carries no
  strike), a cut of the live, an erasure, or the 20 GB total cap evicting the oldest.
- Reaction taps are deleted at publication. **Chat lines in a replay**: while `LIVE_REPLAY_CHAT_ENABLED`
  is off the chat is deleted at publication. When on (owner, migration 238) the lines SENT WHILE THE
  NOTICE IS SHOWN are KEPT with the replay: consent is recorded PER LINE at the send
  (`live_chat_messages."replayConsent"`: the switch on AND the client says it drew the notice,
  `replayNotice`), never inferred at publication, so a line written before the flip, by an older client or
  by a viewer who loaded the live before it is deleted. `"replayPostId"` hangs each line on the replay
  post `ON DELETE CASCADE` (the replay's own 3 days, never longer, whatever deletes the post), with
  `"atMs"` its place on the time line; a line stays CIPHERTEXT under the live key; lines with no consent,
  hidden lines, lines before the first picture and a removed viewer's lines are deleted at publication;
  mention addressees are emptied; the author deletes their own line at any time; a blocked author's lines
  are left out for the blocker; an erasure deletes the account's lines. Every composer says so under the
  box: "Tes messages sont conservés avec la rediffusion".
- The live row (title, broadcaster, association, times, `keepsReplay`, `replayPostedAt`) and
  `live_removed_viewers` stay until the replay goes; `live_replay_cap_evictions` rows 30 days.
- **A live without a replay**: a running live keeps only its newest 20 segments (its last 3 hours when it
  will keep a replay), the server deleting those behind the window, so storage is bounded whatever the
  duration ([lives](../services/lives.md#ingest-and-the-end-are-the-rows-state)). A seat goes when the
  viewer leaves or 30 s after its last poll; a cached segment two minutes after its last fetch (nginx
  `inactive=2m`; the viewer's cache `private, max-age=120`); a preview image when the replacement AFTER
  the next one confirms (about 32 s). At its end (by the broadcaster; after 60 s without a segment; a
  staff cut; an account erasure) the segments, preview image and rows are deleted: **at once after a cut;
  after an erasure by the next 30-second sweep (the erasure ends the live, `account-erasure.ts`); after
  any other end once no viewer holds a seat**, so at most the 30 s lease plus one sweep
  ([lives](../services/lives.md#deletion)); a failed purge is retried by the next sweep. An ACCOUNT
  ERASURE ends the broadcaster's lives and anonymises them in the same statement, the sweep then deleting
  them; a removal naming the account is deleted; `live_starts` rows one hour after the start and at
  erasure; a segment folder with no live row is deleted by the next sweep.
- Chat and taps go WITH the live (or at publication, or with the replay post); a hidden message's
  ciphertext at once; an erasure deletes the account's messages and taps on every live.
- **Backups**: database backups may hold the rows of a live or replay post that crossed a nightly dump,
  for the dumps' 14 days (`BACKUP_RETENTION_DAYS`): a deleted replay's POST row (title, author, length,
  comments) stays until its dumps rotate out, never its images or sound. **The images and sound of a
  replay (segments, preview images) are in no backup** (the `live_segments` volume no backup reads,
  deliberate, [live-replays](../live-replays.md#why-the-backup-decided-the-shape-d2)); only their
  metadata rows follow the dump.

## C20 - Moderation of live broadcasts

Basis 6.1.f (reports, cuts); 6.1.b (the rules acceptance, a condition of using the feature). Opened with
C19; text in `/legal/privacy` and `/legal/cgu#directs`. Source: [lives](../services/lives-moderation.md).

**Purpose.** Enforce the terms on a live: a member reports it or one of its chat lines, staff cut it, a
repeat broadcaster is suspended then withdrawn, a member accepts the first-live rules before
broadcasting.

**Data.**

- `content_reports` with `contentType = 'live'` (as C12; the broadcaster set by the SERVER from the live
  row) and `'live_chat'` (naming the message; its author set by the SERVER).
- `live_chat_reported_lines`: **the PLAINTEXT of a reported chat line**, which the reporter's client
  hands over and the server CHECKS against the encrypted line with the live key before keeping it (the
  key itself is not kept) - **a text the server could not read before it was reported** - with the live
  id, message id and sequence, author, client id, time, time kept, the live's association and
  broadcaster (copied at report time, migration 194, so the line keeps its regulator - the BDE in scope,
  the association's bureau - after the live is purged), the SHA-256 of the encrypted line and three
  server signatures (HMAC-SHA256 under `LIVE_REPORT_SIGNING_KEY`: the content, the report with its
  author, the report with its reporter).
- `live_cuts` (live id, broadcaster, association spoken for, the staff member who cut, the reason CODE,
  an optional staff note never shown to the broadcaster, the live's start and the cut's time) and the
  cut's STRIKE. **The strike ladder reads it: every cut from the 2nd on record within 90 days suspends
  broadcasting for 30 days from that cut (`live-strikes.ts`); from the 3rd staff may withdraw the
  right.** A cut may target an open live or an ended one while its row is kept (up to its replay's end)
  and deletes the replay; a FIRST cut of an already-ended live is not notified; a cut of a live in an
  association's name counts against the PERSON who broadcast. **The suspension is applied by a rule, not
  a person: every cut is a person's decision and no count of reports cuts a live** (the policy says so in
  section 2; whether that settles Art. 22 is on
  [live-production](../frontend/modules/live-production.md#5-the-privacy-policy-and-the-terms---written-2026-10-29-owed-the-owners-reread)).
- A staff deletion of a REPLAY post (reported as a post, C12) is not a cut: no `live_cuts` row, no strike
  (D7). A muted account (C12) can neither start a live nor write or react in a chat (`403 LIVE_MUTED`).
- `live_broadcast_withdrawals` (account, the staff member, reason code, optional staff note, time;
  lifted by deleting the row); `live_rules_acceptances` (account, rules version, time); the
  broadcaster's notices (`post_notifications`, types `live_cut`, `live_suspended`, `live_withdrawn`,
  text the reason code, no actor).
- **Who reads what**: reports, kept chat lines, cuts and withdrawals, the content moderators
  (`isContentModerator`: platform admins, BDE members holding `MODERATE`); the acceptance and one's own
  standing (cuts on record, suspension end, withdrawal), the account itself.

**Retention.** Reports as C12 (handled ones 90 days after handling, which a cut does by marking them
reviewed); a cut **90 days** after it was made (the admin setting `retentionLiveCutDays`, 90 by default and never below 90, stamped at the cut; the 30-second live sweep),
which is also the ladder's memory; a withdrawal until staff lift it or the account is erased; a REPORTED
chat line until its report is handled and **never more than 90 days** after it was kept
(`LIVE_CHAT_REPORT_MAX_KEEP_MS`), erased by the live sweep and with its report if deleted
([lives](../services/lives-moderation.md#a-reported-chat-line)); an acceptance for the life of the
account; the notices as C14.

**Account erasure.** The cuts OF the account, its withdrawal and its acceptance are deleted; a cut or
withdrawal it MADE as a moderator is anonymised (the decision stays); reports as C12; the broadcaster id
copied onto a reported line of its live is anonymised; **a reported chat line it WROTE is NOT deleted:
its author is anonymised and the line stays until the report is handled or the 90 days end (user)**, so
a report filed before an erasure can still be judged, the same stance as a report about the account.

## C21 - Audio and video calls

Compiled into every build; opened by the server's `platform_config.calls_mode`: `audio`, and video only
at `audio_video`, which the owner sets after the video readings
([calls](../frontend/modules/calls-production-rollout.md#turning-video-on-in-production)).
Source: [calls](../frontend/modules/calls.md), `apps/chat-delivery-service/src/services/calls.service.ts`.

**Purpose.** A 1:1 call between two members of a conversation, members aged 15 to 17 included (policy
section 9).

**Data.**

- Media (sound and, in video, the picture) is end-to-end encrypted: one key per direction exported from
  the conversation's MLS group. For video, the VP8 payload header stays outside the E2E layer (3 bytes
  on every frame, plus 7 on a key frame: tag, size and scaling bits, never a pixel), bound to it as
  authenticated data and still inside the DTLS-SRTP transport encryption between the two devices.
- **The camera** is opened only inside a call (a video call placed or accepted, or turned on during a
  call) and stopped when the member turns it off, when the call ends, and while the app is in the
  background (reopened on return if it was on; read from page visibility on web and iOS and from the
  activity's own foreground signal on Android, whose WebView never reports a background). **Nothing
  records the sound or picture**, on the server or the device.
- **In clear on the server**: the room binding (`call:room:<id>`: group, caller; the answer deadline in
  its own key), call presence (user, device, call, group), the ring fan-out, whether the ring asks for
  video (`hasVideo`, read to apply `calls_mode` and passed on in the push, never stored), and a monthly
  TURN counter of METERED EGRESS in bytes only (`turn:metered:days:<month>`, no user, no call id).
- **The signalling server (`call-service`) relays both devices' ICE candidates, so it sees their IP
  addresses.**
- **Logs** (chat-delivery at the kept level, per C13): `[call]` invite, join-token and `[ring]` lines
  and refusals with the user id (a video ring refused under `audio` is logged as such); call-service
  logs the socket upgrade and session start and end; no ICE candidate, SDP or address is logged;
  **nginx logs the device IP of every `/api/calls` request** (C13).
- **Push**: FCM `call_ring` data to every token of the members who accept calls in that conversation,
  ids only on both platforms (conversation, call and caller ids and `hasVideo` in clear, never a name:
  the phone names the caller itself from its own `display_names.json`; pinned in
  `calls.service.spec.ts`); the native ring is compiled in on both platforms
  (`CALLS_NATIVE_RING_COMPILED`); **iPhones show the generic `Appel entrant` alert, without any name**;
  `call_ring_end` goes to every member device with the call id and reason only.
- **Each party learns the other's public IP, but only after the callee answers**
  (`iceTransportPolicy: 'all'`, direct first): an unanswered call sends the IP to neither the caller nor
  Cloudflare. **Cloudflare sees every ANSWERED call**: each device then contacts its STUN/TURN servers,
  so Cloudflare sees its IP and the call time; a RELAYED call also shows it the other device's IP, the
  duration and the volume (larger for video), never the sound or picture. No account identifier goes to
  Cloudflare (the credential request carries a TTL only).
- The in-app log a member may export carries one `[CALL_REPORT]` line every 10 s of a call, on every
  build: room id, timings, candidate TYPES, rates, codec names and frame counts, and for video picture
  size, frame rate, key frames and freezes - no address, SDP, credential or image.

**Basis.** 6.1.b for the call. **Balancing test for the direct path (6.1.f, documented)**: purpose =
latency, and a host that cannot carry the media; risk = the peer learns the IP address; mitigations =
only after the callee answers, only between members of a conversation who accept calls, never across a
block, relay used when direct fails.

**Retention.** Room binding 60 s ring + 4 h from initiate; presence 2 h, **deleted at hang-up**; metered
egress counter 70 days; logs per C13; **none of it is touched by account erasure** (it expires by itself,
[account-erasure](../account-erasure.md)); the call's system lines live inside the E2E conversation (C3).
Early effect of the calls text, judged NOT a substantial change: see
[the register](register-of-processing.md#calls-the-early-effect-decision).
