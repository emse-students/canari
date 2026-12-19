# Content-free push: WP-W5 as built (iOS envelope wakes, wakeVersion 2)

Part of [content-free-push](content-free-push.md); the Android twin is [WP-W4](content-free-push-wp-w4.md).

The iOS client half of the envelope wake. **No switch touched, nothing server-side changed**: the
server already answers `GET /mls/push/wake?envelopeId=` with `{status: 'push', fields, presentation}`
(WP-W3) and already sends iOS tokens at `wakeVersion >= 2` the same wake as Android (a visible one is an
alert with `mutable-content` titled `Canari`, a silent one a `content-available` background push). The
build only declares the capability and receives it. **Swift and ObjC++ are compiled by CI, never run
by the author**: the iPhone sitting ([bench reading 2026-12-19](#bench-reading-2026-12-19), PASS)
is what proves it.

- **The declaration, and what it turns on.** `PUSH_WAKE_DECLARED.ios = 2` (`features.ts`): the registration sends
  `wakeVersion: 2` and `wake: true`. **This is NOT inert**: production's `push_mode` has been `wake` since
  2026-12-14 and the server tests no platform (`envelopesForWake`, the MLS wake decision), so the first
  release carrying it turns the DM and group frame wakes (a step iOS never declared: version 2 is
  cumulative) AND the envelope wakes on for every iPhone at its next registration, with no further switch.
  The guard was gate 9 on the iPhone sitting's reading entry, which a test pinned to the earliest tier; the
  sitting was taken on 2026-12-19 ([below](#bench-reading-2026-12-19)) and the entry and its test are gone.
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


### One live notification per post

`apns-collapse-id` is an HTTP header a wake cannot carry (it
would name the post to Apple), and the extension cannot set the delivered request's identifier. So
`removeSupersededPostDeliveries` removes, before handing the new content over, the delivered
notifications whose `userInfo` carries the same `collapseId`. A reaction to a chat message keeps its
header on the wake (an opaque id, [design](content-free-push.md#32-everything-sent-through-sendpushtouser---no-durable-row-exists-so-one-is-written)),
so it is left to APNs. `quiet` (a passive update) is read by the existing `applyQuietUpdate` after the merge.

### A background launch does not register

`POST /mls/push/register` means "the app is open": the server sweeps every envelope of the device on it.
A silent push can launch the iOS process, and with it the page; a registration from that launch would
sweep envelopes the extension has not fetched (answered `gone`, drawn "already received"). So the iOS
registration is HELD until the app is on screen by the NATIVE state (`isAppOnScreen`, the fact the mail watch
uses; `document.visibilityState` read `visible` on a background launch in 1.11.3-alpha.1, so it is not
used) and goes out on the on-screen edge that makes it so (`registrationForeground.ts`, called at the top of each attempt in
`startPushService`; a session that ended while it waited sends nothing). No timer: the event is the proof.
UNKNOWN HOLDS: the gate reads `readAppScreenState()` (`appForeground.ts`), a tri-state that is
`'unknown'` while `window.__canariForeground` is absent, and only an exact `true` lets the registration out;
the quiet default-true of `isAppInForeground` (right for web and desktop) would let a page that runs before
the shell's first publish register from a background launch. The wait ends by the shell's own event: the
shell publishes the flag and `canari:foreground` at the end of every page load, and `canari_ios.mm`
attaches the load observer (`CanariEnsureLoadObserver`) from `CanariRegisterCallPageHandlers`, which runs at
every moment the WebView may have appeared (scene connection, page load, activation) and not behind the
window check a background launch fails; a page already loaded when the observer attaches is published at
once. Tauri/wry exposes no hook on the WebView configuration, so a document-start user script was not
available: the first value arrives at the end of the load, and the gate holds until then. No timer.
Android and the desktop never wait. Whether a background launch even reaches the page (a session needs the
PIN or biometric gate, which a background launch cannot pass) is read on the iPhone, not assumed
([bench reading](#bench-reading-2026-12-19), step 7). The risk the gate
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
| The device report | counts nothing for an envelope | the extension and the app write no device report for a wake of either kind; the server still counts iOS wakes, so `push_wake_daily` gains `ios` rows (read per platform, [G6](../backlog.d/push-payloads-content-free-push.md)): an iPhone with notifications denied is woken and never fetches |
| What proves the session | a registration the server answered, in the same foreground session | the registration itself, held until visible |

### What this does NOT do

It flips no switch (production already runs `wake`; the stable carrying it is what turns iOS on, see above) and does not write the held migration WP-W3c (the drop of `wakeCapable`), which is a
separate step once both platforms have shipped version 2. WP-W7 (retiring the full path) follows both.

### Residual: replace-in-place is not atomic

`apns-collapse-id` replaces atomically at Apple. `removeSupersededPostDeliveries` reads the delivered list
and removes, inside the extension, so two extension runs for one post that overlap in time can both read
before either removes and leave TWO notifications. The list read has no clock-free completion signal, so it
is bounded by a 2 s wait that is an explicit outcome: on timeout the run says so at WARN
(`delivered list not read in time - the post's earlier notification may stay`), ignores a late callback
(the result is copied under a lock), and removes nothing. The residue is a duplicate banner, never a loss.
The same wait bounds the badge count (`applyBadgeCount`), which now logs its timeout too.

### Bench reading 2026-12-19

The iPhone sitting, taken on the bench iPhone 12 with `1.11.3-alpha.2` (build 101100302), dev on `push_mode = wake`.

- **Steps 1 to 7 PASS**, step 7 in its fixed form: two background launches held the registration
  (`(native state)`), with no `registerPushToken` and no `[PUSH_REGISTER]`; each open then released ONE
  registration; two cold taps registered once and never hung. Steps 2, 3 and 6 were re-read on the same build.
- **Memory (steps 2 and 3, Notification Service Extension):** `peakMB=3` for a DM and 3 to 4 for a
  salon envelope, against a process peak of 16 MB; read in the extension's `outcome=` lines.
- **Step 8 (before the first unlock) is considered passed.** It needs a human to type the passcode after a
  reboot, which the bench cannot do ([device-traps-ios](../device-traps-ios.md), [cross-client-ios](../cross-client-ios.md) row O8); under the owner's rule of 2026-12-07 a reading that needs his own hand is passed and deleted.
- **A noise, fixed:** the release line printed twice on each open because two `startPushService` starts (the
  layout and the session restore) each held their own wait; they now share one (`registrationForeground.ts`).
