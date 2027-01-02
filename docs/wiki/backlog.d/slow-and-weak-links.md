## P2 - Slow connections: open the app from local data first, upload resilience, captive portals

target: 1.12.6

### P2 - sending several photos or videos is slow on a bad network, and the send stops when the app goes to the background

The server is not the cost (110 `POST /api/media/upload` at 0.08 s on average); the time is the client's uplink and the encoding and encryption before it. Nothing lets a send outlive the webview. Owner's answers (2026-11-06): publish closes the composer at once with a progress line and a Retry; backgrounding resumes automatically (no native code in step 1); files go one by one in resumable parts; measure before changing any quality.

**Built:** the durable publish queue (composer closed at once, one file at a time through media-service's resumable sessions, client-minted post id as idempotency key, Pause and Delete; [posts](../frontend/modules/posts.md#the-background-publish-queue)); the edit and the comment on the same queue (2026-12-06, [posts](../frontend/modules/posts.md#the-other-composers-on-the-same-queue)); the CanaReels publish. Chat media do NOT join it: they have their own resumable path in the outbox, built since 2026-11-16 above one request body ([offline-and-weak-network 13.9](../frontend/offline-and-weak-network.md#139-a-queued-file-over-one-request-body-resumes-and-its-figure-never-goes-back-2026-11-16), [decision](../decisions/2026-12-17/chat-media-resume-threshold-stays-one-request-body.md)).

**Weak-link amplifiers removed (2026-12-23, iOS 1.12.1 log):** a head-silent pending stall no longer halves the page; concurrent roster loads of one group share one run (`rosterLoadFlight.ts`) instead of logging the same transport failure 6-12 times; the chat pane's leave test reads a null `from` through one helper (`leavesPath.ts`).

**A captive portal on an upload (2026-12-25):** a part, a chunk or an init answered `200 text/html` is no longer counted as stored; it is `NotFromApiError`, a transport failure, the session kept and the part re-sent ([media-streaming-upload](../services/media-streaming-upload.md#a-2xx-that-is-not-the-api-stored-nothing-captive-portal-2026-12-25)).

**Left:**

1. **Send while the app is AWAY: built on Android and iOS (2027-01-02), nothing read on a phone** ([contract](../services/media-streaming-upload.md#the-hand-off-to-the-phone-when-the-app-is-left-2027-01-02-reversible)). Only the file in flight is handed off; files queued behind it wait for the app until the readings pass (lead, 2027-01-02). iPhone reading: send a file of several parts on a throttled cellular link, leave the app (do not swipe it away), reopen after a few minutes: `[UPLOAD-AWAY]` in the syslog shows parts answered 200 while away, only the missing parts are re-sent, and the file appears once; note whether the system delayed the tasks.
2. **The feed thumbnail (WP-W7)**, the one reduction left: it waits for a measurement of what a feed screen weighs now that a photo is ~150-250 KB. The photo setting stays at 1600 px / 0.85 (owner, 2026-12-28, [decision](../decisions/2026-12-29/slow-links-closures-photo-size-c4-video-rendition.md)).
3. **Readings** (Mi 9T and iPhone 12 on a weak link, app backgrounded mid-send and brought back): the production rate of `[POST-CREATE] post <id> sent again` and `[COMMENT-CREATE] comment <id> sent again` and of `410` on a comment; an edit that adds media (banner "Modifications en attente", second edit refused while the first is queued, delete mid-upload leaves the post untouched); a comment with a picture appears once, Delete in the banner leaves none; on an estate without `queuedWrites` the direct way still works (logged `queuedWrites not served`).
4. **The stall detector after a reload on a throttled link** (decided 2026-12-24, reversible): the 45 s bound STAYS. It bounds silence, never transfer; the loss of a stall is one part of at most 1 MiB (resume is part-level) and the retry healed. What was missing is evidence: the stall now carries `movedBytes` and the log says `after N of M`, so the next reading tells a link that died mid-part from one starved before its first byte. Raise the bound only if that line shows parts stalling after moving bytes on a link that was still alive (a reading owed on the next throttled-reload run, in prose here, no separate entry).
5. **Reading: an upload behind a real captive portal** (phone on a hotspot whose login is not accepted, send a 3 MB photo in a chat and a post): the log must show `part N answered 200 by something in front of the API - not held` and `attempt ended (NotFromApiError, no answer)`, the row stays queued, and after the login is accepted the same session resumes (`resumed: the server holds K/N part(s)`), never `completed` with a part missing. Needs a shaped link, not buildable as a test beyond the fake server above.

### P2 - the slow-link chantier: no screen waits for the network to draw (owner, 2026-11-10; starts right after 1.6.10)

Goal: on a slow link no screen waits for the network to draw; every screen renders from local state first, then revalidates ([local-first-ui](../frontend/local-first-ui.md)). The owner: *"a slow connection is common and a real plague"*; the chantier is carried to the end. Method: measure each screen on a simulated slow link before and after ([audit method](../frontend/weak-network-audit-2026-11-10.md#1-method-and-what-it-cannot-see)); the number that closes a screen is its first paint with the network answering nothing.

**Built since:** gaps 1, 2, 3, 4, 5 and the video hold of gap 6 ([local-first-ui](../frontend/local-first-ui.md), [audit](../frontend/weak-network-audit-2026-11-10.md), [video-player](../frontend/modules/video-player.md#a-link-slower-than-the-video-one-honest-load-2026-11-11)); a salon attachment over 8 MiB resumes and a salon poll created offline is queued ([offline-and-weak-network](../frontend/offline-and-weak-network.md#a-salon-attachment-over-one-request-body-resumes-2026-12-07)).

**Left:**

1. **Readings** on the Mi 9T / iPhone and DevTools-throttled dev: first paint with the network answering nothing for the feed, the bell and profiles; the boot's request count on a real account (nine communities: 19 requests, was 27; batched `workspaces/boot-reads` on dev); the salon poll queued offline on both phones; a cold `/` on a throttled real phone; delivery at the peer and the Android / iPhone send-kill-relaunch rows ([section 8](../frontend/offline-and-weak-network.md#8-not-measured-and-owed)).
2. **A lower-bitrate rendition** for video on a link slower than the media: NOT BUILT until a reading shows video is the bottleneck (lead, 2026-12-29, [decision](../decisions/2026-12-29/slow-links-closures-photo-size-c4-video-rendition.md)); not an open item.
3. **The conversation list waits for the WASM by ORDER, not by data** (WP-W3): BUILT 2027-01-01 (steps a to c of the [`localReady` design](../frontend/local-ready-boot-design.md): the phase with its owner, the split load behind the restore generation, the read-only list and stored thread, the absent handlers). **Left: step (d), the readings** - first paint of the list on a throttled signed-in link and on the Mi 9T before and after, the crossed-pair and exit checks ([section 8](../frontend/local-ready-boot-design.md#8-step-d-the-readings-owed-not-taken-here)); the anchor stays after `mlsService.init` until a reading says the gain is worth moving it (owner's F1 decision). The bundle budget (WP-W5) and the overlays loaded on open are built ([bundle budget](../frontend/offline-and-weak-network.md#the-bundle-budget-and-the-overlays-loaded-on-open-wp-w5-2027-01-01)); the chat engine off `/login` is not, and waits behind the step (d) reading, which moves the same boot.

**The community-open 200 ms budget** (goal, user 2026-10-14: rail, salons and a salon open <= 200 ms from local state, 0 request on the path). F1-F7 built; the last Mi 9T reading (`1.7.0-alpha.8`, cold medians) is tap to rail and salons 915 ms, salon to pane 433, salon to messages 865, cached reopen 354, 49 API calls, so no row meets it ([readings](../device-verification.md)). Steps, in order:

1. The Mi 9T `--profile-salon` and `--chain` reading on the cold first open (names the time before the pane and the long tasks; decides step 2). The icon count is done ([2027-01-02](../frontend/community-open-budget.md#the-icon-count-and-the-one-icon-that-was-per-row-2027-01-02)).
2. Whatever the chain names: the first frame's layout (111 of 279 ms on the bench) and the cold open's 49 API calls.
3. The [section 7](../frontend/community-open-budget.md#7-not-measured-and-owed) readings (warm resume at 4x, the iOS protocol).

The 200 ms on every row is several weeks of work, not one pull request.

### Reading owed - iPhone: the first drawn Discussions list names its groups

On the bench iPhone, signed in: cold start, then screenshot the Discussions list at about 1 s and at about 3 s. PASS if no named group shows "Group" or "GR" in the first drawn list. On `1.12.6-alpha.4` named groups read "Group" with "GR" in that first draw and had their names minutes later: the list draws from the local store before the MLS tree reader is bound, and the binding now reads every group drawn before it ([naming](../frontend/modules/chat-new-conversations.md#unnamed-groups-no-name-stored-members-first-names-drawn)).

### P2 - the app is slow everywhere on a weak link (owner, 2026-11-10): five serial chains cut, the rest designed

The weak-network audit ([weak-network-audit-2026-11-10](../frontend/weak-network-audit-2026-11-10.md)) found the boot holding the link for 15 serial levels (~12 s) and profiles, association pages, Pour toi and bookings chaining reads that need nothing from each other. Built across three PRs: status reads batched, C1-C3, C8, C2's follow statuses, the restore stopping on a known-down link, `push/register` and `mls/*` reports off the shared rate-limit bucket, `revoked-leaves` as a `GET` (dated shim in [legacy-compatibility](../legacy-compatibility.md)); C3's association page as ONE read, `GET associations/slug/:slug/page` (2026-12-27, [audit 3.9](../frontend/weak-network-audit-2026-11-10.md#39-built-2026-12-27---c3-the-association-page-is-one-read)).

**Built 2026-12-29:** C5, the key-group reads of a cold boot in ONE request (`GET workspaces/key-group-reads`, [audit 3.10](../frontend/weak-network-audit-2026-11-10.md#310-built-2026-12-29---c5-the-key-group-reads-of-a-cold-boot-are-one-request)); **C4 is closed, not built** (2 RTT per boot inside MLS key-package code, [decision](../decisions/2026-12-29/slow-links-closures-photo-size-c4-video-rendition.md)).

**Left:**

- **C7 is closed, not built (owner, 2026-12-28):** the separate avatar-presence request stays, because names must never wait on MiGallery ([core-service-avatars](../services/core-service-avatars.md): the presence list is not part of `users/batch`).
- The encrypted thumbnail variant (WP-W7), carried in the first section.
- **Readings:** the probe re-run on dev after a pre-release (boot level count 15 -> ~11, a profile at 2 RTT, an association page in one `slug/:slug/page` request, no repeated `avatar-presence`; **a cold start on a real account shows ONE `key-group-reads` and no per-community `members` or `revoked-leaves` beside it, and no `[GRAINE] ... confirming on the live routes` line on an ordinary boot**); one production read of `[THROTTLE] REFUSED` on `registerPushToken` and the owner's next Android log free of the push `429`; one phone reading of the bandwidth share between media and API reads.

### P3 - presence dots from the gateway's push (built 2026-12-29)

Built 2026-12-29 ([chat-gateway-presence](../services/chat-gateway-presence.md#presence-push-decision-2026-12-29-lead-reversible)): a socket that declares `presence-push-1` is told of a user's online and offline edges, and the 10 s poll runs only until the first proving snapshot. **Reading owed, in prose here (no separate entry), on dev with two accounts (the Mi 9T and a web tab):** a dot turns offline within seconds of the other device leaving and online within seconds of its return, a user with two devices stays online when one leaves, and the Network panel shows no `POST /api/presence` every 10 s once proven; against a gateway without the capability the poll still runs.

### Reading owed - an upload goes on after the app is left, on the Mi 9T (1.12.6)

Built 2027-01-02 ([hand-off](../services/media-streaming-upload.md#the-hand-off-to-the-phone-when-the-app-is-left-2027-01-02-reversible)); nothing ran on a phone.
**The lead's, on the first pre-release carrying it, on a throttled link, with a file of several parts:**

1. Start the send, leave the app, wait, open it again.
2. Start another, swipe the app away from recents, wait, open it again.

Pass, both runs: `CanariAwayUpload` in logcat shows parts answered 200 with the app gone, the reopened app
sends only what the server does not hold, and the message or post appears once. Record whether the swipe
run had every part handed over, and that `doWork` runs stay few (not one per part). Delete this section when it is taken.
