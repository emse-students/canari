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
| Conversation endings | `frontend/src/lib/utils/chat/endedConversations.ts`, `conversationEndingsWatch.svelte.ts` |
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
`iosBannersGoWithTheirConversation.test.ts`, `endedConversations.test.ts`. What only a device proves is
owed in [device-verification](../device-verification.md).

## See also

[social-service-channels](social-service-channels.md), [chat-delivery](chat-delivery.md),
[mobile](../frontend/mobile.md), [ios-notification-ownership](../frontend/ios-notification-ownership.md).
