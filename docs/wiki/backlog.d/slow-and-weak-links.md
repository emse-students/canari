## P2 - Slow and weak links: local-first, uploads, captive portals and streaming

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - sending several photos or videos is slow on a bad network, and the send stops when the app goes to the background


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner report, 2026-11-06 (a heavy evening). The server side is not the cost: the 2026-11-05 evening
read of the production frontend log shows 110 `POST /api/media/upload` at 0.08 s on average (0.25 s
at most) and 2 chunked completions at 0.4 s, so the time is the client's uplink and the work done
before it (encoding, encryption). Nothing in the app lets a send outlive the webview: a backgrounded
app is suspended and the upload dies with it.

**The owner's answers (2026-11-06).** (1) Publish closes the composer at once; the send goes on in the
background behind a discreet progress line with a Retry, and the post is never lost. (2) Backgrounding:
AUTOMATIC RESUME with no native code in this step - the upload pauses when the OS suspends the app and
resumes where it stopped on return. (3) Files go ONE BY ONE, each in resumable parts. (4) Measure
first what is sent per media type, propose reductions, and change no quality without the numbers.

**Step 1, built (the feed post composer).** A durable publish queue per account, the composer closed
at once, files one by one through media-service's resumable sessions (a new `single-block` mode for
photos), a client-minted post id as the idempotency key of `POST /api/posts`, Pause and a Delete
that takes the post back everywhere (a retired id, migration 135; the uploaded media no live row
cites deleted by social-service) ([posts](../frontend/modules/posts.md#the-background-publish-queue)).
Release order: held by itself - the client sends nothing until `/api/version` says `publishQueue`.

**What is left, in order.**

1. **The native step: send while the app is AWAY.** An Android foreground service (or WorkManager
   with an expedited job) and an iOS background `URLSession` upload task, fed the queue's prepared,
   encrypted parts, so a send does not wait for the member to come back. Step 1 only resumes on return.
2. **The other composers on the same queue - BUILT 2026-12-06 for the edit and the comment; chat
   media decided NOT to join** ([posts](../frontend/modules/posts.md#the-other-composers-on-the-same-queue)).
   `EditPostForm` queues an edit that adds media (one `PATCH` after the uploads; an edit with nothing to
   upload stays one request); the comment composer prepares its picture and queues the comment under a
   client id (server: client-id claims across posts, retirement of every removed comment, the withdraw
   of a comment and of an edit, `base`, the capability `queuedWrites`, [social-service](../services/social-service.md#a-queued-comment-or-edit-is-the-same-write-twice-2026-12-06)).
   The CanaReels camera's publish moved onto the queue on 2026-11-24, with the screen held on while a
   post is worked on. **Chat media**: not on this queue, because a chat attachment is one row of the
   chat outbox that owns the upload AND the message, per-conversation lanes keep the conversation in
   order, and MLS sealing happens at send time inside the lane; sharing would split one message's state
   across two durable queues (the chat-take adoption, again). The gate that would lift this is a test
   that a photo queued in the outbox, killed mid-upload and resumed, is delivered once and in order -
   the work belongs INSIDE the outbox ([the follow-up entry](slow-and-weak-links.md#p3---a-chat-photo-or-video-resumes-on-the-outboxs-own-resumable-path-as-a-reel-does)).
3. **The reductions the measurements point to**, each a quality decision for the owner, none taken:
   [the numbers and the three proposals](../frontend/modules/posts.md#what-a-post-sends-measured-2026-11-06-local-estate-desktop-chrome).
   In short: a 12 MP photo leaves as 436 KB (~10 s at 50 kB/s), a 16 s 1080p video as 2.83 MB.
4. **Readings owed**: the Mi 9T and the iPhone 12 (a phone on a weak link, the app backgrounded
   mid-send and brought back), and the production rate of `[POST-CREATE] post <id> sent again`.
   **Added with item 2** (each on the first alpha carrying it, on a weak link, then the app
   backgrounded and brought back): (a) EDIT a post, add a photo and a video, press Save - the editor
   closes at once, a banner reads "Modifications en attente" then the progress, the card shows the new
   media when it lands, and a second edit of that post is refused while the first is on its way;
   (b) delete a queued edit mid-upload - the post is untouched, or, when the PATCH had already landed, the
   card says the changes were already saved; (c) reply to a post with a picture - the
   comment appears in the thread when it lands (and only once), a Delete in the banner leaves no comment;
   (d) the production rate of `[COMMENT-CREATE] comment <id> sent again` and of `410` answers to a comment;
   (e) on a build whose estate does not yet serve `queuedWrites`, an edit with a photo and a comment with
   a picture still go through the composer (the direct way, logged `queuedWrites not served`).
5. **The stall detector after a reload on a throttled link**: a reload while a part was in flight
   re-sent that part after an `UploadStalledError` (the reload's own downloads shared the 50 kB/s
   link). It healed, but say whether the stall bound is right for a weak link.

### P2 - the slow-link chantier: no screen waits for the network to draw (owner, 2026-11-10; starts right after 1.6.10)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-07: a community attachment over 8 MiB resumes (session recorded in its ledger entry, released on cancel: [offline-and-weak-network](../frontend/offline-and-weak-network.md#a-salon-attachment-over-one-request-body-resumes-2026-12-07)). The chat attachment's resume was already built (13.9); only a salon poll not queued while the link is down remains of that line, plus gap 6's rendition, the community-open steps and the readings._

_2026-12-02: gap 3 is built (the media cache keeps the encrypted bytes of what was seen, LRU, 500 MB by default, never a sole copy: #4123), and so is the feed's form-card read (one batch, #3958). What stays open in the list below is gap 6's lower-bitrate rendition, the chat attachment's resume, the community-open steps and the readings._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._
_The same day the owner moved the community-open **200 ms budget** here: the community entry
(F1-F7 built, deleted 2026-11-20 once its list was moved below) closed for `1.7.0` on #3769's reading
([community-open-budget](../frontend/community-open-budget.md))._

**Decision.** The owner, 2026-11-10: *"a slow connection is common and a real plague"*. The chantier
starts right after `1.6.10` and is carried to the end, not abandoned at the first improvement.

**Goal.** On a slow link no screen waits for the network to draw. Every screen renders from local
state first, then revalidates ([local-first-ui](../frontend/local-first-ui.md)).

**Known gaps**, from the owner's logs `canari-log-1.6.9-20261110-2059.txt` and
`canari-log-1.6.9-20261110-1810.txt`:

1. The session refresh (4 s at the 20:58 boot, server 17 ms) gates the first reads: the feed,
   the announcement, help-seen and the birthday. **Built 2026-11-11**: the reads still queue behind
   the token (they must), the screens no longer do - first paint with the network answering nothing
   went from never to 0 RTT for the feed on a hardware-held phone, the announcement, the help-seen
   set and the "birthday entered" fact; the feed on a vault/web unlock was already 0 RTT
   ([local-first-ui](../frontend/local-first-ui.md#4bis-the-session-refresh-no-longer-gates-the-boot-paths-first-paint-2026-11-11)).
   Left: today's celebrants stay network-only (memory-only by the birthdays decision); the dev cold
   boot re-read under DevTools throttling and the Mi 9T first-paint reading are owed.
2. Some screens have no local copy: Pour toi, the bell, profiles already seen. **Built 2026-11-11
   (draft PR)**: Pour toi already had its stored first page (`feed:foryou`, the same store as the
   other tabs; one more first-paint test pins it). The bell (newest 50) and the profiles opened (last
   12, LRU) now each keep a sealed slot in the account's `feed_pages` store, on the peer-name
   directory's epoch (ended at a sign-out or an account change), and paint at once then revalidate;
   a failed revalidation keeps the copy; a profile drawn from the copy disables follow and block
   until the answer. First paint with the network answering nothing: 0 requests on both, before
   never (vitest model, not a clock)
   ([local-first-ui](../frontend/local-first-ui.md#4ter-the-bell-and-profiles-already-opened-have-a-local-copy-2026-11-11)).
   Owed: a DevTools-throttled dev read and the Mi 9T / iPhone cold-start readings on a shaped link;
   nothing else (the typed extras and the feed-only delete scope landed with the review).
3. **Built (#4123, 2026-11-22).** Media seen once is kept, within a size budget. (The CanaReels look-ahead of 2026-11-11 does
   not build this store: its heads live only while held, its pictures in the existing pool -
   [reels](../frontend/modules/reels.md#a-loading-reel-shows-its-first-frame-never-a-play-glyph-owner-2026-10-31).)
4. Per-community triplet reads: 27 calls for 9 communities.
5. Duplicate `users/batch`, follow-statuses x8 and `devices/self` x3
   ([audit](../frontend/weak-network-audit-2026-11-10.md), section 4).

6. **Video on a link slower than the media.** On the owner's link (about 262 KB/s) a reel plays at
   about 318 KB/s: the buffer never grows past the 2-segment head, the old 10 s lookahead rule never
   held on that reel, and the stalls total about size/link minus duration whatever the lookahead.
   Draft [#3322](https://github.com/emse-students/canari/pull/3322) (adaptive lookahead) does NOT fix
   it and is not a fix; it is only a starting point (its rate measurement and its fake-fetch tests).
   The real fix:
   - when link < media, do not start, and after a `waiting` do not resume, until buffered-ahead >=
     remaining x (1 - link/media), capped: one honest load instead of 29 micro-stalls. The other
     route is a lower-bitrate rendition;
   - measure the rate inside `httpRangeSource.read`, after the request gate grants the slot (not
     around the feed, which includes the queue wait);
   - hysteresis at the threshold, so a rate hovering around it does not flap between playing and
     buffering;
   - fix the backwards 0.8 / 1.25 wording in #3322 (the sustain test compares the media rate to the
     link rate, and its comments read the ratio the wrong way round);
   - tests with an element model whose buffer grows and whose playhead advances on a fake clock,
     counting stalls before and after.

   **Built 2026-11-11** (the hold, the measure after the gate, the hysteresis; #3322 closed). The
   owner decided on 2026-11-11 that the hold is invisible: no label, no percent, no control. 29
   stalls become 1 in the model
   ([video-player](../frontend/modules/video-player.md#a-link-slower-than-the-video-one-honest-load-2026-11-11)).
   Left: the throttled-link reading on both phones, and the lower-bitrate rendition (not built).

**Gaps 4 and 5, built (2026-11-11, draft PR).** Gap 4: nine communities cost 27 requests at a load,
now 19 - one batched `GET /api/channels/workspaces/boot-reads` for the salon listings only (database
reads, the rows no longer wait on chat-delivery); the key-group reference and the roster stay per
community on purpose (the reference carries a device roster that is unsafe to read before MLS is
ready, review of #3332). Gap 5: `follow-statuses` 8 -> 2 for
eight card ticks (one round in flight); `users/batch` has no identical request left to remove and
`devices/self` x3 are three different URLs (C4). Numbers, causes and what was left:
[audit section 4.5](../frontend/weak-network-audit-2026-11-10.md#4-the-leads-field-evidence-owners-android-169-log-production-nginx-read-against-the-code).
Owed: the same count on a real boot of the owner's account, and the batched route on dev.

**Method.** Measure every screen on a simulated slow link before and after, as in the audit
([method](../frontend/weak-network-audit-2026-11-10.md#1-method-and-what-it-cannot-see)); the number
that closes a screen is its first paint with the network answering nothing.

Already cut on the way (PR for `1.6.10`): today's birthdays read once per Paris day, the no-op
retries silent ([birthdays](../birthdays.md)).

**Carried from the first weak-network audit (2026-10-09, its P1 entry closed into this one on
2026-11-11).** Its 103 s Slow 3G cold start is history: origin compression (WP-W1) and the WASM
fetched beside the JS (WP-W2) shipped, the salon draft is never destroyed (WP-OFF-1), and the native
apps embed their frontend. What is still real joins this chantier: the conversation list waits for
the WASM by ORDER, not by data (WP-W3, diagnosed, not built,
[offline-and-weak-network section 10.3](../frontend/offline-and-weak-network.md#103-wp-w3-the-first-list-render-depends-on-the-wasm-only-by-order-and-the-order-is-the-session));
and the runs its section 8 still owes - delivery at the peer, and the Android and iPhone send, kill
and relaunch rows on a shaped link
([section 8](../frontend/offline-and-weak-network.md#8-not-measured-and-owed)).
Re-measured 2026-11-09 ([section 23](../frontend/offline-and-weak-network.md#23-the-engine-is-preloaded-only-where-the-first-screen-waits-for-it-2026-11-09)):
the WASM preload took 12-13 s of the JavaScript's bandwidth on Slow 3G, so it now runs only on `/chat`
and `/communities` and a cold `/` boots at 33.1 s instead of 46.1 s; owed, the real-phone reading of
a cold `/` on a throttled link (the route list re-checked against `main` on 2026-11-14, no other route waits on the engine for its first screen); next there, a bundle budget (WP-W5) and the on-demand features.

**Carried from the attachment-path audit (2026-10-10, its entry closed into this one on
2026-11-11).** The upload bubble, the 8 MiB body budget, navigation never waiting on a post and
the upload outside the send lane shipped, and the file's bytes left the outbox row (section 13.7).
Still real: a CHAT attachment restarts at byte 0 after a failure - only a chat reel (RC-5) and a feed
post resume, the general writer is S2 of [media-streaming-upload](../services/media-streaming-upload.md)
([section 13](../frontend/offline-and-weak-network.md#13-audit-of-2026-10-10-a-13-mb-attachment-on-a-poor-link-and-what-navigation-waits-for));
a salon poll created while the link is down is queued since 2026-12-07 (drawn pending, sent on the reconnect under its message id, kept across a kill: [section](../frontend/offline-and-weak-network.md#a-community-poll-created-offline-is-queued-2026-12-07); the reading on both phones is owed).

**The community-open 200 ms budget** (moved here from the deleted community entry, 2026-11-20). The goal
(user, 2026-10-14): on a slow network and a poor phone, opening a community is almost instantaneous -
rail, salons and a salon opened before **<= 200 ms from local state, with 0 request on the path**.
F1-F7 are built; the last Mi 9T reading (`1.7.0-alpha.8`, 2026-11-17, cold medians) is tap to rail and
salons 915 ms, salon to pane 433, salon to messages 865, cached reopen 354, 49 API calls, so the budget
is met on no row ([readings](../device-verification.md#the-phone-readings-of-2026-11-17-170-alpha8-both-phones-one-sitting)).
What is left, in order:

1. **The Mi 9T `--profile-salon` and `--chain` reading** on the cold first open, to name the time before
   the pane and the long tasks (one bench sitting, half a day). It decides step 3.
2. **The `Icon` count and cost** - count the `@lucide/svelte` icons a first open mounts, then draw the
   per-bubble and per-row ones as plain inline SVG if the count says so (one to two days, desktop
   bench first).
3. **Whatever the chain names** - the layout of the first frame (111 of 279 ms on the bench, text
   shaping) and the cold open's 49 API calls are the two candidates; neither is sized until step 1.
4. **The [section 7](../frontend/community-open-budget.md#7-not-measured-and-owed) readings** - the warm
   resume at 4x and the iOS protocol (a day each).

The 200 ms on every row is several weeks beyond these steps, not one pull request.

### P2 - the app is slow everywhere on a weak link (owner, 2026-11-10): five serial chains cut, the rest designed


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-02: C2's second half is built: the feed row carries `authorFollow`, the chips draw with the posts and a page costs no `follow-statuses` request ([audit](../frontend/weak-network-audit-2026-11-10.md#38-built-2026-11-11---c1-c2-c3-and-the-restore-stop-c4-c7-c8-and-revoked-leaves-re-read)). C8 was already built (#3958, `forms/summaries`) and the thumbnail variant lost most of its case when the chat and post presets went to 1600 px / 0.85 (2026-11-06 and 2026-11-29: a photo is ~150-250 KB, no longer 1.16 MB), so it waits for a measurement of what a feed screen weighs now._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

The owner reopened the weak-network audit closed on 2026-10-14. Measured on dev at 500 ms RTT,
screen by screen ([weak-network-audit-2026-11-10](../frontend/weak-network-audit-2026-11-10.md)):
the stored screens paint in 0-1 round trips, the boot keeps the link busy for 15 serial levels
(~12 s), and a profile, an association page, Pour toi and bookings chain reads that need nothing
from each other.

**Built (one PR):** key-group and absent-conversation status reads asked together (N -> ceil(N/6)
round trips per connection), `avatar-presence` joins the request in flight, the dismissed list
beside the group list, a person's profile extras with the profile, and `push/register`, the
shut-phone reports and the `mls/*` reports off the rate-limit bucket the whole estate shared (the cold-start
`429`).

**Built (second PR, 2026-11-11):** C1, C2 (the blocks with the feed) and C3 (the bell with the
sub-reads), one round trip each; the boot restore stopping at the conversation that finds the link
known down; the request gate checked (API reads never queue behind media, no lane needed) -
[audit 3.8-3.9](../frontend/weak-network-audit-2026-11-10.md).

**Built (third PR, 2026-11-30):** `revoked-leaves` as a `GET` (the server answers the group's device keys
and the revoked ones among them, the client intersects it with its tree and posts only the leaves no
device row covers; the whole-tree `POST` to a server with no `GET` is a dated shim -
[legacy-compatibility](../legacy-compatibility.md)). **Read again 2026-11-30, C7 not built as written:** the
audit's "`users/batch` answers `hasPhoto`" contradicts a standing decision of
[core-service](../services/core-service.md) ("Not on `users/batch`, deliberately": names would wait on
MiGallery's health, a 4 s budget per batch during an outage). It needs that decision reopened, or the
pair removed on the client alone (a presence request waiting for the profile batch has nothing to wait
FOR without the server carrying the fact).

**Owed:**
- the same probe re-run on dev after the pre-release: the boot's level count (15 -> ~11 expected),
  a profile at 2 RTT, and no repeated `avatar-presence`;
- one production read of `[THROTTLE] REFUSED` on `registerPushToken` after
  the release, and the owner's next Android log free of the push `429`;
- the designed items, in the page's ranked order (C8 and C2's follow statuses are built, 2026-12-02): C5 (one bulk read for the per-community key-group
  triplet), the encrypted thumbnail variant (WP-W7 of the first pass), C4 (the key-package path
  reads its device list once), the server halves: C3's slug-keyed sub-reads, C4
  (`register-device` answering the published count), C7 (needs the decision above reopened); and one
  phone reading of the bandwidth share between media and API reads.

### P3 - a chat photo or video resumes on the outbox's own resumable path, as a reel does


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_Opened 2026-12-06._

Left over from item 2 of
[the weak-network entry](slow-and-weak-links.md#p2---sending-several-photos-or-videos-is-slow-on-a-bad-network-and-the-send-stops-when-the-app-goes-to-the-background):
chat media do not join the publish queue (the reason is on [posts](../frontend/modules/posts.md#the-other-composers-on-the-same-queue)),
so a photo or video sent in a conversation still uploads in one request, while a chat reel already
resumes part by part (RC-5: a durable session recorded before the first part, the transfer resumed
from the server's list of received parts, the take prepared outside the upload slot).

The work is INSIDE the chat outbox: widen the resumable path from a reel's take to the other media of
an entry, keep the per-conversation lanes and the MLS sealing at send time as they are, and measure
first what a chat photo and a chat video send on a weak link (the page above has the post numbers).
The gate that lifts it is a test that a photo queued in the outbox, killed mid-upload and resumed, is
delivered once and in the conversation's order.

### P3 - Connectivity stays "reachable" through a captive portal, so the send waits for the ladder (review of #2428, 2026-10-25)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

`trackedFetch` no longer counts the portal's page as an answer, and the probe no longer ends on it
([offline-and-weak-network section 22](../frontend/offline-and-weak-network.md#22-only-our-apis-answer-proves-the-server-is-there-2026-11-01)):
it settles the request and moves no reading. But nothing MARKS the server down either, so the store
never leaves "reachable", and when the portal ends there is no transition for the reconnect resume to
fire on: a kept send goes on its backoff ladder, up to 60 s later. It is not a local fix. Reporting
`tracked.failed` on the send alone would flip the store, and the next poll answered by the same
portal would flip it back and fire a resume into the portal. The fix needs `trackedFetch` to know
which routes speak JSON, the version probe included.

Re-read 2026-11-11 (batch 12): still real - nothing marks the server down on a portal answer; the fix still needs `trackedFetch` to know which routes speak JSON. Re-read again 2026-12-11.

_2026-11-25 (batch 10): this entry was held behind the open draft PR #4111, which touched `trackedFetch` and the connectivity store. That hold reason was wrong (#4111 was a different change and merged 2026-11-25), so the entry is unblocked. The `p3-connectivity-flaps-when-the-two-http-stacks-disagree` entry that PR adds is a DIFFERENT mechanism (one `serverReachable` for two HTTP stacks) with its own per-stack decision, so it was not bundled._

### P3 - the phone polls presence every ten seconds over a live WebSocket (2026-09-02)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

Still so (`presenceStore.ts`). DECIDED 2026-10-18: presence is visible to those who share a conversation or community with the person, then the poll becomes a push ([WP-PRESENCE](../decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md), [detail](../protocols/campaign-measured-defects.md#the-presence-poll-logcat-2026-09-02)). **The audience half is BUILT and SHIPPED (#2031, `v1.3.0`); the push is NOT** - it needs a presence-transition event the gateway does not emit, a per-connection watch set checked against the audience, and a client that polls until the gateway proves it pushes ([chat-gateway](../services/chat-gateway.md#who-may-see-whose-presence-wp-presence-2026-10-18)). This entry closes with the push, not before.

_Context, from the former backlog section "MLS state, device healing and delivery - the defects the campaign measured":_ Open entries only; each carries a title, what is left and a link. The measurements, recurrences and
refuted readings are on [campaign-measured-defects](../protocols/campaign-measured-defects.md), the
cold-start ledger on [history-reconciliation](../protocols/history-reconciliation.md).
