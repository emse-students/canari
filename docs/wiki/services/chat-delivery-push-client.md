# chat-delivery push: what the phone does with a push

Purpose: the native side of notifications on Android and iOS: how a banner is built while the app is
killed, quick actions, the badge, media thumbnails, grouping, boot re-registration, ring and mention
priority, and the deferred retry of the outbox. It is the client half of the
[transport](chat-delivery-push-transport.md); the outbox file itself is in
[outbox mirror](chat-delivery-push-outbox-mirror.md).

## Where it lives

| What | Where (under `frontend/src-tauri/`) |
| --- | --- |
| Android service, banners, badge, ring | `gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt` |
| Android receivers and workers | `CanariNotificationActionReceiver.kt`, `CanariBootReceiver.kt`, `OutboxRetryWorker.kt`, `HeldFrameWorker.kt`, `push/` |
| iOS app-alive push, CallKit, PushKit, badge | `gen/apple/Sources/canari/canari_push.mm`, `canari_ios.mm` |
| iOS extension (app killed) | `gen/apple/canari_NSE/NotificationService.swift` |
| Shared Rust (decrypt JSON, proto builders, media decrypt) | `src/mobile/proto_fields.rs`, `background::decrypt_media_blob` |
| Manifest guard | `frontend/src/lib/mobile/androidFcmManifest.test.ts` |

## How it works today

### Quick actions

Both platforms attach "Repondre" (text input) and "Marquer comme lu" to an MLS message notification
(never to a `channel_` conversation: channels are server-authoritative and have no MLS outbox). Both
work with the app killed: Android through `CanariNotificationActionReceiver` (`ACTION_QUICK_REPLY`,
`ACTION_MARK_READ`), iOS through a brief OS relaunch delivering `didReceiveNotificationResponse`
(`CanariHandleQuickReplyAction`, `CanariHandleMarkReadAction`).

A dependency-free encoder (`build_text_app_message`, `build_read_receipt_app_message` in
`proto_fields.rs`, exposed over JNI and FFI) builds the proto without the TS runtime. The proto is
appended to the outbox mirror and drained at once through the same path the background Welcome and
decrypt flows use.

- Reply queues a plaintext `TextMsg` (`silent: false`) and clears the notification only once the drain
  delivered it, so an undelivered reply keeps its banner.
- Mark as read clears the banner at once, then best-effort sends a silent read receipt for every
  messageId cached for the conversation (`fcm_message_cache.ndjson`).
- The action buttons on iOS appear only when the delivered notification carries
  `categoryIdentifier == "canari_message_category"`. The server's APNs payload sends no `aps.category`,
  so the extension (`applyMessageContent`) stamps it on MLS DM and group alerts.
- A salon's "mark as read" goes through `POST /api/mls/push/channel-read`
  ([registration](chat-delivery-push-registration.md)).

### Badge

The icon badge is the number of distinct unread conversations, driven off the currently displayed
message notifications. Android: `countUnreadConversations` and `refreshBadgeSummary` rebuild the
group summary (`setNumber(count)`), after every post and cancel; the summary is cancelled at 0.
iOS: `CanariUpdateAppBadge` while the app is alive (after `CanariShowLocalNotification` and both
cancel paths), and the extension writes `content.badge` itself when killed (`applyBadgeCount`). A
conversation counts by its `threadIdentifier` (`groupId`) and only for `fr.emse.canari://chat` deep
links, so social and form notifications never count.

### Rich media thumbnail

An image or GIF message shows its decrypted thumbnail inside the notification on both platforms with
the app killed (`mediaKind == "image"` only; video and audio keep the text preview; MLS DM and group
only). The shared Rust parser `extract_full_message_info` emits `mediaId`, `mediaKey`, `mediaIv`,
`mimeType`; the ciphertext is fetched through `GET /api/mls/push/media/:mediaId` (PushSecret, relayed
from media-service's internal route, 2 MB cap, 413 above and the banner stays text); a leaf FFI
decrypts it (Android `nativeDecryptMedia`, iOS `canari_native_decrypt_media`, freed by
`canari_free_bytes`). Android writes it under `cacheDir/tauri/notif_media/` and attaches it with
`MessagingStyle.Message.setData`; iOS attaches a `UNNotificationAttachment` and the thumbnail outranks
the sender avatar.

### Grouping

Android: one notification per conversation (`MessagingStyle`, stable `notifId` from `groupId`, history
rebuilt from the active notification, `MAX_NOTIF_MESSAGES = 6`), all under `GROUP_KEY_MESSAGES` with
the summary above. iOS: `threadIdentifier = groupId` on both paths (extension and
`CanariShowMessageNotification`), fallback `canari_messages`; social and forms keep
`canari_social` and `canari_forms`. iOS 15+ sets `summaryArgument` to the conversation title, and a
group chat sets `subtitle` to the sender name (a DM has the sender as title). Comments and reactions
on one's own post replace each other ([transport](chat-delivery-push-transport.md)).

### Unread count correctness on Android

`NotificationManager.notify` and `cancel` return before `activeNotifications` reflects them, so
`refreshBadgeSummary(context, justPosted, justCancelled)` carries the id it just moved and
`countUnreadConversations` adds or removes it from the set it counts, because a stale read would count 0
for a fresh post and cancel the summary, which cancels its still-enqueued children.

### Opening the app

When the app opens, `CanariPushCancelMessageNotifications` removes only a call's ring alert
(`canariCallId` in `userInfo`) and the pending-sync notice. A conversation's banners go with the
conversation (read here, read elsewhere, answered, ended).

### Boot and relaunch re-registration

- Android: `CanariBootReceiver` (`BOOT_COMPLETED` and `MY_PACKAGE_REPLACED`, `exported="false"`,
  `RECEIVE_BOOT_COMPLETED`) force-reads the FCM token, persists it and sends it to
  `POST /api/mls/push/refresh-token` unconditionally (even unchanged, to heal a row that expired while
  off), then drains the outbox mirror. It does nothing when the device is not enrolled.
- iOS: no boot hook exists. `CanariSyncFcmTokenIfApnsReady()` runs from `CanariOnDidBecomeActive`; it
  returns with a log line if the APNs token is not there yet, otherwise fetches, persists and refreshes
  on the backend.
- `androidFcmManifest.test.ts` fails if the receiver, its actions or the permission leave the manifest.

### Calls and mentions

- Android ring: channel `canari_calls` (IMPORTANCE_HIGH, bypass DND), `CallStyle.forIncomingCall` on
  API 31+, full-screen intent, insistent ringtone, 60 s timeout. Answer is a private intent carrying a
  per-ring nonce; decline is `ACTION_CALL_DECLINE`. `RingSequencer.claimNative` dedupes.
- iOS ring: PushKit `PKPushRegistry` delivers the VoIP push and `CanariReportIncomingCall` must report a
  CallKit call immediately (Apple's contract, or the app is terminated). An answer writes
  `pending_call_accept.json` and fires the accept deep link; the page drains it and `CallService`
  auto-accepts when the invite arrives. The PushKit token goes to `voip_token.txt` and to the server.
- The extension turns a decrypted `call_invite` into blank passive content, and a `call_control` with
  `callEnded` into blank content plus removal of the delivered notification whose `canariCallId`
  matches.
- A mention for an MLS message is detected on the device (decrypted text contains `@[<myUserId>]`,
  case-insensitive); a channel message carries a per-recipient `mentioned` computed by social-service.
  Android posts on `canari_mentions` (IMPORTANCE_HIGH, bypass DND); iOS sets
  `interruptionLevel = .timeSensitive`, which needs the time-sensitive entitlement.

### iOS background execution

`BGProcessingTask`s `fr.emse.canari.cleanup` (clears `mls_pending.db`, the iOS peer of
`MlsBackgroundWorker`) and `fr.emse.canari.outboxRetry`, both in `BGTaskSchedulerPermittedIdentifiers`
and registered in `canari_ios_bootstrap`; iOS decides when they run. A force-quit app gets no silent
push and no background task until relaunched; visible alert pushes still arrive.

### Deferred retry of the outbox

When an opportunistic drain (FCM push, Welcome join, boot receiver) leaves entries, the same seam
(`maybeNotifyPendingSync` / `CanariMaybeNotifyPendingSync`) shows the "open the app" nudge and
schedules the next retry.

- Android `OutboxRetryWorker`: one unique expedited work (`canari_outbox_retry`,
  `APPEND_OR_REPLACE`, `NetworkType.CONNECTED`), exponential backoff from 30 s. It ends on durable
  state, not a count: a drain that left an entry that can still go is `Result.retry()` with no cap; an
  entry refused for good (a 4xx, a group not held) is marked in the mirror and skipped; no push secret
  (or one the server refused: 401 or 403 `push_secret_rejected`), no MLS state, a key that does not
  open it or an unreadable context is a persistent failure showing the nudge
  (`showPendingSyncNotification`), reset when `MainActivity.onResume` runs. A run that finds the app in
  front ends its request, and the move to background enqueues a fresh one when the mirror holds an
  entry.
- iOS `fr.emse.canari.outboxRetry`: `requiresNetworkConnectivity`, re-submitted on failure; with no
  guaranteed cadence the nudge stays the safety net.

## Rules in force

- A killed-app handler never reads the user JWT: it authenticates with the PushSecret, because the
  access token lives in memory only.
- The mirror rewrite persists the `silent` flag on every write, because a control event that survives
  one failed drain would otherwise be resent as a visible push.
- The Android badge and summary follow the conversations that remain; opening the app clears no
  conversation banner, because only read conversations should disappear.
- A reply banner clears only when the drain delivered the reply, because the user can still retry.
- `call_ring_end` is handled before the foreground guard, because a stale ring must clear.
- iOS must report every VoIP push to CallKit, because Apple terminates an app that does not.
- The retry ends on durable state (the drain's reason per entry), never on an attempt count, because a
  count would drop a message the network could still carry.
- iOS force-quit is terminal for silent pushes and background tasks, a platform constraint with no
  workaround; visible alerts are the only path.

## How to verify

`androidFcmManifest.test.ts`, `channelPushFields.test.ts`, `PushNotificationService.*.test.ts`,
`OutboxRetry` and `WakeReportTest` JVM tests, `outbox_mirror.rs` tests. On a device: the
[device-verification](../device-verification.md) checklist.

## See also

[chat-delivery](chat-delivery.md), [transport](chat-delivery-push-transport.md),
[outbox mirror](chat-delivery-push-outbox-mirror.md), [mobile](../frontend/mobile.md),
[calls](../frontend/modules/calls.md), [content-free-push](../protocols/content-free-push.md),
[the group picture of a background join, the `icon=` field of `[PUSH_SHOW]`, why a silent own copy is not decrypted](../frontend/modules/chat-catch-up-open-conversation-first.md).

## A replayed frame whose post the system refused keeps its decrypted line in memory (2026-12-28)

`HeldFrameWorker` replays a held frame: MLS decrypts it, then `presentFrame` posts the notification. When that post throws the system server's fault (`TransactionTooLargeException`, `DeadObjectException`, a `DeadSystemException`), MLS has already consumed the frame and may refuse a second decrypt, so the frame cannot simply be replayed. Owner decision, 2026-12-28 (answering the review of #5173, which refused the simple keep-and-retry):

- `DecryptedRetention` (`push/`, pure Kotlin, tested in `DecryptedRetentionTest`) keeps the decrypted line IN MEMORY ONLY, keyed by the frame's queued id: never on disk, never logged (a count only).
- The retry is bounded without a clock: at most 3 retries after the first failure, then the frame settles as `FAILED` as before (a deterministic fault such as an oversized payload ends there); at most 16 frames held at once, a newcomer past the cap gives up rather than evict a held line.
- The fault is classified by TYPE (`isSystemServerFault`: a `RemoteException`, direct or as the cause), never by message. Any other throw settles as failed at once.
- A retry returns `STATE_BUSY` (kept, the run stops, WorkManager retries), reads the line back from the table and posts again; MLS is never asked twice. The line is dropped when the post succeeds, when the frame ends, or when the replay's pre-check finds the app in front or the generic line gone.
- If the process dies meanwhile the line is lost: the notification with it, never the message, which stays in its conversation (a later replay meets MLS's refusal, `CONSUMED`).
- THE FIRST LIVE POST SHARES IT (2026-12-28, same decision): `handleMlsFrame` posts through `presentLive`, and the replay through the same `PostRetry.attempt` (`push/PostRetry.kt`, pure, tested in `PostRetryTest`): success forgets the line, a system-server throw keeps it and answers RETRY, the fourth throw answers GIVE_UP (logged at error, rethrown as before), a defect of ours is rethrown at once. On RETRY the live path holds the frame's CLEARTEXT fields with no generic-line stamp (`HeldFrameWorker.hold`), so the existing replay job is the retry: no new timer, no second decrypt. `HeldFrames.before(retained = true)` keeps that empty stamp set from reading as GONE, and ONLY an empty one (a frame with stamps whose generic line was swiped stays GONE). `HeldFrameWorker.hold` answers whether it held (the app in front refuses, an unwritable store fails): `PostRetry.holdOrRelease` drops the line at once when it did not, so nothing sits in memory unreplayed and the table never fills with orphans. A Retry also hands the live-wake claim to the replay (requeued, not released). A throw AFTER the banner reached the shade (ledger, summary, badge, outbox drain) leaves as `PostRetry.PostMade`, a type set from the `onPosted` hook, and is never retried: a retry would draw a second line. Only a decrypted message of a visible push is kept; any other outcome posts as before.
- WHAT THE JVM DOES NOT RUN: `presentLive` and the catch in `replayDecryptOnLane` are thin calls into `PostRetry.attempt`; the service itself does not run on the JVM. Mi 9T reading: with a post made to throw (or a very large message), `logcat -s CanariFCM` shows `presentLive: ... line kept in memory, retried`, then `retrying the post of a retained line, no decrypt` and a single notification; after three refusals an `ERROR ... settled as failed` line, and the message is in the conversation when the app opens. Killing the app between the throw and the retry loses the banner only.
