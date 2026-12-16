## P2 - iOS native: push registration, the notification extension, share and theme

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### iOS new-mail notices through the notification filter (path B), once Apple grants the entitlement


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

**Decided by the owner on 2026-11-29** ([decisions](../decisions/owner-decisions-of-2026-11-29.md)):
the iPhone's periodic silent push (path A, [lot 4c](../mail-client-transport.md#as-built---lot-4c-the-iphones-periodic-mail-check-ios-path-a))
is replaced, once Apple grants `com.apple.developer.usernotifications.filtering` (the owner is
submitting the request), by an ALERT push with `mutable-content` that the notification service
extension checks the mailbox for, and drops when nothing is new. It reaches a force-quit app and is not
throttled as background work, which path A cannot do.

**Blocked on the entitlement** - nothing is built before Apple's answer. The design, the only copy, is
[path B](../mail-client-transport.md#path-b---the-notification-filter-designed-not-built): the cursor
and the sealed password copy in the App Group container, the Zimbra delta in the extension, the
subscription column (`push_token."mailCheck"`) reused as it is, and the server's round sending an
alert instead of a silent push to a build that declares it.

**2026-12-13:** the owner sends the entitlement request to Apple today. The entry stays open until
Apple answers; nothing is built before.

**2026-12-13 (later):** the request for `com.apple.developer.usernotifications.filtering` was SUBMITTED by
the team's Account Holder (request ID 2CQ58MJLYC). Use case chosen: "end-to-end encrypted messaging,
cannot filter on the server"; extension bundle `fr.emse.canari.notifications`. The request also
describes filtering for decrypted protocol frames, not only mail, so path B's design should keep that door
open. Only the Account Holder role can open that Apple form (an Admin gets "Unauthorized"). The entry is
blocked on Apple's answer.

### P2 - iOS: a wake the network refused alerts twice, the notice and then the page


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

### P2 - iOS: "mark as read" from a banner over an open app is refused, and its watermark erased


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

### P3 - on iOS the launch's native push refresh races `/register`, which mints a new secret every call: 13 `[PUSH_SECRET] rejected reason=mismatch` a day (production sweep, 2026-11-13)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**What the sweep read.** 13 `[PUSH_SECRET] rejected ... reason=mismatch` a day, from 10 iOS devices
and no Android one (`guards/push-secret.guard.ts`). Each is a native call made at launch with the
secret the previous `/register` handed out, landing after a newer `/register` has replaced the stored
hash: `POST /mls/push/register` mints a fresh `rawSecret` on EVERY call and overwrites the hash, so
two writers starting at launch - the native token refresh (`CanariPersistFcmToken` /
`CanariPersistVoipToken` -> `refresh-token`, `canari_push.mm`) and the WebView's registration - race,
and the loser presents a dead secret.

**Harmless today, which is why it is P3.** The registration that won re-sends the token itself, so
the server ends up with the right token and the right secret; the rejected call costs one request and
one WARN. But the WARN is noise every day (CLAUDE.md, "NOISE IS NEVER ACCEPTABLE"), and
[mobile](../frontend/mobile.md#the-push-secret-has-two-homes-and-the-file-is-always-the-newer-one)
says the mismatch family was fixed (2026-10-12: the App Group copy written with the handoff file, the
login's double registration joined into one) - that fix closed the NSE half, not this launch race, and
the page must say so when this closes.

**What would close it** - one of two, decided before building:

1. **No rotation when nothing changed.** `/register` keeps the stored secret when the device and the
   session are the ones it was minted for (a durable fact: the row already names both), and mints only
   on a new device, a new session or an explicit rotation. The race then has no loser. Needs the
   threat check that a secret surviving a re-register is not a weaker secret (it is bound to the same
   session either way).
2. **No overlap.** The native launch refresh waits for the WebView's registration of this launch (or
   is skipped when that registration will carry the same token), so exactly one writer runs.

**Proven by** a server spec (two registrations of one device and session return the same secret, a new
session gets a new one) or a native ordering spec, and one production reading after the stable:
`grep -c 'reason=mismatch'` over a day reads 0 on iOS.

### P3 - the iOS native push refresh re-sends an unchanged token 3-4 times per launch: 3 084 `[PUSH_REFRESH]` a day from 182 devices (production sweep, 2026-11-13)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

**What the sweep read.** 3 084 `[PUSH_REFRESH] user= device= fcm= voip=` lines a day
(`controllers/push.controller.ts`) from 182 devices - about 17 per device per day, 3-4 per launch.
The token almost never changes; each line is a `POST /api/mls/push/refresh-token` carrying the token
the server already holds.

**Where they come from** (`frontend/src-tauri/gen/apple/Sources/canari/canari_push.mm`):
`CanariPersistFcmToken` refreshes on the backend EVERY time it runs, and it runs from the FCM
delegate (`didReceiveRegistrationToken` - documented as firing on a change, but the count says
it or its siblings fire on unchanged tokens; which one is what the reading below separates), from the launch-time `tokenWithCompletion` fetch (deliberately, to cover a token
that rotated while the app was killed), and after the account-switch deletion; `CanariPersistVoipToken`
does the same for every PushKit `didUpdatePushCredentials`. Nothing compares the token with the last
value the server CONFIRMED, so every path that sees a token sends it.

**What would close it.** Send only when the token differs from the last value the server confirmed:
write `fcm_token_confirmed.txt` / `voip_token_confirmed.txt` (beside `fcm_token.txt`, same data dir)
ONLY on a 2xx of `refresh-token` or `/register`, and skip the call when the fresh token equals it.
Durable state, never a clock; it answers exactly "does the server already hold this token" and nothing
else - a sign-out or an account switch must delete it with the push context, so the next account's
registration is never skipped. The launch fetch stays (it is the only cover for a token rotated while
killed) and becomes a no-op when nothing changed.

**Needs an iPhone reading** (the bench iPhone 12, a pre-release): one cold launch, one resume, one
foreground-kill and relaunch each produce at most ONE `[PUSH_REFRESH]` for that device when the token
did not change, and exactly one when it did (force it by deleting the FCM token). Then a production
count after the stable: `[PUSH_REFRESH]` per iOS device per day falls from ~17 to the rotation rate.

### P3 - iOS: the notification extension takes an `EXC_GUARD` and about 47 sandbox denies at every wake (S17, 2026-11-20)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

Read on the iPhone 12, sitting S17 of 2026-11-20: the kernel logs `EXC_GUARD AST: type=0x1` for CanariNotifications at every wake, plus about 47 `Sandbox deny system-info vfs.disk-space`. **The push still decrypts**, so nothing is broken for the user, but a guard exception on every wake is the visible end of something upstream: find which descriptor or file the extension closes or reads that the guard protects, and which call asks for the disk space (a file-size or free-space query by a dependency). Explain it or remove the call. Context: [mobile](../frontend/mobile.md).

### P3 - the iOS callers of a PushSecret route are not shown to stop, or drop the secret, on the typed 403 `push_secret_rejected`


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

The server answers a refused PushSecret with a typed 403 (`push_secret_rejected`), and the Android
drain stops on it (`QueuedSendAnswer.kt`, `CREDENTIAL_REFUSED`). The other callers were read on
2026-12-06 and none is shown to do the same: the notification extension (`NotificationService.swift`:
wake, fetch-proto, avatar, media and the commit catch-up all test `status == 200` and drop the rest),
the app's `canari_push.mm` (the wake fetch, the commit fetch, `refresh-token`) and `MainActivity.kt`.
No frontend TypeScript or Rust code sends a PushSecret, so those two are not callers.

Each of those is one request per EVENT (a push, a launch, a token rotation), not a loop, so the
production count of `reason=no_stored_secret` is bounded by events, and the server now says a
session-ended refusal ONCE per device until the device registers again (ledger kind
`push_secret_refused`, [chat-delivery](../services/chat-delivery.md#the-production-log-of-2026-12-06-which-lines-are-expected-which-were-repeats)).
A refusal for a device whose session LIVES stays a WARN on every call.

**What would close it:** each iOS caller reads the typed `error` on a 403 and stops its run (and the
app clears the stored secret, as a sign-out does), with a native spec; nothing here could be compiled
or run in the pull request that filed this. **The reading that settles whether it matters:** over a day
of production, the count of `reason=no_stored_secret session=live` lines by `build=`, and whether one
device repeats.

### P3 - what the salon banner rule leaves to the server (2026-10-22)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

- **iOS extension timeout.** If the extension runs out of time while fetching or opening the seed, the system shows the push's original content, which carries the server's mention sound. The time-expiry handler should apply the blind-banner rule before it hands the content back.
- **An opened banner's mention is the server's word alone.** The text is proven, but whether it names this reader is not checked against it. Accepted for now, because the mention level is decided by the server too.
- **Source pins hold `\n`.** Several native source pins in `src/lib/mobile` match multi-line strings with `\n`, and would fail on a checkout with CRLF line endings. Normalise the source before matching.

_Context, from the former backlog section "The harness itself":_ Open findings about the instrument; the reasoning is on
[cross-client-harness-findings](../cross-client-harness-findings.md). **DECIDED 2026-10-18: the whole test tooling is reformed NOW, not after a wholesale rig change** (user: "on est a un nombre de test aberrant") - [WP-TEST-TOOLING-REFORM](../decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md); the "waits for a wholesale rig change" lines below are that reform's scope.
