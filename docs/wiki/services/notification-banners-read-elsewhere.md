# Conversation banners and reads on another device

## Purpose

When an account reads a conversation (DM, group or salon) on one device, the banner for it on its
other devices goes, without removing a banner for something still unread. This page is the contract
of that mechanism, which crosses social-service (salon read marks), chat-delivery (pushes) and the
native layers. It is not the push payload (see [social-service-channels](social-service-channels.md))
and not the call ring.

## Where it lives

| What | Where |
| --- | --- |
| Android record and rules | `frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/push/ReadElsewhereMarks.kt` (its class comment is the full design), `ForegroundGuard.kt`, `AwaitedReplies.kt` |
| Android poster and cancels | `CanariFirebaseMessagingService.kt` (`showMessageNotification`, `rebuildBanner`, `retireTakenOverNotifications`, `endConversationNotifications`, `clearAccountNotifications`), `CanariNotificationActionReceiver.kt` (`replyAnswered`) |
| WebView hand-over | `frontend/src/lib/mls-client/messagePipeline/systemMessageHandler.ts`, `channelEventHandler.ts`, `frontend/src/lib/utils/nativeNotification.ts` |
| Conversation endings | `frontend/src/lib/utils/chat/endedConversations.ts`, `conversationEndingsWatch.svelte.ts`, `endedGroupsFeed.ts`; server `apps/chat-delivery-service/src/utils/group-endings.ts` |
| iOS | `frontend/src-tauri/gen/apple/Sources/canari/canari_push.mm`, [ios-notification-ownership](../frontend/ios-notification-ownership.md) |

## How it works today

- A salon has a server read mark (`channel_members."readMarks"`); a read emits `channel.read` over the
  socket and a silent `channel_read` push to the account's other devices
  ([social-service-channels](social-service-channels.md)). The `channel_read` push carries a mark
  (`readAt`); a push without one (mark-all-as-read, an older web client) records none.
- The WebView hands EVERY own read it learns (`read_watermark` from another device, own
  `channel.read`) to native through `recordNativeReadElsewhere` -> `record_read_elsewhere` ->
  `readElsewhereFromWebSocket` on `WS_NOTIF_LANE`, whether or not the mark moved its row.
- Native records the mark in `ReadElsewhereMarks` (in memory), keyed by conversation, on two clocks
  (the server's `createdAt` when both sides carry it, the stamped one otherwise; a message comparable
  on neither is posted). A post asks the record first: a message at or below the mark is not posted,
  so the order of arrival decides nothing.
- A read removes a banner only when its mark covers EVERY line the banner holds. Each line carries
  its instants (`LINE_SENT_AT`, `LINE_SERVER_AT`). A pending reply line and an unstamped line are
  uncoverable. The outcome (`ReadOutcome`: `CANCELLED`, `HELD`, `PENDING_ONLY`, `NO_BANNER`,
  `UNREAD`) decides the conversation's reaction notification: only `UNREAD` keeps it.
- The banner is what THIS process posted (the record, `bannerOf`), not what the shade answers; the
  shade (`shadeBannerOf`) answers only for a fresh process. A banner this process removed is not asked of the shade again (`ReadElsewhereMarks.withdrawn`): the shade lags a `cancel`, so its copy is stale until the process posts that conversation again. One lock (`READ_ELSEWHERE.lock`) covers a
  post from reading its base banner to recording what it posted, and a read across record, weigh and
  cancel. `postUnlessRead` runs every side effect of a post only when the message is not covered.
- Android 15+ keeps a banner answered inline (`FLAG_LIFETIME_EXTENDED_BY_DIRECT_REPLY`) and drops an
  app's cancel on it. Every cancel of a recorded banner first asks the shade whether the platform holds
  it (`holdsDirectReply`); a held banner is re-posted silently through `rebuildBanner` and stays
  recorded.
- A quick reply's success is one function (`replyAnswered`): cache row, the answer on the banner
  (`answerReplyNotification`) and the watermark. A delivered reply clears only its own pending line
  (`replyDelivered`, called by `drainOutboxBackground`).
- Opening the app clears no conversation banner (`retireTakenOverNotifications`): a banner goes with
  its conversation (opened, read elsewhere, answered, swiped), or when the conversation ENDS
  (deleted, left, excluded; `endConversationNotifications`, no read mark recorded). Call rings and
  the "open the app" notices still go when the app comes to the front.
- A sign-out takes the account's banners down (`clearAccountNotifications`).
- iOS removes a conversation's delivered notifications by thread
  (`CanariCancelConversationNotification`, `cancel_conversation_notifications`); both posters set
  `threadIdentifier` to the conversation (`groupId` or `channel_<uuid>`).
- `channel_read` passes the foreground guard (`ForegroundGuard.kt`): a phone in front showing another
  conversation holds that salon's banner.
- Logs name a conversation by `ConversationRef.of` (`ch:` plus 8 characters of a salon id, `g:` plus 8
  of an MLS group); the push-outcome line uses the same scheme.

## Rules in force

- A cancel never decides alone: the read carries its mark, because the WebView's post is asynchronous
  and a bare cancel landing first would leave a banner for a read message for good.
- The lines decide the cancel, not the WebView's row, because the row can lag the shade.
- The record is in memory on purpose: the races are between a post being built and a read this process
  was told about, and both die with the process.
- No timer removes a banner (an empty held banner waits for the next event of its conversation).
- A conversation that ENDS takes its banners with it, and no read mark is recorded, because a mark would
  silence the conversation if the account came back to it. Nothing ends a banner by what the list
  fails to show at boot; a `removed` row ends banners only on positive evidence
  (`retireConversation({ confirmed: true })`), and a re-key (`recordRekey`) ends none.
- Signed out, nothing ended: the watcher ends nothing while signed out.
- A late delivery is not a read; answering is reading up to the watermark only.
- A held banner is never cancelled by the app while the platform holds it; a banner that cannot be
  rebuilt is left and reported at WARN.
- Every cancel path refreshes the summary and the badge.

## How to verify

`ReadElsewhereMarksTest` and `ForegroundGuardTest` (JVM, `frontend/src-tauri/android-tests`);
`systemMessageHandler.readState.test.ts`, `channelEventHandler.read.test.ts`,
`nativeNotification.test.ts`, `dismissedNotificationReplay.test.ts`,
`iosBannersGoWithTheirConversation.test.ts`, `endedConversations.test.ts`, `endedGroupsFeed.svelte.test.ts`, and the real-PostgreSQL `066_group_endings_feed.integration.spec.ts`. What only a device proves is
owed in [device-verification](../device-verification.md).

## A conversation that ended while the app was closed: the endings feed

The list watcher only sees a conversation that was in the list and then ended while the app ran. A
conversation deleted, or that excluded this person, while the app was closed is already absent (or
`removed`) at boot, and `GET mls/users/:userId/groups` lists live groups only: absence from a list
incomplete at boot proves nothing, so the banner stood until swiped. The server now says it
positively (principle 2: a stale notice stays the safer error, so nothing is ended on a doubt):

- **Written** where the ending happens, in its transaction, BEFORE the roster row goes: a group's
  tombstone (`tombstoneInTransaction`, one row per admitted member, `reason = deleted`) and a seat
  removal (`endGroupMembership`, `excluded`; a self-leave lands here too and is dropped at read time
  through the dismissal marker). Table `dm_group_endings` (migration 066): a bigserial `id` is the
  cursor, never a clock. A seat still awaiting admission holds no banner and writes nothing.
- **Why a lock, not just the sequence.** A bigserial id is drawn at insert and visible at commit, so a
  writer holding id 5 could commit after a device read and acknowledged id 6, and 5 would never be
  served. Every writer therefore takes a per-person advisory lock SHARED inside its transaction
  before inserting (`feedLockKey`, writers never block each other), and the read (cursor creation,
  cursor read and row selection in ONE transaction) and the acknowledgement take it EXCLUSIVE: they
  wait for every open writer of that person, and a later writer draws a higher id. Tested with two
  connections (an open writer holds a read back; its row is served once it commits). The snapshot
  xmin route was not chosen: it would couple the feed to the vacuum horizon for no gain.
- **A purge of the device takes the same lock** (`purgeDeviceRows`, exclusive, after the seat locks - the
  order every writer uses, so no cycle): a read in flight either finishes before it (its cursor is
  deleted with the device) or starts after it (no key package, no cursor), never leaving an orphan
  cursor that pins the pruning. `recordGroupDeletions` inserts only for the people it locked.
- **Read** with `GET mls/users/:userId/ended-groups` (header `X-Canari-Device`): the rows above THIS
  device's cursor (`dm_ended_feed_cursors`), one entry per conversation, minus the groups the person
  is a member of again (a Welcome re-admission) or dismissed themselves. A device's first read creates
  its cursor at the head and serves nothing (a new device holds no banner). Only a device registered to
  the person (a `key_package` row) owns a cursor; any other `X-Canari-Device` gets an empty feed,
  logged, and a device's cursor is deleted with its other rows when it is revoked or purged
  (`purgeDeviceRows`), so no retired or junk device pins the pruning. `through` is the highest
  row covered, `pending` how many rows the answer covered, `more` that a page of 500 was full.
- **One-time gap.** Endings between the deploy of migration 066 and a device's first read are not
  served (that read creates the cursor at the head), and endings before it were never recorded.
- **Consumed once per catch-up**, in discovery (`actions.ts`, beside the dismissed-groups read):
  `consumeEndedGroupsFeed` records each entry as a fact the watcher ends banners on
  (`recordServerEnding`, skipped for a re-keyed id and dropped signed out), then WAITS until the watcher
  has taken the banners down (`whenServerEndingsTaken`, never on the discovery path; "taken down" means the watcher's `onEnded` returned, which STARTS the native cancel and the reaction dismissal and does not await them, so a kill between the two can still leave a banner - the safe error), and only then
  calls `POST mls/users/:userId/ended-groups/ack` with `through`. Only the acknowledgement moves the cursor
  (never past the person's newest row), so a read or an acknowledgement that fails serves the same
  entries again. Rows every device of the person has acknowledged are pruned; the account erasure
  deletes both tables.
- **Not covered**: a group hard-purged (no tombstone, no roster to read), and endings before migration
  066 (they cannot be reconstructed). A kill between recording and the takedown leaves a banner,
  which is the safe error.

**Read on the Mi 9T (2026-12-22, `1.12.2-alpha.4`, dev):** a test account posted in a new group, the banner stood on the phone, the process was ended with `am kill`, and the group was then deleted by its creator; the banner was still posted after the delete and was taken down by the next open of the app (`endConversationNotifications: group=... ended ... (conversation_ended)`), the conversation then reading "Cette conversation a ete supprimee". The log does not say whether the endings feed or the list watcher ended it; the server side of the feed is read by the lead.

## See also

[social-service-channels](social-service-channels.md), [chat-delivery](chat-delivery.md),
[mobile](../frontend/mobile.md), [ios-notification-ownership](../frontend/ios-notification-ownership.md).
