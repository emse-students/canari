## P2 - iOS: "mark as read" from a banner over an open app is refused, and its watermark erased

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The twin of the quick reply that #2843 hands to the page. `CanariHandleMarkReadAction` clears the
notification and calls `CanariSendReadWatermark`, which queues the watermark in
`outbox_pending.ndjson` and drains it natively. While the page holds a loaded MLS manager
(`canari_ios_page_holds_mls`), the foreground guard refuses that encrypt, and the page's next
`store_outbox_mirror` erases the entry. Peers never learn the read. The fix has the same shape as the
reply: hand the watermark to the page through a durable file and an event, and have the page send it
through `sendReadWatermark` ([mobile](../frontend/mobile.md#one-notification-delegate-and-a-tap-that-waits-for-the-page-2026-11-01)).
Unmeasured on a phone: the action only became reachable with #2843.

**Android shares it** (found while the Android quick reply was handed to the page, 1.7.3):
`handleMarkRead` -> `sendReadWatermark` queues the watermark in the mirror and drains it, refused the
same way with the app in front and erasable by the page's next rewrite. The same hand-off closes it
there: `QuickReplyRoute` and `nativeHandQuickReplyToPage` (`CanariNotificationActionReceiver`) take a
`read` line as they take a reply.

**Brief (batch 19, 2026-11-12) - native, one agent on the strongest model, an adversarial review.**
Reuse the quick reply's hand-off rather than build a second one ([mobile](../frontend/mobile.md#one-notification-delegate-and-a-tap-that-waits-for-the-page-2026-11-01)):

1. `CanariHandleMarkReadAction` asks `canari_ios_page_holds_mls` first, like
   `CanariHandleQuickReplyAction`. With no manager loaded, today's native path stands.
2. With one loaded, the action appends ONE sealed line to the same `pending_quick_replies.ndjson`,
   with a `kind` field (`reply` or `read`; a line with no `kind` is a reply, so the file stays
   readable by the build before), naming the notification's `recipientId`, the `groupId` and the
   watermark's message id; it dispatches `canari:quick-reply` as a reply does.
3. The page's take routes a `read` line to `sendReadWatermark`; the account rules of the reply
   (another account's line dropped and said, a line with no recipient refused) apply unchanged.
4. Tests: the take's unit test gains a `read` line, an unknown `kind` (dropped, logged at ERROR) and a
   line with no `kind` (a reply). The phone reading: a "Marquer comme lu" over the open app on the
   iPhone 12, and the peer's read mark observed on the Mi 9T.
