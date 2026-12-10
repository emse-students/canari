## P2 - sending several photos or videos is slow on a bad network, and the send stops when the app goes to the background

target: 1.10.2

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
   the work belongs INSIDE the outbox ([the follow-up entry](p3-chat-photos-and-videos-resume-on-the-outbox-path.md)).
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
