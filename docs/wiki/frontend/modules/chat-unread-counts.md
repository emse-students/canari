# Chat unread counts and badges

What this is / where the code is: the badge arithmetic lives in `frontend/src/lib/utils/chat/salonUnread.ts` and `utils/unreadTotal.ts`, with the server count in `apps/social-service/src/channels/channel.service.ts` (`listUnreadCounts`).

Purpose: how the app counts unread messages for a conversation, a community and the whole app, and which gestures clear a badge. It is not the read-point synchronization between devices (see [chat-read-state.md](chat-read-state.md)) and not the read receipts other people see (see [read-receipt-privacy](../../read-receipt-privacy.md)).

## Where it lives

| Piece | File |
|---|---|
| Server count, merge, mute and mention sets, "uncounted arrival" ask, community clear bound | `frontend/src/lib/utils/chat/salonUnread.ts` |
| Per-salon count and the rail dot (pure reductions) | `frontend/src/lib/utils/unreadTotal.ts` (`channelUnreadCount`, `communityHasUnread`, `totalUnreadMessages`) |
| "Is the reader looking at it" predicate | `frontend/src/lib/utils/chat/arrivalVisibility.ts` (`readerIsReadingConversation`, `isMessagingRoute`), runtime facts in `utils/chat/arrivalRuntime.ts` |
| Read point, scroll-to-bottom count | `frontend/src/lib/utils/chat/readState.ts` (`countUnreadForUser`, `countUnreadBelow`, `pillCountingPoint`, `watermarkAfterReading`), `components/chat/ChatArea.svelte` |
| Mark all, Discussions | `useConversations.svelte.ts` (`markAllDiscussionsRead`), `utils/chat/discussionsRead.ts` (`withAllRowsReadLocally`, `saveClearedRows`) |
| Mark all, Communities and one community | `useChannelWorkspaces.svelte.ts` (`markAllCommunitiesRead`, `markCommunityRead`, `hydrateJoinedCommunity`) |
| UI | `components/sidebar/Sidebar.svelte`, `SidebarMarkAllReadButton.svelte`, `CommunityRailMenu.svelte`, `actions/longPress.ts` |
| Server | `apps/social-service/src/channels/channel.service.ts` (`listUnreadCounts`, `clearWorkspaceUnread`, `floorUnreadAtGrant`), `channels.controller.ts` |

All frontend paths are under `frontend/src/lib/` unless written in full. The server half is described in [social-service-channels](../../services/social-service-channels.md#read-marks-and-unread-counts).

## How it works today

### Two kinds of conversation, two counters

A DM, group or self thread counts locally: foreign rows newer than the read point (`countUnreadForUser`), with a count-only `localReadSeed` that raises the cover without moving any mark. A salon does not keep its messages on the device, so its badge is the server's count plus what arrived live.

### A salon's badge: the server counts, this device merges

`GET /api/channels/unread-counts` (`listUnreadCounts`) answers `{ asOf, counts, muted, mentionsOnly, lastAt, lastId }`. For each salon the caller may read, it counts the rows that are not `silent`, not the caller's own, and newer than the latest of: the caller's read mark, the caller's private `clearedMarks` entry, the caller's membership date and `UNREAD_TRACKED_SINCE_MS` (a floor, so history older than read marks is not called unread). Comparisons are on whole milliseconds. `asOf` is taken right before the count, on the server clock.

The client asks (`reconcileSalonUnreadFromServer`) after every community load and every return of the socket.

**An event that names a salon re-reads that salon alone (2026-12-22).** `GET /api/channels/:channelId/unread-count` answers the same shape for one salon, and `reconcileSalonUnreadFromServer({ only })` applies it: only that salon's count, level (`muted`/`mentionsOnly`), activity time and last-message proof move, never another salon's (the batch zeroes every salon it does not name; a one-salon answer must not). The per-salon request never joins the batch on the wire nor offers itself to one, and its `asOf` bounds only its own salon in `communityUnreadUpTo` (`salonAppliedAsOf`), never the account-wide `lastAppliedAsOf`. Callers, enumerated: the community load, the stream coming back and a refused clear read the BATCH (no salon is named, or many); an arrival that could not be opened, and a `channel.unread.cleared` frame whose `cleared` map names exactly one salon, read ONE salon (`refreshSalonUnreadFor`); a frame naming several salons (the usual community clear) is one batch, cheaper than a request each. No TTL, no clock. Tests: `salonUnread.test.ts` ("one salon"), `useChannelWorkspaces.svelte.test.ts` ("which unread read an event asks"). `reconcileSalonUnread` then sets each salon's count to:

`server count + live rows with serverTimestamp > asOf that are unread and would count`

Both sides of the `asOf` comparison are the row's `createdAt` (`ChatMessage.serverTimestamp`), so no device clock enters the merge. It is a sum, not a max.

Skipped or special cases, all decided by an order counter (`ticks`), never by a timer:

- The salon being read (`conversationBeingRead`) is left to the receipt effect.
- A salon opened after the request began (`noteSalonOpened` stamps `openedAtTick`) is skipped: its mark is on its way and the answer was counted before it.
- A level chosen here after the request began (`noteSalonNotificationLevel`, `levelNotedAtTick`) wins over the answer's `muted` and `mentionsOnly` sets.
- The request is shared while in flight, and joined only when no salon read mark reached the server since it was sent (`salonMarksDeliveredCount`). Owed marks are flushed first (`settleOwedMarks`).
- A failure warns with `[UNREAD]` and leaves counts as they were.
- A follower tab receives the moved counts from the leader tab (`publishUnreadCounts`), each with the mark it was counted against.

### The community dot

`Sidebar.svelte` draws a dot beside the rail button (a sibling, because the button clips its avatar). It is derived, never stored: `communityHasUnread` asks `channelUnreadCount` for every salon, the same function the salon row's badge uses, over the live `conversations` map. There is no mute filter in it because a muted salon is already zero at the source.

### Notification level and what counts

A salon's level is `all`, `mentions` or `none` (a push preference, see [chat-delivery-notification-preferences](../../services/chat-delivery-notification-preferences.md#a-conversations-notification-level)).

| Level | Server count | Live tally |
|---|---|---|
| `all` | every countable row | every arrival |
| `mentions` | only rows with a `channel_unread_mentions` entry for the member, or `@tous`, or rows older than the `mentionsTracked` flag | only arrivals that name the member (`salonArrivalCounts`) |
| `none` | the salon is left out; its id is in `muted` | none; `reconcileSalonUnread` forces the count to 0 |

`isSalonMuted` is read by both live arrival paths in `useMessaging`. Muting silences, it does not read: unmuting brings back what arrived meanwhile, because muting never moves the read mark. A badge already on screen when the level changes falls at the next count. An older server sends no `muted` or `mentionsOnly`, and nothing is then narrowed.

Read-receipt settings do not enter any count.

### Membership notices

The "member added" row is an encrypted row, so the server cannot tell it from a message. Its only writer (`inviteMemberToChannel`) sends it `silent`, the flag `listUnreadCounts` skips, so it neither counts nor rings phones. `listMessages` returns silent rows of a salon without a body so a salon holding only notices still shows them. A notice sent by an older client still counts until a mark reaches it.

### A read mark must be able to cover a notice

`watermarkAfterReading(msgs, current, includeSystem)` skips system rows by default, because a DM's notice is stamped by this device's clock and cannot bound a read. For a salon, `includeSystem` is true (`readMarkTarget` passes it; the salon `serverAt` includes system rows too), because a salon's notice is a server row dated by the server and the server counts it until a mark reaches it. Without this, a salon ending on notices could never be marked read. Test: `readState.test.ts`.

### A message that arrives before its seed

A salon granted, or a community joined, a moment ago may not yet hold the key seed of the messages sent right after: the frame cannot be opened, is reported unreadable and is dropped, and the repair's history load never touches `unreadCount`. So the frame states in the clear what the count needs (`senderId`, `silent`); an unopened frame from another member that is not silent calls `onSalonArrivalUncounted` (`mls-client/messagePipeline/channelEventHandler.ts`), which runs `noteUncountedSalonArrival` and asks the server for THAT salon's count (`refreshSalonUnreadForUncountedArrival`, one request to `GET /api/channels/:id/unread-count`, not the batch).

- It is not a local `+1`: a tally of rows nobody can show yet would need its own ledger against a re-delivered frame and the repair's load, and the server's count already is that ledger.
- The request never joins one already on the wire (a per-salon request is always its own), because that one may have been counted before the row existed.
- A burst costs at most two requests PER SALON: the one running, and one more if an arrival came during it (a flag and a loop, one ledger per salon in `uncountedAsks`).

### A community joined in-session is listed whole

`acceptWorkspaceInvite` publishes one `channel.member.joined`, for the first public salon only. For a community this device has never seen (`isCommunityUnknownToEvent`, read before the placeholder is made), `ChatBackgroundService` calls `hydrateJoinedCommunity`:

1. One `loadChannelWorkspacesFromBackend`, the path a reload runs: it registers the community, enters the groups and lists every salon the member may read, private ones included.
2. It replaces `registerJoinedChannel` for that event; a known community still takes `registerJoinedChannel`.
3. A load already in flight answered before the join, so one more listing is owed in that load's `finally` (a flag, not a timer).

### A salon's badge starts at the grant

A private salon handed to a member counts only what is posted after access was granted; its past stays readable. Every write that lets someone see a salon's past raises that person's private floor `channel_members."clearedMarks"[salon]` to the grant instant, in the grant's own transaction (`ChannelService.floorUnreadAtGrant`):

- a grant (`grantPrivateChannelAccess`: an accepted invite, an admin join, a member added from the panel);
- an access rewrite that adds a name to a private salon, and a private salon made public (every member it did not name; `anyoneGains` in the rewrite).

Making a public salon private floors nobody. Properties of the floor:

- It is the same column "mark all as read" raises, so it claims nothing public: the "Lu par" read mark does not move, and `listUnreadCounts` already reads it.
- It is taken on the database clock (`clock_timestamp()`), the clock that stamps `createdAt`, one millisecond below the grant, because the count keeps a row only when its whole millisecond is above the floor; the worst case is one past row counted, never a message hidden.
- It is only raised (`GREATEST`); a revoke leaves it, a re-grant raises it again.

Locks: the grant reads the grantee's membership row `FOR UPDATE` and the rewrite locks membership rows in id order. Tests: `channel-grant-unread-floor.integration.spec.ts`, `channel-access-announcement.spec.ts`, `distribution-group.spec.ts`.

### A selection is not a screen

`selectedContact` is a global singleton and navigation clears it only between `/chat` and `/communities`, so a salon stays "selected" across `/posts` and every other page. "Selected" is a fact about the store; "open" is a fact about the screen. `readerIsReadingConversation` joins them, true when all hold:

1. the conversation is selected;
2. the app is in front;
3. the route draws a conversation (`isMessagingRoute`: `/chat`, `/communities` and their children).

`arrivalRuntime.ts` gathers the runtime facts once; the live arrival path, the batch path and the follower-tab mirror all ask it, and `readerCanSeeArrival` (tone and notification) reuses it.

| Situation | Local count | Server read mark | Banner signal to other devices |
|---|---|---|---|
| click a salon | cleared | at once, then one trailing mark per 2 s window, only if focused, visible and foreground | once, if the newest foreign message is new |
| arrival, salon being read | stays 0 | via the receipt effect, same guard | once per message |
| arrival, salon selected but not being read (other page, hidden tab) | +1 | none | none |
| arrival, another salon | +1 | none | none |

The banner signal follows the reading: the receipt effect signals the account's other devices only if the newest foreign message was not already signalled (`claimChannelReadSignal`; an own send never signals). `isChatRoute` names `/chat` only, so on `/communities` an arrival in an unselected salon plays no tone. Tests: `arrivalVisibility.test.ts`, `useMessaging.staleSelection.svelte.test.ts`.

### Mark all as read (the Discussions and Communities lists)

`SidebarMarkAllReadButton` is an icon button (`CheckCheck`, same box as the "+") in the sidebar header, never a list row: Discussions put it in `SidebarHeaderControls`, Communities beside the settings cog. It is always rendered, `disabled` while nothing is unread. It sends **no receipt**. Test: `Sidebar.markAllRead.svelte.test.ts`. Decisions: [one local action per list](../../decisions/2026-12-09/mark-all-read-is-one-local-action-per-list.md), [a header icon](../../decisions/2026-12-10/mark-all-read-is-a-header-icon-not-a-list-row.md).

- **Discussions** (`markAllDiscussionsRead`): raises each DM, group and self thread's `localReadSeed` over the unread rows it holds (an undated row only up to the server time seen, `serverTimeSeen`), moves no watermark, saves the row, then tells the member's OTHER devices with one silent `discussions_cleared` control frame on the self thread (`{ marks: [{ c: group id, upTo: seed }] }`; `discussionsClearedFrame.ts`, `applyDiscussionsCleared`, `sendDiscussionsCleared`): each device raises its seed, bounded by the frame's server time, from the account's own frame only, with no mark and no receipt; an old installed app ignores it ([decision](../../decisions/2026-12-17/mark-all-read-reaches-the-other-devices.md)). The button and the clear share one predicate (`withAllRowsReadLocally`; a row enables the button only if the clear would change it, and rows the list hides never do). `saveClearedRows` saves per row, logs a failed save and goes on, with one toast at the end.
- **Other tabs of this browser** drop the badge through the count-only form of `publishConversationRead`. The event carries the clearing tab's `seed`, applied in the no-mark branch of the tab relay, so the receiving tab neither recounts old plus one on the next arrival nor saves the row. The relay does not persist the zero: one writer (the clearing tab, with the seed), because a second writer races it and could drop the seed or a new message.
- **Communities** (`markAllCommunitiesRead`): `markCommunityRead` for each community with a badge, one `unread/clear` request per community, `Promise.allSettled`, so one refusal never drops the others, and one toast however many refuse.

### Mark one community as read

A long press on a community icon of the rail (touch or pen), a right click, or the Menu key opens `CommunityRailMenu` with the mark-all entry. The hold is `actions/longPress.ts` (`LONG_PRESS_MS` = 450, slop, the click that ends a hold swallowed in capture, the native menu refused). The rail is also a drag zone (`svelte-dnd-action`): `DRAG_STARTED` sets `railDragActive`, so a hold the drag took opens nothing and a hold that turns into a drag closes the menu.

Clearing a badge is not reading, so no receipt moves. The clear writes a private mark, `channel_members."clearedMarks"`, which `listUnreadCounts` adds to the floor it counts against and which is never shown to anyone but the member's own devices. Opening a salon afterwards sends the ordinary receipt, because that is reading.

| Step | Where |
|---|---|
| Local clear | `markCommunityRead`: `communityUnreadUpTo` then `clearSalonUnreadLocally` (the count only falls, the watermark is untouched) |
| Request | `POST /api/channels/workspaces/:workspaceId/unread/clear { upTo }` -> `clearWorkspaceUnread`: one `UPDATE` for every salon the caller may read (`canAccessChannel`) |
| Other devices | event `channel.unread.cleared` to the caller alone; each device re-reads the counts (the one salon if the frame names one, else `unread-counts`), plus one silent `channel_read` push per salon that moved to dismiss banners |
| Refusal | a toast and a re-read of the server's counts |

`upTo` is the later of the last applied server count's `asOf` and the newest message held in those salons, both on the server clock. On the server:

- Per salon it stores `LEAST(upTo, newest row createdAt)` merged with `GREATEST` against the row being updated, so a mark never covers a message that did not exist, never covers one created after the cleared badge, and never falls.
- An empty salon gets no mark (`LEAST` ignores a NULL).
- A non-positive or non-integer `upTo` is a 400.
- Test: `channel-unread-clear.integration.spec.ts` (gated on `SOCIAL_IT_DATABASE_URL`, run by the social integration job in CI).

### The scroll-to-bottom badge

The floating arrow's number is `countUnreadBelow` (`readState.ts`): the unread rows after `lastVisibleMessageId`, measured by `ChatArea.measureScroll` next to `isNearBottom`. An unmeasured position counts nothing, and reactions, edits and pins are not rows and never count. Nothing is counted while pinned to the live end.

The count is taken against the marks held when the reader left the live end: the open window marks every arrival read, so counting against live marks would show an arrow with no number after a catch-up into a scrolled-up thread. `ChatArea` freezes the counting marks (`pillBaseline`) on the first run away from the end and drops them on the way back or on another conversation; `pillCountingPoint` takes the lower of baseline and live.

The position (`utils/chat/visibleRow.ts`) is the last row above the scroller's bottom minus the floating composer's height, found by binary search over `messageRows`, and re-measured when the thread changes, not only on scroll.

## Rules in force

- **A salon's badge is the server's count plus live arrivals newer than `asOf`, never a device tally alone**, because the device does not store salon messages, so a reload, a cold start or a down socket would zero every badge while the server's mark says unread. Owner: `reconcileSalonUnread`.
- **Never compare a live row against `asOf` with a device clock or the author's `sentAt`**, because the merge needs one clock; both sides are the row's `createdAt`. The receipt names it (`serverAt`) for the same reason.
- **Never apply an answer over a newer local fact (a salon opened, a level chosen)**, because the answer was counted before it and would re-raise what the reader just cleared; ordering uses the `ticks` counter, never a timer.
- **Never join a counts request sent before a read mark was delivered or before the arrival being counted**, because that answer predates it.
- **Clearing a badge sends no receipt and moves no read mark**, because the read mark is the "Lu par" other members see and a member who cleared from a menu has not looked (charter principle 1, [principes](../../../principes.md)). Whole-list and whole-community clears use the private `clearedMarks`; Discussions use the count-only `localReadSeed`.
- **Never let a clear bound exceed what the screen counted**, because a message posted while the menu was open must stay unread; `upTo` comes from server-clock values, never `Date.now()`, and the server also caps it at the salon's newest row.
- **A grant floors the salon's count at the grant instant, never claims a public read mark**, because being handed a salon is not reading it and its past must not read as unread (charter principle 3, attention, with principle 2 untouched: the past stays readable).
- **An unopened salon frame from another member is counted by asking the server, never by a local `+1`**, because the server's count is already the ledger and a local one needs its own reconciliation.
- **A membership notice is sent `silent`, and a salon read mark may cover system rows**, because the server cannot tell it from a message.
- **A muted salon is zero at the source (server SQL and live tally), with no mute filter at the dot**, because every surface then agrees.
- **"Open" means selected AND in front AND on a messaging route (`readerIsReadingConversation`), never "selected" alone**, because the selection outlives the screen and a read signal for a salon nobody sees would dismiss banners on other devices.
- **The scroll-to-bottom count is the unread rows below the viewport, against the departure baseline, never the whole thread**, because anything else is unrelated to what the reader sees.

## How to verify

- Frontend tests: `salonUnread.test.ts`, `unreadTotal.test.ts`, `readState.test.ts`, `discussionsRead.test.ts`, `arrivalVisibility.test.ts`, `channelEventHandler.uncountedArrival.test.ts`, `Sidebar.markAllRead.svelte.test.ts`, `useChannelWorkspaces.svelte.test.ts`.
- Server tests: `channel-unread-counts.spec.ts`, `channel.service.spec.ts`, `channel-unread-clear.integration.spec.ts`, `channel-grant-unread-floor.integration.spec.ts`.
- Log tags: `[UNREAD]` (one line per reconcile with the number of salons unread and counts moved; "joined the counts request already in flight"; a warning when counts could not be refreshed), `[CHANNEL_CLEAR]` (community clear), `READ` (mark all discussions). Server: `[UNREAD] floor at grant`, `[CHANNEL_CLEAR]`.

## See also

- [chat-read-state.md](chat-read-state.md) - read points across devices.
- [chat-inbound-pipeline.md](chat-inbound-pipeline.md) - how a frame reaches `addMessageToChat`.
- [chat-channels-and-membership.md](chat-channels-and-membership.md) - joining, removal, roles.
- [read-receipt-privacy](../../read-receipt-privacy.md) - every path that can move a salon's read mark.
- [social-service-channels](../../services/social-service-channels.md#read-marks-and-unread-counts), [chat-delivery-notification-preferences](../../services/chat-delivery-notification-preferences.md#a-conversations-notification-level).
