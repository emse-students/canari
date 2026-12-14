## P2 - iOS: a wake the network refused alerts twice, the notice and then the page

target: 1.10.3

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Measured on Android (2026-12-07, Mi 9T, 1.9.0-alpha.7) and fixed there by #4566; the iOS
Notification Service Extension has the same hole, read from the code and not measured. A wake whose
fetch is refused draws the not-loaded notice WITH sound; when the app opens, the page claims the same
message in the shared ledger and alerts again, because the claim key (`conv:sender:at`) is unknown to
the wake, which knew only `queuedMessageId`.

**What closes it.** Carry the queue row id on the iOS side too: the extension records the row it
announced (durable, in the shared ledger the page also reads), and `claim_message_announcement` reads
the row id the page already sends in `AnnouncedMessage.frameId` (#4566) and treats a recorded row as
announced. Test: a Swift or Rust ledger test where a recorded row makes the claim silent, failing
without the row lookup; then a reading on the bench iPhone (wake with the network refused, then open
the app: one alert).

_2026-12-14: folded in `a-held-wake-replay-alerts-again-after-the-notice-alerted` (same iOS defect, same fix; its Android half closed with #4566)._ A held wake's replay can alert again after the notice alerted, for the same reason: the page's claim is keyed `conv:sender:at`, which the wake does not know, and the Swift ledger ignores the queue row id the page already sends (`claim_message_announcement`, `frontend/src-tauri/src/commands/notifications.rs`, passes only sender and `at`). The ledger records the wake notice by queue row and the later draw asks for it, posting silently when the notice alerted, then forgets the row. Test: a Swift unit test on that ledger decision (target `canari_NSETests`), failing without the lookup.
