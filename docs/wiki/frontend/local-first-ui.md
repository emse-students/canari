# The network must not be in the interaction path

> **The rule.** *A user-visible interaction that can be served from local state must NEVER await
> the network.* Switching a tab, scrolling, opening a thread, tapping a reaction - none of these
> asks a question the device cannot already answer, and none of them may spend a round trip before
> the pixels move.

This page exists because the complaint was not "the app is slow when the network is slow". It was
that things **unrelated to the network** are slowed by it (user, 2026-09-22: *"Beaucoup de choses ne
sont pas liees a internet mais sont impactees"*). That is a different defect class, and it is fixed
mechanism by mechanism rather than screen by screen.

## 1. What was measured, and on what

The phone is the Mi 9T running the real APK against the LOCAL estate through `adb reverse`. A
shaping TCP proxy sits inside that tunnel, because the APK has **two** network clients - the
WebView's `fetch` and Tauri's `plugin-http`, a Rust client reached over an IPC bridge whose `invoke`
is `{writable: false, configurable: false}` and therefore unwrappable from the page. CDP's
`Network.emulateNetworkConditions` only ever sees Chromium's stack, so it measures half the app.
Shaping the socket is the one place that covers both clients **and** the gateway WebSocket.

| what | unshaped | 1500 ms / 64 kbps | 2000 ms / 40 kbps / 7% loss |
| --- | --- | --- | --- |
| cold boot to usable | 3.0 s | 27.4 s | 38.2 s |
| tab -> Discussions | - | 144 ms | - |
| tab -> Communautes | - | 140 ms | - |
| tab -> Fil, first paint | 262 ms | **2045 ms** | - |
| tab -> Fil, settled | 397 ms | **3801 ms** | - |
| scroll of loaded text | - | median 17 ms, p95 17 ms, 0 longtasks | - |

**The causal model the numbers support: perceived cost = (number of SERIAL round trips) x RTT.**
Boot is ~15 deep on an account with two conversations and one community, and the per-group and
per-channel loops make that depth grow with the size of the account. Discussions and Communautes
are served from a store and cost nothing. The Fil was network-gated - and spent its 2 s to then
render an **empty** state.

Scrolling already-loaded text is **not** affected; what makes scrolling feel bad is measured
elsewhere (media fetched on mount with no viewport gate, a non-passive `touchmove` left bound
during a refresh, a forced layout per scroll tick) and is tracked below rather than assumed.

## 2. The three shapes every finding falls into

1. **First paint gated on a request** - a `load` or an `onMount` awaits something before the shell,
   the tab highlight or the already-held list can render.
2. **An interaction that awaits its own confirmation** - a vote, a reaction, a follow, a comment:
   the local copy is complete and the UI still waits for the server before it moves.
3. **Per-item fan-out with no gate** - one request per rendered row, with no batching, no viewport
   gate, no concurrency cap and no cancellation, competing with the request the reader is actually
   waiting for.

## 3. The Fil tab, and what it cost (2026-09-23)

Three separate mechanisms, all on the tab a reader switches to most.

**The audience gate was a round trip in front of the request.** `routes/posts/+page.ts` opened with
`await redirectIfNotFeedAudience()`, and only then constructed the `listPosts` promise - so the
posts request had not left the device until `GET /api/users/me` came back. Two serial latencies to
first paint where one was owed, and `fetchMyProfile` had no cache at all, unlike `fetchUserProfile`
beside it. The verdict is now remembered per account (`feedAudienceState`, persisted, cleared on
logout and on a change of account) and revalidated **behind** the render; the request is issued
before the gate, since the gate is a redirect and not an authorization - `FeedAudienceGuard` is
what refuses on the server, and since WP6b the verdict is asked of `GET /api/posts/audience`, the
same SQL, rather than read from the profile's formation.

**A transport failure was read as an answer.** The old `catch` redirected on everything, so a
reader on a train was ejected from the feed to `/chat` by a timeout. Only a 404 - the account does
not exist - is a statement about who somebody is. `routes/+layout.ts` had already reached that split
for the same endpoint; the helper now matches it instead of holding a second opinion.

**The tab was erased on the tap.** An `$effect` on `page.url.search` cleared `postsOverride`
synchronously, so switching tab and back replaced a rendered feed with four skeletons and refetched
from zero. `$lib/posts/feedCache` holds the last page **per tab per reader**, so the pill and the
posts under it can never disagree, and the fresh answer replaces the paint it is replacing -
anything the reader has since appended or deleted is kept. **Until 2026-10-02 the fresh answer
never replaced the paint.** The test of "is the paint still on screen" compared the list with the
cached array, but a `$state` holds a PROXY of the array it is given, so the two were never equal
once anything was cached. The feed was always one visit behind. A reel just published did not
appear on the feed the app landed on (REEL-2 on the Mi 9T). The page now compares with the proxy
it read back after painting, and `feedPaintIdentity.svelte.test.ts` pins the Svelte behaviour this
relies on. A pull-to-refresh no longer collapses a
list that is on screen either: the skeleton is for an empty list, which is the rule `ChatArea`
already followed.

## 3bis. Who may move the reader's viewport (2026-09-23)

FOUR PLACES ANSWERED THAT, AND THREE OF THEM ASKED NOTHING. `useMessaging` ended every message
persisted, every batch and every finished catch-up drain with a bare
`chatContainer.scrollTop = chatContainer.scrollHeight`. It asked neither whether the reader had
scrolled up to read, nor even whether the message belonged to the thread they had open - the
container it wrote to is *whichever conversation is on screen*, so a batch landing in conversation B
yanked the reader of conversation A to the bottom. On a bad link, where frames trickle in for
minutes, that IS the reading experience. Worst of the three was the one at the end of the drain: a
catch-up finishing is exactly when a bad connection has just recovered, so the recovery itself took
the reader's place away from them.

`ChatArea` already held the careful decision and was being overruled. It is now the only writer, and
the decision is `respondToNewMessage` in `threadAnchor.ts`, tested on its own. Its one behavioural
change: a catch-up may re-pin only while the reader has not left the bottom, and it no longer
re-arms `entering` - which was setting the whole message list to `opacity-0`, so a thread flickered
blank once per arriving frame.

**"My own message was added" is an APPEND, read from the newest id** (`ownMessageAppended`, same
file, 2026-11-14). The reader's own message always follows the bottom, and the pane used to ask
"is the newest message mine". A list also grows at the top - an older page from the device, a
peer's scrollback answer - so under a reader whose last message was their own, every older page
read as "I just sent" and threw them back to the bottom (measured on a seeded 5000-message thread:
the mounted range fell from 1732 bubbles to 200 with no input). The question is now "the newest
message changed AND is mine"; `ChatArea` keeps the newest id of its last run to ask it.

THE OTHER END OF THE PANE HAD NO ANSWER AT ALL. Three mechanisms prepend into the scroller and only
one compensated: `loadOlderGroups` restores `scrollTop` for the IndexedDB page, while the render
window stepping up by 140 groups did not, and neither did a PEER scrollback answer - which does not
arrive as a return value but later, as an ordinary bundle, by which time nothing is holding an
anchor. So a reader who asked for older history was slid down the page by exactly the height of what
they had asked for. `scrollTop` cannot tell a prepend from an append, so a ROW is anchored instead:
the growth observer keeps a row and asks how far it moved (`anchorShift`). That covers all three
mechanisms without knowing which one ran (and since 2026-11-14 it is the ONLY compensation of the
IndexedDB page: `loadOlderGroups`' own restore, captured before its await, undid a keyboard rise -
[chat](modules/chat.md#a-short-thread-sits-at-the-bottom-and-asks-for-its-past-at-entry-2026-11-14)). **Since 2026-10-02 the row is the one at the top of the
viewport and the browser's own `overflow-anchor` is switched OFF on the pane** - Chromium and Safari
27 anchor natively and the two compensations added up (measured, [media-frame](media-frame.md#4-the-pane-keeps-the-readers-row-whatever-grows)).

## 3ter. Sixty downloads in one frame (2026-09-23)

Every media component fetched its object **on mount**, for every row the page rendered - and the
originals, not thumbnails. `ConversationMediaPanel` mounts its grid in a window of 60, which the
code called a way to keep "the number of concurrent decryptions reasonable"; sixty is a BOUND, not
a concurrency limit. A chat scroll steps the render window by 140 groups and did the same for every
media row in the step. A feed card with a four-image gallery is four downloads, whether or not
anybody scrolls to it.

Nothing was cancelled either: a teardown released the blob and let the bytes keep arriving, holding
one of the browser's connections for a row nobody can see.

TWO MECHANISMS, AND THE CAP IS THE ONE THAT MATTERS. A cap does not reduce the work - it decides
the ORDER, which is the only thing that was ever wrong: sixty downloads on a narrow link all finish
last, three at a time means the visible ones finish first, and the page of history or the feed the
reader IS waiting for keeps a share of the link. `mediaRequestGate` (`requestGate.ts`) is that cap,
placed on the network fetch inside `mediaBlobCache` so that a cache hit still answers instantly and
every caller is covered without knowing the gate exists.

The viewport gate is the second: `nearViewport` already existed and `LinkPreviewCard` already used
it - the browser applies the same rule to the `<img>` beside these requests (`loading="lazy"`), and
the request that produces the image did not have it. Where the component has a root to observe it
gates itself (`SharedMediaThumb`); where it renders a different root per media type, the owner of
the reserved box does it (`PostContent` for a post attachment, `MessageMediaRenderer` for a chat
row) and hands the component a `deferred` prop or an `onNear` callback.

ABORT MEANS "NEVER START", NOT "STOP". A request abandoned while still QUEUED is dropped and never
asks - the whole win for a reader scrolling past thirty rows. One that has already started runs to
completion on purpose: the fetch behind it is shared with every other holder of the same object
through the in-flight map, so cancelling it would cancel somebody else's.

**AND THE SHARED LOAD IS ABANDONED ONLY WHEN ITS LAST HOLDER LEAVES (2026-10-02).** That paragraph was
true of a request already STARTED and false of one still QUEUED: the load in the in-flight map was
bound to the signal of whoever began it, so when the starter was torn down while queued, the shared
promise rejected with the starter's `AbortError` - and every row that had joined it in the meantime
received that. **Every video uploaded in the chat hit it**: the sent message is re-rendered right
after its upload (the bubble is re-mounted when the optimistic copy is swapped for the sent one), the
old bubble is torn down while the new one has joined its load, and the new one printed `media not shown
(other) ... DOMException: The operation was aborted` with no thumbnail - *"ca arrive avec toutes les
videos uploadees dans le chat"* (user). Photos escaped only because they finish before the re-render.
The load now owns its OWN `AbortController` (`SharedLoad` in `mediaBlobCache.ts`) and each holder, the
starter included, only counts: the controller fires when the count reaches zero, the entry leaves the
map at that moment so a later arrival starts afresh instead of joining a doomed load, and a holder
with no signal can never be abandoned. `mediaBlobCache.shared.test.ts` queues the request behind a
saturated gate, which is the state the defect needs; three of its four cases fail on the old cache.

**AND SINCE 2026-11-11 A STARTED LOAD NOBODY HOLDS IS STOPPED TOO** (lead decision, reversible): the
"runs to completion on purpose" above kept a reel wheeled past downloading its whole file. Cancelling
it no longer cancels somebody else's - the count says nobody is left - so the controller now reaches
`fetch` and its body, decided once the turn is over so a same-turn re-render still joins. The
measurement and the rule: [reels](modules/reels.md).

## 3quater. Six taps that waited to be told what they already knew (2026-09-23)

SHAPE 2, AND THE WHOLE OF IT IS ONE QUESTION: does the device already know what the control is
about to show? For all six of these it did, and all six waited anyway.

| control | what it showed on the tap | what the server adds |
| --- | --- | --- |
| a poll option | nothing, until `votePoll` answered | confirmation |
| the send button under a comment | nothing; the box kept the text and the button stayed disabled | the comment's real id |
| a comment's heart | nothing, and a failure was swallowed entirely | the authoritative `likes[]` |
| "Suivre" on a profile | nothing; the button was disabled meanwhile | confirmation |
| "Suivre" on an association | the same | confirmation |
| "Debloquer" in the settings | nothing; the row stayed until the round trip finished | confirmation |

**THE TALLY IS ALREADY HERE.** A poll carries `votesByUser` and a `votes[]` per option, so the new
tally is a pure function of the old one and the tap - `applyPostPollVote`, extracted to
`lib/posts/pollVote.ts` so it can be tested without a component, and pure so the rollback is nothing
more than the post the handler came in with. The CHANNEL poll path had reached that conclusion long
ago (`applyLocalVote`, called before the server); the POST poll path had not, and the two shapes
had simply never been compared.

**A COMMENT IS COMPLETE BEFORE IT IS SENT.** It is written into the list immediately, carrying a
LOCAL id - `pending-<uuid>` - and listed in `pendingCommentIds`, which `PostComments` reads to
withhold every control that would name an id to the server: like, reply, edit, delete, report. That
is the contract, and it is the reason a pending row is safe: the reader sees their comment and
cannot act on an id no endpoint would recognise. The server's row REPLACES it, id and all. A
refusal removes the row and puts the text back in the box, where the reader can send it again.

**THE MUTE CHECK STAYS, AND STOPS BEING A ROUND TRIP IN FRONT OF A TAP.** `assertNotMuted()` ASKS
the server, and it was the FIRST statement of both the reaction and the comment handler - so every
tap in a fresh five-minute window waited for `GET /api/moderation/me/mute-status` before anything
moved. Two changes, and neither removes the check:

- `cachedMuteStatus()` answers from the cache **synchronously** or says it does not know. A mute
  ALREADY KNOWN refuses before anything is written - *never learn by failing what a fact could have
  told you*. Anything else lets the interface move and asks behind it.
- `getMuteStatus()` holds the request in flight, so a reader who reacts, comments and reacts again
  inside the same window makes ONE request instead of three racing each other. The five-minute
  cache only ever covered the SECOND window.

**A ROLLBACK IS NOT A FALLBACK.** Nothing here adds a second path: the write is attempted exactly
once, against exactly one endpoint, and a refusal puts the interface back where it was and says so.
The one place that had no sentence at all was the comment heart, which swallowed its failure - so a
tap on a bad link did nothing, and said nothing either. It logs now.

**WHAT WAS DELIBERATELY LEFT ALONE.** A destructive control keeps its confirmation and its
server-first order: deleting a payment method, deleting a comment, granting an admin. The reader is
not made to watch a row vanish optimistically when the question is whether it may vanish at all.

## 3quinquies. The same list, asked for again on every mount (2026-09-23)

SHAPE 3. Nothing here is slow on its own; what is wrong is HOW MANY TIMES it is asked for.

**FOURTEEN CALL SITES READ THE ASSOCIATION DIRECTORY** - `/associations`, `/directory`, `/lists`,
`/shop`, `/calendar`, three admin screens, the co-owner picker, the post composer, both association
edit tabs - and every one of them asked the server again on mount. Switching between two of those
tabs was two identical `GET /api/associations` to redraw a list that had not changed. Worse inside
the association edit screen, whose tab strip UNMOUNTS the panel it is leaving: every switch back to
"Profil" re-asked for the directory AND the category list.

**A SHOP PAGE WAS N IDENTICAL REQUESTS IN ONE FRAME.** `ProductPurchaseButton` asks for the
reader's saved cards on mount and the shop renders one button per product, so twelve tiles opened
twelve `GET /api/payments/payment-methods` - for one answer, all queued behind each other and in
front of the products the reader was actually waiting to see.

`SharedCache` (`lib/utils/sharedCache.ts`) is the one mechanism under all of it, and it is two
mechanisms that are easy to mistake for one:

- **the TTL** answers *"I was told this recently, I am not asking again"*, which is what makes a tab
  switch cost nothing;
- **the in-flight join** answers *"somebody is already asking"*, which is what collapses twelve
  tiles mounting together into one request. A TTL alone never covers that - the first caller of
  every window races itself, and the shop page is entirely first callers.

**THE TTL IS THE FLOOR, NOT THE MECHANISM.** What keeps an answer right is the invalidation at the
write: creating, editing, deleting or re-logoing an association drops the directory; the four
category writes drop the categories; adding, re-roling or removing a member drops the caller's
memberships; deleting or setting up a card drops the cards. The window only bounds how long a
change made somewhere this client cannot see - another member's browser, a moderator - stays
invisible. **A caller who finds themselves choosing a window to make correctness work has found a
write nobody invalidated.**

**A REJECTION IS NEVER HELD.** A cached failure turns one dropped frame into minutes of a screen
that refuses to load, and a transport failure is not a statement about the data.

**PER-READER STATE IS A REGISTRY, NOT A CHECKLIST.** Three of these answers belong to one account -
the reader's own profile, their memberships, their saved cards - and the list of them written out
at the sign-out site is a list that goes stale the first time somebody adds a cache without
thinking about signing out. A cache declares itself `perReader` where it is BUILT, and
`forgetReaderCaches()` is what sign-out and sign-in-as-somebody-else call.
`ensureMyAssociations`'s probe is not a cache but a promise holding three derived flags, so it
registers a plain callback - both have to go together, or `isAssociationSuperAdmin()` answers for
the previous account.

**ONE CACHE PER ENDPOINT, NEVER ONE PER CALLER.** `ensureMyAssociations` already carried that
reasoning in its own comment - *two caches over the same endpoint drift the moment one is forced
and the other is not* - and was itself a second cache over `listMyAssociations`. It now reads
THROUGH it. `fetchMyProfile`'s bespoke 30-second cache, written for the Fil tab in #988, became the
first caller of this class and is now one line.

## 3sexies. What the reader came for, last in the queue (2026-09-23)

SHAPE 1, AND IT IS NOT ABOUT CACHING. Four screens asked for everything they needed one item at a
time, and on each of them the thing the reader actually opened the page to see was not first.
A round trip that is behind another round trip costs both, and a bad link multiplies the whole
chain rather than the longest link in it.

| screen | the chain, in order | what the reader came for |
| --- | --- | --- |
| `/calendar` | the association list -> **the month** -> the super-admin probe -> the membership list -> the pending count | the month, THIRD |
| `/documents` | `getReviewerAccess()` -> **the documents** | the documents, and the page drew NOTHING - not even its header - until the boolean came back |
| `/forms/[id]` | a token refresh -> **the form** -> the linked event -> that event's association -> `checkSubmission` | the form and its controls, and `checkSubmission` decides whether they work at all |
| `/associations/[slug]` | the association -> members + products + partnerships -> the follow status | the page, held at the end by a BUTTON'S LABEL |

**NOTHING BELOW DEPENDS ON ANYTHING BESIDE IT, SO NOTHING BELOW AWAITS ANYTHING BESIDE IT.** That is
the whole change. `/calendar` starts the month alone and lets the filter select and the four
permission probes - which decide only which buttons exist - fill in behind it; the two probes that
read the same endpoint stopped chaining. `/forms/[id]` asks for the linked event and
`checkSubmission` together, and the association slug for the banner follows its event behind the
page rather than in front of it. `/associations/[slug]` folds the follow status into the batch it
used to follow.

**A GATE RUNS BESIDE THE CONTENT, NEVER IN FRONT OF IT** - the same rule #988 applied to the Fil
tab's audience gate, and `/documents` is the other instance of it. The probe and the documents
request start together; a reader who may not be there is sent away by the same answer as before,
and the one wasted request on that rarest path is refused by the server for exactly the same reason
it refuses the probe. It is not a way in.

**THE TOKEN WARM-UP WAS NEVER A DEPENDENCY.** `/forms/[id]` awaited `getToken()` before asking for
the form, next to a comment saying the form loads fine without it. `refresh()` already holds one
request in flight for every caller, so the `apiFetch` that follows joins it rather than starting a
second - the await bought nothing and cost a full round trip on a cold session.

## 3septies. The work a scroll does, per tick (2026-09-23)

THE ONLY ITEM IN THIS SWEEP THAT HAS NOTHING TO DO WITH THE NETWORK - and the user's report named
scrolling first, so it belongs here rather than in a separate document. It is also the one that a
bad link makes WORSE without causing: everything below is paid per frame, and a device already
spending its frames on decryption and re-render has none to spare.

**A SCROLL IS NOT AN EVENT, IT IS A STREAM.** A touch drag fires `scroll` far more often than the
screen redraws, and `ChatArea`'s handler read layout on every one of them: `scrollTop`,
`scrollHeight`, `clientHeight`, a `getBoundingClientRect` on the pane and one per date separator.
Reading layout several times per frame is work the reader pays for and cannot see - the frames it
lengthens are exactly the frames of the drag. It is coalesced onto the frame now, which is not a
throttle with a number in it: it is the rate at which a result can possibly be visible.

**AND THE SEPARATOR SCAN WAS LINEAR IN THE HISTORY ABOVE THE READER.** It walked from the FIRST
separator forward, measuring each one until it found one below the line - so a reader at the bottom
of a three-month thread measured ninety elements, each a forced layout, per measurement. The tops
are sorted, because the separators are in document order, so the predicate is true for a prefix and
false after it: `stickyDateIndex` (`utils/chat/stickyDate.ts`, 7 tests) binary-searches it and
measures nine elements instead of ninety. It takes an ACCESSOR rather than a list of tops, so that
only the elements the search visits are ever measured - handing it pre-measured tops would put
every layout read straight back.

**ONE LOG PANEL SCROLL PER FRAME, NOT ONE PER LINE.** Every function in this app logs at entry, at
each decision and on each error branch - that is the house rule - so a burst is dozens of `log()`
calls inside one frame. Each one scheduled a `tick()`, which FLUSHES Svelte's pending updates, and
then read and wrote layout on a panel that is usually not even rendered. A frame callback runs
after the same microtask flush `tick()` was being awaited for, so it sees the same DOM and costs
nothing when the panel is closed.

**A NON-PASSIVE `touchmove` COSTS ITS SCROLLER WHETHER OR NOT IT DOES ANYTHING**, which
`pullToRefresh` already knew: the listener was confined to `scrollTop === 0` on 2026-09-20 after an
iPhone reported unpainted bands. It was still held across the whole of a REFRESH - and no gesture
can be served during one, because `onTouchStart` and `onTouchMove` both refuse while `refreshing`.
So it was bound and declining for the seconds a refresh takes on a bad link, which is precisely
when the reader gives up and scrolls away. What that binding was really protecting is that nothing
re-asks the question afterwards: a reader sitting at the top having just refreshed produces no
scroll event, so the next pull would find nothing bound. **The answer is to ask where the answer
changes** - when the refresh settles, and when the gesture ends - not to hold the binding until
something happens to ask.

## 4. The ledger - what is fixed, what is not

Audited 2026-09-22/23 across chat, feed, communities, associations, settings and profile. Every
line below is a verified file:line reading, not a guess. The "shape" column is section 2.

| # | mechanism | shape | state |
| --- | --- | --- | --- |
| 1 | Fil: audience gate, profile cache, per-tab cache, no blanking | 1 | **fixed 2026-09-23** |
| 2 | Chat scroll yanked to the bottom by any inbound frame, in any conversation | - | **fixed 2026-09-23** |
| 3 | Prepends with no anchor compensation: peer scrollback, and the render window stepping up | - | **fixed 2026-09-23** |
| 4 | Post and message media fetched on mount: no viewport gate, no cap, no cancel | 3 | **fixed 2026-09-23** |
| 5 | Optimistic UI missing: poll vote, comment, comment like, follow, unblock, reaction-behind-a-mute-check | 2 | **fixed 2026-09-23** |
| 6 | `apiFetch` carries no `AbortSignal` and no timeout, so every await below is unbounded | - | open |
| 7 | `listAssociations()` uncached across 14 call sites; `listPaymentMethods()` once per product tile | 3 | **fixed 2026-09-23** |
| 8 | Display names re-resolved per row although the payload already carries them (`directory:177`, `AssociationMemberRow:106`, `NotificationRow:166`) | 3 | open |
| 9 | Channel open deletes the local page **before** awaiting the server (`useConversations.svelte.ts:457`) | 1 | **fixed 2026-10-15** (F4): the last page is kept and drawn while the server page loads, and replaced only once that page is in hand ([community-open-budget](community-open-budget.md#f4-built-2026-10-15)) |
| 10 | The global MLS mutex is held across `fetchHistory` HTTP calls (`history.ts:830`..`:1270`) | - | open |
| 11 | Serial page loads: `/calendar` (5 deep), `/documents` (blank until a boolean), `/forms/[id]` (5), `/associations/[slug]` (3) | 1 | **fixed 2026-09-23** |
| 12 | Association edit: every tab switch remounts and refetches | 1 | **partly fixed 2026-09-23** - the directory and the categories were most of what it re-asked for, and row 7's cache covers them. What each tab fetches FOR ITSELF still costs a round trip per switch. |
| 13 | Polls with no in-flight guard (`admin/status:74`, `SettingsSecuritySection:100`) | - | open |
| 14 | `pullToRefresh` keeps a non-passive `touchmove` bound for the whole refresh | - | **fixed 2026-09-23** |
| 15 | Forced layout per scroll tick, and a linear separator scan; `tick()` + `getElementById` per log line | - | **fixed 2026-09-23** |
| 16 | The session refresh in front of the boot path's first paint: the feed (hardware-held phones), the announcement, the help-seen set, the "birthday entered" fact | 1 | **fixed 2026-11-11** (section 4bis); today's celebrants stay network-only by decision |

## 4bis. The session refresh no longer gates the boot path's first paint (2026-11-11)

Gap 1 of the [slow-link chantier](../backlog.d/slow-and-weak-links.md#p2---the-slow-link-chantier-no-screen-waits-for-the-network-to-draw-owner-2026-11-10-starts-right-after-1610). The owner's log
of 2026-11-10: at a cold start the access-token refresh took **4 s** on his link while the server
answered in **17 ms**, and the first reads waited on it - the feed, the announcement, help-seen and
the birthday. They must: `apiFetch` awaits `getToken()` before it sends anything and never issues an
anonymous request, so every authenticated read is ALREADY queued behind the one refresh in flight,
and nothing is fired to be retried on a 401. That part is untouched. What was wrong is that the
SCREENS waited for those reads, and each of them had either no local copy or a copy it would not
draw.

| Boot-path screen | What it waited for | Now drawn from | Revalidated by |
| --- | --- | --- | --- |
| Feed, stored first page, on a vault or web unlock | nothing - already drawn before the token since F1/F4 | the account's sealed store | the first page, once the token is there |
| Feed, stored first page, on a **hardware-held** phone ("stay signed in", or the biometric cadence with no prompt due) | the device key, which the native init returned only AFTER the token | the same store, opened with the key read from the keystore before the token (`loginImpl`, the unattended hardware-held branch) | the same |
| The platform announcement | its `GET` | the last answer, per account and per CLIENT VERSION (`ACCOUNT_KEY.pendingAnnouncement`) | the answer replaces it, closing it when the server lists none |
| The help-seen set (`seenHelps.ready`: the guides, the birthday card, the profile-photo prompt) | its `GET`, even with a local copy | the local copy, once a server answer was merged into it on this device (`confirmed`) | the answer merges into it |
| "Has this account entered a birthday" (the feed's birthday card) | its `GET` | one boolean per account (`ACCOUNT_KEY.ownBirthdayKnown`), never the date | the answer replaces it |

**The number that closes a screen: its first paint while the network answers nothing** (vitest, the
token and every read held unanswered):

| Screen | Before | After | Test |
| --- | --- | --- | --- |
| Feed, vault/web unlock | 0 RTT (stored page) | 0 RTT | `routes/posts/page.slowLinkFirstPaint.svelte.test.ts` |
| Feed, hardware-held unattended unlock | never (the key came after the token, then the MLS init) | 0 RTT by construction: one keystore read and one store read, no request - **NO BEHAVIOURAL PROOF YET** | `landingPreviewOrder.test.ts` only (the order, in the source - the read and the token race only on a device); **the Mi 9T first-paint reading is owed** |
| Announcement | never (shown after refresh + 1 RTT: ~4.5 s on the owner's link) | 0 RTT for an announcement already listed | `announcement.test.ts` |
| Help-seen ready (birthday card, guides, photo prompt) | never (~4.5 s on the owner's link) | 0 RTT on a device the server has answered once | `seenHelps.test.ts` |
| Own-birthday fact | never (~4.5 s) | 0 RTT after one answer | `ownBirthday.test.ts` |

**Why each copy may be drawn, and what each one costs.**

- **The hardware-held key is read before the token for the same reason the vault's is**: it is a
  keystore read that asks nobody (`setUserAuthenticationRequired(false)`), so the device is not
  locked and its own store may be drawn - `unlockUnattendedFor` already said so; only the key was
  missing. `deviceKeyB64` stays empty, so the native init still reads the keystore itself and the
  vault write stays skipped; the session's key read compares itself with the early one and accuses
  a difference, and starts no second preview. A prompted keystore read keeps its key behind its
  prompt. A failed early read draws nothing and leaves the refusal to the init, which meets it on
  the login's own path, typed.
- **The announcement copy is drawn only by the client version that asked**: the server owns the
  range comparison, and a copy asked by another version says nothing about this one. A dismissal
  drops the copy, and an answer computed before the "seen" landed does not reopen it. **It waits for
  the version verdict to settle** (`isVersionVerdictSettled`, a fact, not a clock): a below-minimum
  or maintenance gate decided a moment later must never have the modal flash in front of it;
  `/api/version` needs no token, so on a slow link it settles before the refresh does. **A refusal
  (a 5xx, a 403) keeps the copy**, a cost taken knowingly: a non-200 says the ask failed, not that
  nothing waits, so an announcement withdrawn on the server stays drawn from the copy until an
  answer of 200 says "none" - one opening per refusal, each refusal accused at `error`. A 401 never
  gets there: it is a dead session, and the sign-out resets the store.
- **The early hardware-held read is not awaited in line**: the state lookup and the token start at
  once, so a fast link pays nothing; the key is installed before the preview starts, in the same
  continuation, and the login awaits the read before it opens the store and the MLS init. **The read
  is bound to its login attempt** (`earlyKeyRead.ts`): the login's `finally` ends the attempt first,
  and a read resolving after that installs nothing - no key outlives a failed login in memory,
  decided by the attempt's state and never by timing (`earlyKeyRead.test.ts`). Like the
  vault path (the decision of 2026-10-12), it draws the stored feed before the revocation answer,
  and withdraws it if that answer says revoked.
- **The help-seen copy is drawn only once a server answer filled it ON THIS DEVICE**: a new device
  still waits, so it never replays a tour finished elsewhere. Taken knowingly: a help finished on
  ANOTHER device since that answer may start here before the revalidation lands.
- **Today's celebrants are not given a copy.** [birthdays](../birthdays.md) decided the list is held in
  memory only - nothing about another member's birthday is written to the device - so the ring
  appears when the token does. That is the one boot-path read left network-gated, by decision.

**What is left of gap 1:** the dev reading with Chrome DevTools throttling (the audit's method) of
the cold boot after this lands, and the first paint read on the bench Mi 9T, which is the
hardware-held path.

## 4ter. The bell and profiles already opened have a local copy (2026-11-11)

Gap 2 of the [slow-link chantier](../backlog.d/slow-and-weak-links.md#p2---the-slow-link-chantier-no-screen-waits-for-the-network-to-draw-owner-2026-11-10-starts-right-after-1610). The owner's
point: on a weak link the app is WORSE than with no network, because a screen with no copy waits for
an answer while offline it draws from local state. Three screens were named.

| Screen | Local copy | Drawn | Revalidated by |
| --- | --- | --- | --- |
| Pour toi | **already there**: the feed's stored first page, slot `feed:foryou` (the same store as every bare tab, section 4bis); no new work, one more first-paint test (`routes/posts/page.slowLinkFirstPaint.svelte.test.ts`) | at mount, with no token | the first page |
| The bell (`/notifications`, the dropdown, the badge) | the newest 50 notifications, slot `copy:bell` | when the account's key is in hand, at once | `postNotifStore.load`; the answer replaces the list |
| A profile already opened | the last 12 profiles opened, newest first, slot `copy:profiles`: the public profile fields, associations and role history | when the page mounts and the key is in hand | the profile read, as before |

**One mechanism, `lib/localCopies/localCopyStore.svelte.ts`.** A slot of the account's sealed
`feed_pages` table (the feed's and the peer-name directory's table), sealed under the DEVICE KEY, an
envelope repeating `owner`, `epoch` and `slot`. **Its lifetime is the peer-name directory's epoch**:
ended only by a sign-out or a change of account (`endPeerNames`); a copy of another account, another
slot, an ended epoch or another shape is deleted unread; an unreadable one is deleted; a store that
failed to open keeps the row. The gate is the feed's (`feedStoreAccess`), bound in the root layout
beside the directory: **a locked device draws nothing**, and `localCopiesOpenFor()` is reactive so a
screen drawn before the bind reads again when it opens. Never localStorage, except the epoch id.

**Rules each screen keeps.**
- *Never a spinner over a copy, and a failed revalidation keeps the copy*, logged at `warn` (a
  transport failure on the bell stays the quiet once-per-spell line). A 404 on a profile is an
  ANSWER: the copy is forgotten and the error drawn.
- *A copy holds no verdict about the reader.* A profile drawn from the device has its follow button
  and its block entry disabled until the read answers: the follow status and the block flag are never
  stored, and the profile's `posts` and entourage (other people) are not kept either.
- *The bell page's "new" band* is the union of what the copy said was unread and what the answer
  says, so a row seen as new is not demoted by the answer; the read receipt still goes only after the
  answer (`markAllRead` on the server's list).
- *Bounded*: 50 notifications, 12 profiles; a profile reopened moves to the front, the oldest leaves.
- *Feed churn does not touch them.* The feed deletes only its own keys (`deleteFeedPages('feed:')`, on every new feed epoch and on a bad feed page - routine events), so `copy:*` and the peer names survive. A PIN change passes no prefix and drops every page; the stores seal what they hold in memory under the new key.
- *Typed extras.* `readProfileExtras` returns `{ answered, value }` per section: a section whose read failed keeps the copy's list on screen and in the store, never an empty stand-in. Only an ANSWER (the account is gone) withholds a copy; a transport failure landing before the copy read does not.
- *The account is taken before the request.* The bell captures the signed-in account before its read and drops an answer that lands after a switch; the lists are emptied at a sign-out (`onPeerNamesEnded`), and a write refuses unless the device is still signed in as the bound account. The read receipt waits for an answer, and only the 50-row page seals, only when it changed.

**What was measured (vitest, every read held unanswered; the number that closes a screen).**

| Screen | Before | After | Test |
| --- | --- | --- | --- |
| Pour toi, hardware-held or vault unlock | 0 RTT (stored page) | 0 RTT | `page.slowLinkFirstPaint.svelte.test.ts` |
| Bell page, a list seen before | never (spinner until the list read, one RTT after the token) | 0 requests for the paint | `routes/notifications/page.localCopy.svelte.test.ts`, `postNotifStore.copy.svelte.test.ts` |
| A profile opened before | never (header after the profile read: 2.0-4.2 s on the audit's links) | 0 requests for the paint | `routes/profile/[id]/page.localCopy.svelte.test.ts`, `profileCopies.test.ts` |

**NOT measured here:** a DevTools-throttled dev read or a phone read - the numbers above are the
tests' own, the model of the owner's link, not a clock. Owed on a pre-release: the Mi 9T and the
iPhone cold start on a shaped link (bell, a profile seen yesterday), and the hardware-held key path
for the bell (its key arrives before the token only since gap 1).

**Left, taken knowingly.** The entourage is not kept; today's celebrants stay network-only.

## 5. The tools, and where they live

Both are scratch instruments rather than committed gates - they drive a phone that is not in CI.

- **`shaper.mjs`** - `bun shaper.mjs <listen> <upstream> <rttMs> <kbps> [lossPct]`, then
  `adb reverse tcp:8081 tcp:<listen>`. Every chunk waits half an RTT, then occupies the link for
  `len / bandwidth`, so a later chunk queues behind an earlier one as it would on a narrow pipe.
  Loss is expressed as a **dropped connection**, which is what a mobile radio does to a socket.
- **`cdp.mjs`** - a minimal Chrome DevTools Protocol driver over
  `adb forward localabstract:webview_devtools_remote_<pid>`. Note that
  `Page.addScriptToEvaluateOnNewDocument` registrations die with the client session, so a probe and
  the reload it is meant to observe must happen in ONE invocation.

See also: [design-reference](design-reference.md), [posts](modules/posts.md),
[chat](modules/chat.md), [architecture](architecture.md).
