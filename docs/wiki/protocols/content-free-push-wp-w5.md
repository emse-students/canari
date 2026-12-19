# Content-free push: WP-W5 as built (iOS envelope wakes, wakeVersion 2)

Part of [content-free-push](content-free-push.md); the Android twin is [WP-W4](content-free-push-wp-w4.md).

The iOS client half of the envelope wake. **No switch touched, nothing server-side changed**: the
server already answers `GET /mls/push/wake?envelopeId=` with `{status: 'push', fields, presentation}`
(WP-W3) and already sends iOS tokens at `wakeVersion >= 2` the same wake as Android (a visible one is an
alert with `mutable-content` titled `Canari`, a silent one a `content-available` background push). The
build only declares the capability and receives it. **Swift and ObjC++ are compiled by CI, never run
by the author**: the iPhone sitting in [the reading entry](../backlog.d/reading-owed-ios-envelope-wakes-iphone-sitting.md)
is what proves it.

- **The declaration.** `PUSH_WAKE_DECLARED.ios = 2` (`features.ts`): the registration sends
  `wakeVersion: 2` and `wake: true`. Declaring is inert until the estate's `push_mode` leaves `full`
  (the other lock), and iOS now also takes the step-1 MLS frame wake it had never declared (version 2 is
  cumulative), so the sitting reads DMs first, then the envelopes.
- **One identity, two sources** (`WakeRef`, `wakeRef(userInfo:)` in the extension; the same test in
  `canari_push.mm`). A wake names exactly one of `queuedMessageId` (answered `frame`) and `envelopeId`
  (answered `push`); neither, or both, is a server defect logged at ERROR (`[PUSH_WAKE] ... naming
  neither or both`, cause `wake-no-id`), nothing fetched. The request names the id parameter of its
  source; `silent` is asked of a queued row only. Each source refuses the other's answer status
  (`wake-wrong-answer`).
- **The extension renders an envelope as the full push does.** The fetched `fields` are the custom keys
  beside `aps` of the full push, so they are merged into `userInfo` and the run re-enters the SAME
  `dispatch` switch (`social`, `form_reminder`, `channel`): no second handler, the reaction, social and
  salon code is the full push's. The run is re-kinded to the fetched type first, so `[NSE_OUTCOME]`
  keeps its split. A type outside `envelopeAlertTypes` (`social`, `form_reminder`, `channel`) is refused
  at the fetch (`wake-push-type-not-allowed`): it would fall through `dispatch` into the MLS decrypt
  ladder (Android's `ENVELOPE_TYPES` twin).
- **The presentation is applied before the handlers run** (`applyWakePresentation`). The full push's
  `aps` decided what the data map does not carry: the alert's title and body, the `thread-id`, the sound
  and the interruption level. The wake's own alert names none of it (`Canari`, no thread, the message
  trill for every wake), so the answer's `presentation` is put on the content, and the handlers then
  start from the state a full push would have given them. Two reactions to one post and two salon
  messages therefore stack under one thread each with their own sound, as today. A present-but-empty
  answer keeps the wake's alert and says so at ERROR (`wake-no-presentation`). **Why a queued frame's
  presentation is not applied**: every MLS handler already files its own thread, sound and level after
  the decrypt, and the wake's alert already equals the frame's sound and level, so applying it would add
  only a risk of overwriting the title.
- **One live notification per post.** `apns-collapse-id` is an HTTP header a wake cannot carry (it
  would name the post to Apple), and the extension cannot set the delivered request's identifier. So
  `removeSupersededPostDeliveries` removes, before handing the new content over, the delivered
  notifications whose `userInfo` carries the same `collapseId`. A reaction to a chat message keeps its
  header on the wake (an opaque id, [design](content-free-push.md#32-everything-sent-through-sendpushtouser---no-durable-row-exists-so-one-is-written)),
  so it is left to APNs. `quiet` (a passive update) is read by the existing `applyQuietUpdate` after the merge.
- **A silent envelope goes to the app** (`canari_push.mm`, `CanariHandleWakeBackgroundFrame`): same two
  ids, `push` as its only answer, the kinds `channel_read`, `welcome_request_pending`, `social`,
  `form_reminder`, `channel`, then the SAME background allowlist a full silent frame meets
  (`CanariHandleBackgroundFrame`). Only a salon read does anything; the rest say "NOT acted on".
  `welcome_request_pending` is never sent to an iPhone ([decided 2026-11-21](content-free-push.md#2-the-target)):
  an iOS build that acts on it takes it as an envelope, and that is a separate change.
- **A failed fetch is drawn quiet for an envelope.** The honest sentence (`notif.wake.unavailable`) stays,
  but a wake names no kind and no level, so nothing says whether the conversation is muted: the line is
  filed with no sound and `passive` (Android's rule), and no queue row is claimed (an envelope is no row).
  A queued row keeps its row claim exactly as before. `gone` is still the passive "already received".

### A background launch does not register

`POST /mls/push/register` means "the app is open": the server sweeps every envelope of the device on it.
A silent push can launch the iOS process, and with it the page; a registration from that launch would
sweep envelopes the extension has not fetched (answered `gone`, drawn "already received"). So the iOS
registration is HELD until `document.visibilityState` is `visible` and goes out on the
`visibilitychange` that makes it so (`registrationForeground.ts`, called at the top of each attempt in
`startPushService`; a session that ended while it waited sends nothing). No timer: the event is the proof.
Android and the desktop never wait. Whether a background launch even reaches the page (a session needs the
PIN or biometric gate, which a background launch cannot pass) is read on the iPhone, not assumed
([the sitting](../backlog.d/reading-owed-ios-envelope-wakes-iphone-sitting.md), step 7). The risk the gate
carries is a page that reports `hidden` while the user looks at it, which would hold the registration for
good; every other visibility-driven screen of the app already relies on the same value.

### The first unlock after a reboot

Before it, `push_context.json` exists but data protection refuses it. `pushContextRefusal` now says
`unreadable (the file exists but cannot be opened: <domain> <code> ...)` and the run's cause is the
letters-only `wake-push-context-unreadable` (a missing, stripped or malformed file stays
`wake-no-push-context`), so an `[NSE_OUTCOME]` reader tells the expected window from a real context loss.

### What differs from Android, and why

| | Android (WP-W4) | iOS (WP-W5) |
| --- | --- | --- |
| A failed fetch | held, replayed, "could not be loaded" line, withdrawn by a proven session | **drawn once, quiet, no replay**: an extension runs once per push and cannot redraw; the envelope stays on the server, unserved, until the app registers (swept) or the cap evicts it; the app's lists are authoritative |
| In front | no line (the open app has the content) | **the line is drawn in front too**: the extension cannot tell the app is open, and cannot withhold an alert (no filtering entitlement, [N1](content-free-push.md#42-ios-apns-alert--notification-service-extension)) |
| Identity of the draw | the notification tag = `envelopeId`, plus a draw ledger | none: APNs delivers a push once and the extension cannot set the request identifier; the post's replace-in-place is the `collapseId` removal above |
| The admission | `welcome_request_pending` admitted in the background | never sent to iOS, not acted on |
| The account | bound at arrival, checked at dispatch | read once from `push_context.json` at the fetch (a foreign id answers `gone`); a sign-out in the seconds between the fetch and the draw leaves one notification for content the account already received, as a full push in flight would |
| The device report | counts nothing for an envelope | the extension and the app write no device report for a wake of either kind, so `push_wake_daily` is unchanged |
| What proves the session | a registration the server answered, in the same foreground session | the registration itself, held until visible |

### What this does NOT do

It flips no switch and does not write the held migration WP-W3c (the drop of `wakeCapable`), which is a
separate step once both platforms have shipped version 2. WP-W7 (retiring the full path) follows both.
