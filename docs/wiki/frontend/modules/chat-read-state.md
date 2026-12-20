# Chat read state - the read point, and how it moves between devices

Purpose: how the chat decides what a reader has read, derives a conversation's unread count from that read point, and moves "read" between the devices and tabs of one account. It is not the display rules of the badges (see [chat-unread-counts.md](chat-unread-counts.md)) and not the privacy contract of receipts (see [read-receipt-privacy](../../read-receipt-privacy.md)).

**Where the code is:** `frontend/src/lib/utils/chat/readState.ts` (read logic), `tabReadRelay.ts` (cross-tab relay), `resumeOpening.svelte.ts` (resume gate); full table below.

## Where it lives

| What | Where |
| --- | --- |
| Read point, count derivation, own-read advance, undated repair, mark ceiling | `frontend/src/lib/utils/chat/readState.ts` (`countingReadPoint`, `derivedUnreadCount`, `withOwnReadAdvanced`, `withUndatedRowsRead`, `serverMarkCeiling`, `isUnreadForUser`) |
| Boot count (published before the replay) | `frontend/src/lib/utils/chat/conversations.ts` (`INITIAL_MESSAGES_PAGE`, `[RESTORE] unread census`), `frontend/src/lib/composables/useConversations.svelte.ts` (`publishBootCount`) |
| Local read seed, written by the store migrations | `frontend/src/lib/db/sqliteMigrations.ts` (`CONVERSATION_LOCAL_READ_SEED_FILL`, `CONVERSATION_LOCAL_READ_SEED_VALUE`), `frontend/src/lib/db/sqlite.ts`, `frontend/src/lib/db/indexeddb.ts` (`seedLocalReadPointsInUpgrade`) |
| Incoming read frames | `frontend/src/lib/mls-client/messagePipeline/systemMessageHandler.ts` (`read_watermark`, history bundle step 0), `.../channelEventHandler.ts` (`channel.read`) |
| Tab channel relay of read state | `frontend/src/lib/utils/chat/tabReadRelay.ts` (`routeTabReadEvent`, `tabEventIsAddressedHere`), called once from `frontend/src/lib/components/layout/ChatBackgroundService.svelte` |
| Salon counts and their stamps | `frontend/src/lib/utils/chat/salonUnread.ts` (`reconcileSalonUnread`, `noteSalonOpened`), `salonReadMarkQueue.ts` (`noteSalonMarkFromAnotherTab`), `arrivalRuntime.ts` (`conversationBeingRead`) |
| Foreground as state, resume gate | `frontend/src/lib/utils/appForegroundState.svelte.ts`, `frontend/src/lib/utils/chat/resumeOpening.svelte.ts` (`createResumeReadGate`), `.../pageNotificationTap.ts`, `frontend/src/lib/mobile/chatLinkTarget.ts` |
| Leave-time delivery on iOS | `frontend/src/lib/utils/backgroundFlush.ts` (`holdWhileLeaving`), `frontend/src-tauri/src/commands/background_flush.rs`, `frontend/src-tauri/gen/apple/Sources/canari/canari_push.mm`, `canari_ios.mm` |
| Push rows | `frontend/src/lib/utils/chat/fcmMemoryMerge.ts`, `frontend/src/lib/composables/useMessaging.svelte.ts` (`storedBodyVerdict`, `settleStoredBodies`) |
| The receipt effect (what marks the open conversation) | `frontend/src/lib/components/MainChatPage.svelte` |

## How it works today

### Two marks, one count

A reader's read point is two maps on the conversation: `readWatermarks` (stamped clock, the author's) and
`serverReadWatermarks` (the server's clock). A message is read when either covers it (`isCoveredBy`).
`unreadCount` (list tile, nav dot, tab title, favicon) is a counter kept BESIDE the marks, so it moves only
through functions that move both. The thread's own divider and scroll-button count read the watermark.

### The unread count is derived from durable state at every load

`unreadCount` is not persisted. At a cold start the count is rebuilt in this order:

1. `loadExistingConversations` assigns every row `derivedUnreadCount`: the held messages that `isUnreadForUser` calls unread at `countingReadPoint`.
2. The count is published as soon as the stored page is read (`publishBootCount`), online or not, before the archive replay.
3. It is published again after the replay (and after a failed one) from what is held. Rows are only added, so the count rises for what the replay brought and only a mark lowers it.
4. A row that is not `active` (removed, pending) derives 0, because the receipt effect refuses such a row and nothing could ever clear a badge given to it.

The live writers ask the same point, so a `+1` they add is what the next load re-derives:

- writers: `mergeFcmMessagesIntoConversations`, both add paths of `useMessaging`, the `history_bundle` recount;
- readers: `applyNativeReadWatermarks` (`readWatermarkCache.ts`), the "already read here" check before a banner, the scroll-down pill;
- salons ask it too: with no mark of the reader's, a salon does not count, on this device, a row older than the reader's own newest post; the server's count (merged at a reconnect, see [chat-unread-counts.md](chat-unread-counts.md)) still does.

### The read point - one clock, the server's

`countingReadPoint` returns `{stamped, server, source}`:

| What applies | Server point | Source |
| --- | --- | --- |
| a saved mark in either map | the saved server mark, max the local seed | `saved` or `seed` |
| no saved mark, an own message the server dated | that message's server time, max the seed | `own` |
| nothing | 0: every foreign message counts (a first contact IS unread) | `none` |

An own row not yet dated (queued) implies nothing. The own-message rule uses the server's time, never the
author's, so two phones' clocks cannot decide it.

### The local read seed

`conversations.local_read_seed` (same field in IndexedDB) is a per-conversation LOCAL point: the newest
server time among that conversation's own stored messages, written by the store migration that adds the
field (SQLite v20, IndexedDB 14), before any code of that build stores a message. It exists so that the
upgrade does not light up a page of unread on every row an older build never marked.

- It is local: neither mark map moves, no receipt or frame is sent, no bundle carries it, a backup import
  keeps what the backup held. A row the build inserts is born `0`; a save that does not state the field keeps
  the row's value.
- The migration cannot decrypt (`serverTimestamp` is inside the encrypted payload), so it reads the plain
  ORDER KEY (`order_at` / `orderAt`). A row whose order key equals its `timestamp`, or whose order is
  provisional (`order_pending` / `orderPending`), is undated and skipped; a row with nothing dated seeds 0.
- It is idempotent: the SQLite fill writes only NULL rows, the IndexedDB walk only rows holding no number.
- Accepted limits: a backup exported before the column, or a downgrade then re-upgrade, leaves rows with no seed (a row with no saved mark then shows up to one page, `INITIAL_MESSAGES_PAGE` = 60, unread); an IndexedDB store below version 12 seeds 0 (nothing dated).
- The count is a lower bound: it is taken over the rows HELD (the stored page merged with what arrived live),
  so more than a page unread shows a page until the conversation is opened.

History bundles count only past the read point: the bundle carries the read marks (step 0 of
`history_bundle`, persisted before the messages); a bundle answering an ask (`addOnly`) carries none and its
rows count past the point above.

### Moving my own read point

`withOwnReadAdvanced(convo, userId, at, clock)` is the one way the own mark moves. The watermark rises and the count becomes `min(count, still-unread at the new watermark among held messages)`: a message newer than the read stays counted, and a message this device has not loaded cannot raise the count.

Callers:

- the DM self-read (`read_watermark`);
- the salon self-mark (`channel.read`, whose context carries `userId`);
- the optimistic mark of the open conversation (which also publishes `conversation_read` to other tabs);
- a follower tab reading a leader's arrival for the conversation it has open (counted 0, the live path's `isConversationOpen` rule).

`clock` is `server` for a DM or group mark and a frame that carried `serverAt`; `stamped` for a salon mark, an older client's bare `at`, and the native shade's.

### The census - every path "read" travels by

`readSync.devices.test.ts` drives three conversation stores through the REAL handlers (`handleSystemEvent`, `handleChannelEvent`, the tab channel): `A` and `B` two devices of one account, `B2` a second tab of `B`.

| Path | Mechanism |
| --- | --- |
| DM or group read on A -> B, live, or B catching up from a pending pull | `read_watermark` reaches every leaf, own devices included; `withOwnReadAdvanced` follows the mark |
| salon read on A -> B | `channel.read` (audience includes the reader); the count falls whether or not B holds the rows |
| salon, B reconnects | `unread-counts`, merged; the salon B is READING is skipped (see rules) |
| shade "mark as read" -> the phone's own badge (Android) | `read_watermarks.ndjson`, merged at login and at resume |
| Android resumed on an open conversation | `appForegroundState` re-runs the receipt effect on the foreground edge |
| iOS resumed on an open conversation | the shell publishes the same `canari:foreground` edge; `visibilitychange` also fires |
| any read -> a FOLLOWER tab | `read_state` on the tab channel |
| salon counts re-read by the leader -> a follower | `unread_counts` on the tab channel |
| a read in one tab -> the other tab's thread | `conversation_read` carrying `mark` |

### Tab channel (leader-gated)

A follower tab opens no socket, so the leader relays read state. `routeTabReadEvent` is the ONE router
(called once by `ChatBackgroundService`, after the account gate): every tab applies `conversation_read`; a
leader ignores the two events only a leader sends.

- `read_state`: ONE moved mark `{userId, at, clock}` whenever a RECEIVED event moved it (`read_watermark`,
  `channel.read`, each entry of a restated bundle). A follower merges it by `max`, recounting its badge only for its own mark.
- `unread_counts`: the salon counts a server answer moved, each with the leader's OWN mark of that salon when
  it applied it. A follower skips the salon it is reading and any whose own mark is newer than the leader's.
  Values that are not counts are refused and logged.
- `conversation_read` carries the reading tab's `mark`; the receiver advances its own watermark with it. A bare
  selection carries none and only zeroes the badge. For a salon it also stamps the receiver's counts
  (`noteSalonOpened`, `noteSalonMarkFromAnotherTab`): a counts request already on the wire was counted before
  that read, so its answer neither applies to that salon nor is joined by a later caller.
- Every conversation event is STAMPED with the publishing tab's account; `tabEventIsAddressedHere` drops a
  mismatch first. An UNSTAMPED event (`account` absent) is accepted, an empty stamp (a signed-out tab) is
  dropped. The leader lock stays global ([sessions](../../sessions.md)).
- `conversationBeingRead` (`arrivalRuntime.ts`): both callers of the server count get the salon being READ,
  never the bare selection.



### The foreground as state, and the resume that opens something

The receipt effect marks what is on screen only while the app is in the foreground.

- Android: the foreground is state (`appForegroundState.svelte.ts`, following the `canari:foreground` event the activity dispatches), so the transition re-runs the effect.
- iOS publishes the same contract: `canari_ios.mm` writes `window.__canariForeground` and dispatches `canari:foreground` on the background/foreground pair and after every page load (`CanariPublishForeground`). It leaves at `didEnterBackground`; it comes back when the resume COMPLETES, one notification-center round trip after the `didBecomeActive` that ends it (`g_resumePending`).
- A `didBecomeActive` with no resume pending publishes nothing.
- Both shells share one contract, asserted by `frontend/src/lib/utils/appForeground.contract.test.ts`; `onAppScreenChange` reports one edge per transition.

**A resume that opens something does not read what was left open.**

1. The shell sends the link WITH the edge (`detail.opening`; Android takes it in `onNewIntent`, which precedes `onResume`; iOS notes it with `CanariNoteResumeOpening` while the resume is pending).
2. The page records in that same dispatch that the conversation on screen (X) is HELD. `createResumeReadGate` is the one wiring the receipt effect and `isReadingConversationNow` both ask. A tap for X itself holds nothing; a plain resume still marks X.
3. The hold ends on an event, never a clock:
   - the selection moves;
   - Y's landing ends in `notifNav` (released or abandoned; a landing for ANOTHER conversation keeps X held);
   - a page link navigated (`noteOpenNavigated`);
   - the open was routed nowhere (`noteOpenRoutedNowhere`, called by every non-routing branch of `frontend/src/lib/mobile/appLinkRouter.ts` and the tap code);
   - the app left again, or the resume carried no link.

The router's outcomes arrive before OR after the edge, so each is a sequence snapshotted when the app LEAVES the screen: at the edge an outcome counted since the leave is this open's, one counted after ends the hold.

A tap on a notification the PAGE raised follows the same rule:

- Android: an ordinary chat link.
- iOS: the shell sends `PAGE_NOTIFICATION_OPENING` and the hold waits for the landing `routePageNotificationTap` publishes, but ONLY while the page's tap listener is registered (`notePageTapsRoutable`, set by `armPageTapListener` once the plugin's `onAction` registration RESOLVED). Otherwise the resume holds nothing and warns `page notification tap lost`.

The chat link is parsed in one place, `frontend/src/lib/mobile/chatLinkTarget.ts`.

### A read made as the iPhone leaves

The off-screen handler of `MainChatPage` runs its delivery (debounced mark, owed salon and DM marks, outbox flush) under `holdWhileLeaving`:

1. It asks the shell for a `canari-leave-flush` background task BEFORE the work (`begin_background_flush`).
2. It ends the task when the work SETTLES (`end_background_flush`). There is no timer; the only other end is iOS's expiration (logged as an ERROR), and the durable mark leaves with the next one.
3. Off iOS the work runs unwrapped.

Whether iOS keeps the WebView process running under the hold is read on hardware (check LF in [device-checks-native](../../device-checks-native.md)).

### A read made before any server time is known is held, not dropped (2026-12-20)

On a first boot with no network `serverTimeSeen` is 0 and `serverMarkCeiling` answers 0 ("nothing known,
nothing moved"), so the receipt effect of `MainChatPage.svelte` could not raise the mark: opening the
conversation cleared its badge in memory only, and the boot restore (`publishBootCount`) then derived the
count again from the marks held and put the badge back. Found through the `chat-open` visual diff flake
([demo-mode](../demo-mode.md#the-demo-states-a-server-time-or-a-read-can-never-stick-2026-12-20)).

- **The reading is held** (`serverClock.ts`: `holdReadForServerTime`, per account and conversation, memory
  only) when `readBlockedByMissingServerTime` says the mark is blocked by the missing clock and by nothing
  else. The effect registers ONE `onFirstServerTime` wake-up; the first `noteServerTime` from 0 runs it, the
  effect runs again and marks as it always does. No second path to the mark exists.
- **The restore leaves the badge down** while the hold stands: `publishBootCount` keeps the row's in-memory
  count and says so at debug (`readHeldForServerTime`).
- **The hold ends** when the mark moves (the effect's next run), or when the reader leaves the conversation.
  A reader who leaves before any server time arrives drops the hold; a later restore then counts as before
  (the stated limit: the first frame or response states a time within seconds of a connection).
- Pinned by `serverClock.test.ts` (hold, one wake, cancel, a throwing waiter, blocked then moves) and
  `restoreUnreadCount.test.ts` (a held read is not re-badged; released, it is; another conversation is not
  held).

### Undated push previews

The iOS notification extension writes its cache entry with NO `serverTimestamp` (Android's carries it), so the
preview row `consumeFcmCache` stores is undated. Two consequences are handled:

- **The upgrade copies the frame's server time.** When the real frame replaces the preview and memory shows
  nothing of the row, `storedBodyVerdict` carries the arriving frame's `serverTimestamp` (`newMsg` for a live
  frame, `pm` for a batch) and the write stores `frame ?? row`, like the in-memory `mergeMessageUpgrade`.
- **A row already stored undated is repaired by the next reading.** Nothing durable can tell a stranded undated
  read row from an unread one, so `withUndatedRowsRead` raises `localReadSeed` to the newest counted foreign
  undated row, and the open conversation's effect in `MainChatPage` persists it before its `target <= held`
  return. The seed is set only by a real reading (not an idle window), of rows this device HOLDS, and only for
  a row whose author-clock key the server has already reached (`serverTimeSeen`). A row above everything the
  server has said stays counted until a dated row arrives.

### Rows received as notifications

A message received as a push is stored as a preview and upgraded in place when the frame arrives. The upgrade
re-reads the conversation after the awaited store read (the write must never put back a thread drawn from a
stale snapshot; `useMessaging.upgradeSnapshot.svelte.test.ts`) and lands the body onto the CURRENT row
(`mergeMessageUpgrade`, pending mutations re-folded); a row that is no longer a preview is left as it is. The
thread's growth and entry behaviour under such upgrades is in [chat-thread-scroll.md](chat-thread-scroll.md).

### Routes that matter here

`/chat` and `/communities` host the one chat page (conversation list plus the open conversation; `/communities`
is the community mode); `/c/join/[token]` and `/g/join/[token]` accept an invite link. There is no per-
conversation URL: a conversation is opened by publishing its group id to `notifNav`, which is why a
notification tap works from any route. Links and the selection compare through `resolveConversationKey`
(a link carries a GROUP id, the selection a MAP key).

## Rules in force

- **A count only ever falls through a mark, and is derived from durable state at load** - never from what
  arrived this session, because a count that only the storing session saw is 0 after the process dies. Owner:
  `derivedUnreadCount`, `restoreUnreadCount.test.ts`.
- **Every move of the own read point goes through `withOwnReadAdvanced`** - because a watermark moved without
  the counter left tile, dot and title stuck. `readState.test.ts`, `channelEventHandler.read.test.ts`,
  `systemMessageHandler.readState.test.ts`.
- **Every writer and reader of `unreadCount` asks `countingReadPoint`** - because two points disagree and a
  shade hand-off with a lower point raised a badge on a read row.
- **The seed is written inside the store migration, per row, and only read by the restore** - because an
  app-level order (seed after or before the boot pull) must be proven against every writer, while a migration
  holds by construction. `localReadSeedStore.test.ts` (both backends, run twice, queued write during upgrade).
- **The seed is never a mark and never sent** - because a mark is merged by `max` and trusted by every device.
- **The mark is bounded by `serverMarkCeiling`** - because a fast author clock or relayer would otherwise cover
  messages not yet received, for good.

- **Nothing is marked that is not on screen** - because the receipt effect reads the foreground state; a resume
  opening Y never reads X (`resumeOpening.svelte.test.ts`, `resumeOpening.pageTapListener.svelte.test.ts`).
  Privacy door: [read-receipt-privacy](../../read-receipt-privacy.md).
- **The resume hold ends on an event, never a clock** - because a timer's wrongness would mean marking a
  conversation nobody looked at.
- **Compare keys, not ids, between a link and the selection** - because compared raw, a DM's own notification
  held X for good. Owner: `resolveConversationKey`.
- **A follower tab merges, never asks** - because only the leader has a socket; a follower skips a salon it is
  reading and any salon whose own mark is newer than the leader's answer (`tabReadRelay.wiring.test.ts`).
- **A selected salon that is not READ still takes the server's count** - because `reconcileSalonUnread` skips
  only the salon being read (`conversationBeingRead`), and a selection is not a screen
  (`arrivalRuntime.beingRead.test.ts`).
- **Tab events from another account are dropped** - because a `conversation_read` from it would advance this
  account's watermark (`tabEventIsAddressedHere`).
- **The foreground is published by both shells on the background/foreground pair, not the ACTIVE pair** -
  because a read on screen must not stop counting under a system sheet; `appForeground.contract.test.ts`.
- **A delivery on leaving is held by a native background task, not a timer** - because a clock would only guess
  when the work is done (`holdWhileLeaving`, `backgroundFlush.test.ts`).
- **A stored preview's upgrade takes the frame's server time** - because an undated row bounds the mark below
  the peer's newer row and the boot derivation re-counts it every launch
  (`useMessaging.catchupUpgrades.svelte.test.ts`).


## How to verify

- `readSync.devices.test.ts`, `tabReadRelay.wiring.test.ts`, `arrivalRuntime.beingRead.test.ts`,
  `readState.test.ts`, `restoreUnreadCount.test.ts`, `localReadSeedStore.test.ts`, `fcmMemoryMerge.test.ts`,
  `useMessaging.unreadReadPoint.svelte.test.ts`, `resumeOpening.svelte.test.ts`,
  `appForeground.contract.test.ts` (`cd frontend && bun run test <file>`).
- Log lines: `[RESTORE] unread census: ...` once per load (it lists the short ids of conversations carrying a
  badge; per row, at debug, the count and the point that decided it: `saved`, `seed`, `own`, `none`);
  `[SQLITE] Migration v19->v20`, `[IDB] Migration v13->v14` (rows seeded);
  `[FCM_CACHE] message <id> is already covered by the read point - no badge`; `[RESUME-OPEN] page
  notification tap lost`. iOS shell: `didBecomeActive: awaiting the notification-center round trip` then
  `round trip answered: publishing the foreground edge`; a tap's line must come BEFORE the second one.
- On hardware: [device-checks-native](../../device-checks-native.md), [device-checks-push](../../device-checks-push.md).

## See also

[chat-unread-counts.md](chat-unread-counts.md), [chat-inbound-pipeline.md](chat-inbound-pipeline.md),
[chat-history-pooling.md](chat-history-pooling.md), [chat-channels-and-membership.md](chat-channels-and-membership.md),
[chat-thread-scroll.md](chat-thread-scroll.md), [chat.md](chat.md),
[read-receipt-privacy](../../read-receipt-privacy.md), [sessions](../../sessions.md).
