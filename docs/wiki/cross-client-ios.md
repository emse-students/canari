# The cross-client campaign on the iPhone

**What it takes to run the [board](cross-client-testing.md)'s ladder on the iPhone 12 as well as on
the Mi 9T: every row classified, the adapter that exists, and the observables still owed.** Written
2026-10-01; the FIRST LIVE SESSION ran the same day, and
[what it confirmed and what it changed](#the-first-live-session-2026-10-01) is below. No board ROW has
run on I1 yet - the rows are not ported (see [What is owed](#what-is-owed)). The campaign's design is [cross-client-campaign](cross-client-campaign.md);
the bench build is [mobile](frontend/mobile.md#a-build-for-the-phone-on-the-bench).

## The seats

- **`I1` is the iPhone, logged in as the OWNER** - the device name carries the platform, as `A1` does
  (`phone-platform.mjs`). `names.mjs` gains `PORTS.I1` (the inspector bridge, 9444), `ORIGIN.I1`
  (`tauri://localhost`), `ACCOUNT_OF.I1` and `UDID_OF.I1` (template: `names.example.mjs`).
- **A phone row** (`+A1`, `+push`) runs with I1 in A1's seat.
- **A browser row** (`W1 W2`) runs with I1 in **W1's** seat - the owner's client becomes the iOS app;
  W2 stays the peer's browser. A row with no I1 in it measures nothing about iOS.

## What exists (this change)

| Piece | What it gives a row |
| --- | --- |
| `phone-ios.mjs` | `phone.mjs`'s interface, name for name and sync for sync: lifecycle over WDA (`apps/state`, `activeAppInfo`, `terminate`), Notification Center as the shade (`notifications`, `awaitNotification`, `tapNotification`, `undecryptedInShade`, a `deviceNowMs` floor), the syslog as logcat (`startSyslog`, `console_`, `syslogSince`, `apnsReceipts`), `ensure` against the WebKit inspector bridge, `unlockPin`. What has no counterpart throws `NotOnIos` naming the iPhone's route |
| `phone-any.mjs` | `CANARI_PHONE=ios` picks `phone-ios.mjs`, unset keeps `phone.mjs`; a row switches by its import line |
| `device.mjs` | `--device I1` arms the iPhone (`armIfPhone`), so the atoms resolve it like A1 |
| `webkit-console.mjs` + `watch.mjs` | the iPhone's console (`Console.messageAdded`) reaches the classifier as `Log.entryAdded` - without it every iPhone window would read clean by construction |
| `tools/ios-device/ios.mjs` | `state`, `active`, `terminate`, `locked`, `unlock`, `flat` (now with each element's `label` and `value`, which is how a switch is read), `longPressAt`, and since C1 `perform` (one W3C touch sequence), `webviewRect`, `openUrl`, `type -` (stdin, for a secret; clears the field, sets it in one call, reads it back - exact, or by length for a secure field - never prints it; `--submit` presses Return after the read-back, `--keys` is raw events for the device passcode keypad only; a newline or backspace in the text is refused); `tap <text>` taps a Button/Link over a same-named label, refuses an ambiguity, and refuses a tap in the KEYBOARD BAND while a text field is the focused element (`--over-keyboard` is the caller's per-call opt-out and logs each use; `--no-guard=<reason>` skips the check entirely, for taps inside a FOREIGN process - Settings, Control Centre, system alerts, the shade - and logs the reason; a notification reply is typed with `--keys`, a foreign field has no `element/active` to read back; a value that is itself `--submit` or `--keys` must come through stdin). **The band is an iPhone 12 PORTRAIT measurement** (the keyboard starts at 519 of 844 pt, `KEYBOARD_TOP = 0.615`); the keyboard is another process and absent from the accessibility tree, so presence is read from the focused element, and WebKit keeps that focus after the keyboard is dismissed (a visible refusal, never a silent pass). The 2026-11-04 `gammag` and 25-bullet defects were taps on a button the keyboard covered, which pressed a key; the harness opts out only for the sign-in field taps and a reply's Send ([self-test](../../tools/cross-client-harness/archive/ios-device-selftest.mjs)); asking about the app, swiping, typing or opening a URL never launches it |
| `webkit-input.mjs` (C1) | the WebView's input: under `CANARI_PHONE=ios`, the connection `cdp.mjs`'s `connect()` opens on `PORTS.I1` performs every `Input.*` frame as a WDA touch or key - see [C1](#c1---the-input-seam-done) |
| `phone-ios.mjs`, second half | the WDA-only observables O3, O6-O11 below, each ending in a proof read back from the device |
| `login.mjs --device I1` | the launcher click through C1, then `signInThroughSheet` (O9); the proof is the app holding a session, as on every other client |
| `iosbench.mjs` | the app asked about its own native stores (O5, O15) - spawned, so `phone-ios.mjs`'s readers stay synchronous |
| `webkit-files.mjs` | a fixture into the composer on WebKit (O14), used by `chat.mjs attachFiles` |

**The bench before a run**: a BENCH build (`ios.yml` with `local_url` - it adds `tauri/devtools`, so the
WKWebView is inspectable; a store build is not), `python tools/ios-device/wda-daemon.py`,
`pymobiledevice3 webinspector cdp --port 9444`, then `bun phone.mjs`-style arming through `--device I1`.

**On a STORE build the app's own log is still readable, and one WDA query HANGS the daemon doing it**
(Tier A E6, `1.5.1-alpha.8`, 2026-10-30). The route: Settings > About > the save-the-log button writes
the file to Files ("On my iPhone"); open it there, tap Quick Look's search, `ios.mjs type` the
query, and read the hit with `ios.mjs shot`. **Never `tree`, `find`, `flat` or a `value` read while
Quick Look shows a large log**: WDA serialises the whole text view, the call never returns and every
later call queues behind it - the daemon must be stopped and restarted (`wda-daemon.py`), and a
blind recovery tap can land on the home button. The search plus a screenshot reads the same line in
seconds. That is how E6's receive half was read from the iPhone's own `CALL_REPORT`.

## C1 - the input seam (DONE)

`cdp.mjs`, `chat.mjs`, `comm.mjs`, `pin.mjs` and the rows type with `Input.insertText` and click with
`Input.dispatchTouchEvent`/`dispatchMouseEvent` - ~70 call sites - and the WebKit protocol has no `Input`
domain. **So the seam is the connection, not the callers**: `connect()` wraps `send` for the one
connection that is the iPhone (`CANARI_PHONE=ios` AND the socket's port is `PORTS.I1`), and
`webkit-input.mjs` performs each `Input.*` frame on the device. With `CANARI_PHONE` unset the predicate
answers before reading anything and every connection keeps the plain CDP `send` (`cx.webkitInput ===
false`, asserted); under `CANARI_PHONE=ios` the browsers keep theirs too, since W2 stays one.

- **A click** is a WDA touch at the element's SCREEN point: the WebView's rectangle from WDA (re-read
  when the layout viewport changes size - the keyboard shrinks the frame), plus the content inset UIKit
  adds above the page (the frame height `documentElement.clientHeight` does not fill: 47 pt on the iPhone
  12 when the shell is not edge to edge, 0 when it is), plus the visual viewport's offset and scale.
  `armClickRecorder` still names what took the click, so a wrong origin fails as `click missed its
  target` with the point - which is how the first live run checks the geometry.
- **A touch is recorded and replayed at its release**, as one W3C gesture with the durations the caller
  spent: a tap stays a tap, `longPressBubble`'s 700 ms stays an OS long press (on the iPhone the CDP
  branch IS the real finger), `dragTo` keeps its moves. WDA has no finger that stays down between two
  requests, so `holdAndSlide({ release: false })` REFUSES on the iPhone (`WebKitInputUnsupported`), and
  `dragTo`'s target centre, re-read "after the lift", is read before the finger lands there.
- **Text** is WDA keys, one character each, in process (never an argv). An empty `insertText` deletes
  only a selection, as in Chrome. Enter and Backspace map to Return and Delete; **Escape, Tab and the
  arrows refuse** - the soft keyboard has none, and a key reported sent that did nothing is a gesture
  that lies. A row that closes a sheet with Escape taps its close control on the iPhone.
- **A hover** (`parkPointer`, a `mouseMoved` with no button) performs nothing: a touch screen has no
  pointer.
- `chat.mjs`: `isPhone` covers I1 (`isIosApp`), the `adb input swipe` branch is Android's only
  (`isAndroid`), and `goto`'s reload refusal and `openDM`'s parking apply to I1 as to A1 - the same Tauri
  shell, the same PIN re-lock.

Pinned by `archive/webkit-input-selftest.mjs`; **nothing has run on the iPhone**.

## What is owed

**Each row is a mechanical port**: `import phone from '../phone-any.mjs'`, `WEBVIEW_MATCH` and
`PORTS.I1` instead of `'tauri.localhost'` and `PORTS.A1`, `syslogSince` for `logcatSince`. And the
row-specific observables below - O3 and O6-O11 are functions of `phone-ios.mjs` now, each ending in a
proof read back from the device and pinned by `archive/ios-observables-selftest.mjs` over a scripted
iPhone. Their LABELS are the expected ones (French first, the bench phone's language) and the first live
run re-pins them.

| Id | Observable | Route on the iPhone | State |
| --- | --- | --- | --- |
| O1 | the console | `webkit-console.mjs` | DONE |
| O2 | the shade | Notification Center through WDA | DONE |
| O3 | network conditions on the phone | `setAirplaneMode(on)`: Control Center, airplane AND Wi-Fi read back (iOS restores a Wi-Fi turned on inside airplane mode, and Wi-Fi is the estate's network); `setLinkConditioner(profile \| null)`: Settings > Developer > Network Link Conditioner, its Enable switch read back - `Network.emulateNetworkConditions` does not exist in WebKit | DONE, fixtures only; the profile row is tapped, not proven |
| O4 | APNs delivered | `requireFreshFcmLink` under `CANARI_PHONE=ios` proves the receipt WITNESS instead (the syslog capture running and receiving, else `SETUP-FAILED`); after the wait the row records `apnsEvidence(since)` (`apsd` lines naming the app) beside the server's `[PUSH_SEND] ... platform=ios` | DONE, unrun |
| O5 | the native stores | `bench_native_store`, a command compiled into the BENCH build only, asked through the WebView (`iosbench.mjs`): `nativeResidue`, `nativeFootprint`, `graineMirrorSessions`, `forgetGraineMirror` answer as on Android, plus `mlsStateIdentity`, `snapshotMlsState`, `restoreMlsState`, `damageMlsState('truncate' \| 'flip')` | DONE, unrun |
| O6 | user force-quit | `forceQuit()`: the app switcher (slow drag from the bottom edge, held) and the card flicked off, then PROVEN dead - on iOS it stops background pushes, so it is LIFE-3's subject, not `forceStop` | DONE, fixtures only |
| O7 | system settings | `openSettings(path)` from the ROOT (Settings ended first), `openAppSettings()` (Apps > Canari on iOS 18, Canari on the root before), `setNotificationsAllowed(on)` read back | DONE, fixtures only |
| O8 | reboot | `reboot()`: `pymobiledevice3 diagnostics restart`, usbmux SEEN losing the phone (a restart not taken is refused) and finding it again; stops at Before First Unlock - the first unlock is a human's, then `wda-daemon.py` | DONE, fixtures only |
| O9 | a fresh device | `freshInstall(ipa)`: uninstall proven by `apps list`, `sign-install.mjs`, installed proven; `signInThroughSheet` answers the consent alert and the IdP's two stages with RETURN ([phone-comparison](phone-comparison.md)), the password through stdin; `login.mjs --device I1` drives it | DONE, fixtures only |
| O10 | a cold deep link | `openDeepLink(url)`: WDA `POST /session/:id/url` with NOTHING launched first (`cold` reported), Safari's "Ouvrir" answered, done when the app is in front | DONE, fixtures only |
| O11 | notification actions | `notificationAction(needle, 'reply' \| 'mark_read', { text })`: long press in Notification Center, the action by the title in the app's own `Localizable.strings`, a reply typed and sent; taken = the button gone | DONE, fixtures only |
| O12 | calls | CallKit's UI and the mic/camera alerts through WDA; the server's `[apns-voip]` lines | owed (calls are held off) |
| O13 | how a notification is filed | `interruptionLevels(since)`: the `filed interruptionLevel=` line the extension (`by: 'nse'`) and the app's own poster (`by: 'app'`) write on a BENCH build - `timeSensitive` for a mention, `active` for a message, iOS having no channels | DONE, unrun |
| O14 | a file into the composer | `chat.mjs attachFiles` on a WebKit page: the page builds the `File`s and fires `change` on the composer input (`webkit-files.mjs`) - the app's path from the pick on; the system picker itself still needs WDA | DONE, unrun |
| O15 | the refresh credential | `clearRefreshCredential()`: `tauri://localhost` keeps it in `auth-native.json`, not a cookie ([sessions](sessions.md)); erased through the store plugin's LIVE instance, so the running app reads it gone | DONE, unrun |
| O16 | a refused wake (2026-12-19) | `refuseWake(on)` (`phone-ios.mjs`): `bench_native_store` op `refuse_wake` raises a flag file `bench_refuse_wake` in the App Group, and the notification extension of a BENCH build (`CANARI_BENCH`) then fails its wake fetch as `transport` (`[CanariNSE] [BENCH] wake fetch refused by the bench flag`, `outcome=fallback cause=wake-transport`) while APNs still arrives and dev stays reachable. Lower it after the sitting | DONE, unrun |

### The bench observables: what they are, and why a store build cannot carry them

O5, O13 and O15 are product code, so they are **compiled in, never switched on**. A `local_url`
dispatch of `ios.yml` - the bench build, which already adds `tauri/devtools` and refuses `publish` -
adds the Cargo feature `bench-observables` (the `bench_native_store` command,
`src-tauri/src/commands/bench.rs`) and the build condition `CANARI_BENCH` (the filing lines, in
`NotificationService.swift` and `canari_push.mm`). No release path sets either.
`.github/scripts/bench-observables.sh` then reads the BUNDLE: every store archive must contain none
of the four markers, and every bench build must contain all four - the second half is what stops
the first from passing by searching the wrong place. O14 needs no product code; its gate is that
only a bench build is inspectable at all.

**What the app's answers cost, and Android's do not.** `run-as` reads a dead app's files; here the
APP answers, so every native reader needs the app **running, in front, with the bridge up**, and
answers `{ error }` otherwise - it never launches the app to ask, since a launch re-mirrors the
stores it is reading. `graineMirrorSessions` counts the App Group's copy, the one the extension opens
a push against; `forgetGraineMirror` removes both copies, because the app re-mirrors its own into the
App Group at its next resign-active. `damageMlsState` is refused by the app without a snapshot.
A damage or restore changes the FILE: the row then `forceStop()`s and relaunches, and reads
`mlsStateIdentity()` to prove the reload took it.

**What the first live session must confirm** (each shape below is the expected one, pinned by
`phone-ios-selftest.mjs`, never yet read off the device):

1. The bridge answers `/json/list` with a `tauri://localhost` page and `iosbench.mjs` gets a value
   back (the call is started and polled through `window.__canariBench`, so it does not depend on
   whether the bridge forwards `awaitPromise`).
2. `nativeStore('list')` names a non-null `group` - the App Group path through the Objective-C
   runtime - and `nativeResidue()` on a signed-in phone is non-zero.
3. After `damageMlsState('flip')`, `forceStop()`, `launch()`, `mlsStateIdentity()` still shows the
   damaged digest: nothing in the dying app wrote `mls.bin` back first.
4. A mention and a plain message each produce one `filed interruptionLevel=` line in `syslogSince`,
   under the extension's process name, and NOTIF-16's two levels differ.
5. `attachFiles` on the iPhone stages the fixture (the composer shows its tray): WebKit accepts
   `input.files = dataTransfer.files`.
6. `clearRefreshCredential()` answers `{ had: true, present: false }` and the next refresh is a
   clean re-login (TAB-6).
7. `syslogWitness()` grows within its 10 s on an idle phone, and `apnsEvidence` counts the `apsd`
   line of a delivered push - the `apsd` wording itself is still the expected one.

**What the first live session must confirm before any row's verdict is believed** - each is a shape
the fixtures assume:

1. **C1's origin**: one `realClick` on a known control (the bottom nav) with the shell edge to edge AND
   with the keyboard up; the recorder must name the control, not `click missed its target`. That
   settles the WebView rect WDA returns (`XCUIElementTypeWebView`), the content inset, and whether the
   keyboard resizes the frame or only the visual viewport.
2. **C1's keys**: WDA `/wda/keys` reaches a WebView field focused by a WDA tap (the composer, a PIN
   field), and Return submits where Enter did.
3. **C1's long press**: `longPressBubble` opens the sheet with the replayed 700 ms press (MUT-18).
4. **The labels**: Control Center's airplane and Wi-Fi switches and their `value`; the switcher card's
   label and type; Settings' "Apps" row (iOS version), "Autoriser les notifications", the Developer
   menu's NLC rows; the consent alert and the IdP host on the sheet; Safari's "Ouvrir"; the expanded
   notification's action buttons.
5. **O8**: `pymobiledevice3 diagnostics restart --udid` is taken over usbmux, and how long the phone
   stays unlisted.

## The first live session (2026-10-01)

Bench build of `main` at `4af29a0a0` (`ios.yml` run 36865179190, `local_url` = the workstation's LAN address, port 8081),
signed and installed by `sign-install.mjs`, iOS 27.0.1. `PYMOBILEDEVICE3` must name the exe when it
is not on `PATH` (on the workstation it is in the user's Python `Scripts` directory).

**Confirmed on the device:**

- The bridge answers `/json/list` with ONE `tauri://localhost` page; `iosbench.mjs --op list` answers,
  with a non-null `group` (the App Group: `mls.bin`, `graine_seeds.json`, `push_context.json`, ...),
  and `--op mls` gives a digest (O5 confirmations 1 and 2).
- **C1's origin**: the WebView is EDGE TO EDGE (`0,0 390x844`, content inset 0). A `realClick` on the
  feed's "Suivis" filter was named by the recorder (`expected: true`) and moved `aria-pressed`.
- **The keyboard RESIZES THE FRAME**: with it up, WDA reports the WebView 543 pt tall and the layout
  viewport follows (390x543); a long press at the page's point still hit its bubble.
- **C1's keys**: a WDA tap focused the PIN field and `/wda/keys` typed six characters, read back, and
  the unlock was accepted. A message typed into the composer reached the peer (`recv.mjs`). Return
  was not exercised (the submit buttons are activated).
- **C1's long press**: `longPressBubble`'s replayed 700 ms press opened the action sheet (MUT-18's
  gesture).
- **The syslog format** is the expected `<date> <time> <process>{<image>}[<pid>] <<level>>:`, and
  `syslogWitness` grows (231 lines in 1 s).
- **`identity.mjs`**: `I1 owner / owner (socket) ok`.

**What it changed in the rig** (each found by the first real run, each pinned):

| Found | Fix |
| --- | --- |
| `identity.mjs` read I1 as acting as `null`: `tauri://localhost` keeps no cookie jar, so `canari_ws_token` is absent by construction | on an origin with no cookie jar the subject is the user half of the gateway's `user:online:{claims.sub}:{deviceId}` key (`subjectsOfDeviceSocket`) |
| `pin.mjs`: "no unlock modal" with the keypad on screen - the erase key is a Lucide icon with an `aria-label`, never the `⌫` text the probe and two self-tests modelled, so the keypad clause was false on EVERY phone | the keypad is its ten digit keys (`KEYPAD_EXPR`); the erase key is the labelled, textless button in the `0` key's group |
| `pin.mjs`: "NOT ON THE LOCAL ESTATE: it called the workstation's LAN address on port 8081" - the iPhone's only route to the same nginx | `localAliases`: this machine's own IPv4 addresses on SITE's port are the same estate; another LAN host is still a stranger; `pin.mjs` now calls `estateVerdict` instead of a copy |
| `ensureChat`: `text=Discussions` not found - the bottom bar is the plugin's native UITabBar, outside the DOM, with UNTITLED items (a decision, `NativeTabBar.svelte`) so WDA's flat tree drops three of four | `ios.mjs tabs` (class chain) and `tapNativeTab(placeId)`, the slot found by `places.ts`' `mobileNav` order and proven selected |
| `realClick('[aria-label="Retour au menu"]')`: "no stable element" - WP-G2's header and "+" are native glass, the web twin `visibility: hidden` under the thread | on I1 a hidden twin with an `aria-label` is tapped as the native Button of the same label (`tapNativeButton`) |
| `send.mjs`: "NO POST /api/mls/send" for a send the server took - every API call of the app goes through the Rust HTTP plugin, invisible to the WebView | on I1 the witness is chat-delivery's `[SEND] START sender=<user>:<device>` / `DONE` (`sendtrace.mjs`) |

**O4 is BLOCKED, not unrun**: a push to the bench build is REFUSED before APNs - see
[push on the bench](#push-on-the-bench-build-is-refused-by-firebase-invalid-apns-credential).

### Push on the bench build is refused by Firebase: `Invalid APNs credential.`

Measured 2026-10-01 against the local estate. The bench build is signed with a DEVELOPMENT profile,
so `sign-install.mjs` sets `aps-environment: development` and the FCM token registers a SANDBOX APNs
token. A DM from W2 to the owner, the app in the background:

- Mi 9T (same send, same local service account): `[PUSH_SEND] FCM sent ... platform=android`.
- iPhone, both registered iOS tokens: `[PUSH_SEND] FCM failed ... err=Error: Invalid APNs credential.`
  (`messaging/third-party-auth-error`); no `apsd` line naming the app in the syslog.
- Production, last 72 h: **366** `FCM sent ... platform=ios`, **0** `Invalid APNs credential` - store
  builds, PRODUCTION APNs tokens, same Firebase project.

So the service account is accepted (a foreign one is `mismatched-credential`, never an APNs error),
and the refusal is FCM's own leg to Apple for the SANDBOX environment. MEASURED: production tokens
deliver, sandbox tokens are refused, from one project. INFERRED, not read (no agent here can open the
Firebase console): the project's Apple app config holds a credential for the production environment
only. An APNs `.p8` key is per team and valid for both environments at Apple, but the console takes
it per environment ("Development APNs auth key" / "Production APNs auth key"), so the expected fix is
uploading the same `.p8` in the development slot (Project Settings > Cloud Messaging > Apple app
configuration) - a console click for the account holder, nothing in this repository. Re-running the
same DM afterwards settles it: `FCM sent ... platform=ios` and an `apsd` line, or a different error. Until then every push row on I1 (O4, O11,
O13, NOTIF-*, MENTION-2/3, LIFE-2/3/5/8) cannot run.

## The notification-tap deep link on the iPhone (first reading, 2026-10-05)

The bench build already on the phone (1.0.3, `local_url` the workstation's LAN address on port 8081, inspectable
through `pymobiledevice3 webinspector cdp --port 9444`, `bench_native_store` answering) was measured
with `openDeepLink('fr.emse.canari://chat/<id>')` (O10) and the WebView console recorded over the
bridge. **No real push is possible on this bench** (sandbox APNs credential, above), so the native
half of a REAL tap - `didReceiveNotificationResponse` and its own `openURL` - is NOT observed; what
is proven is everything from the scheme onward.

- **PROVEN, cold and warm**: UIKit delivers `UIOpenURLAction`, and the page logs `[hooks] Deep-link
  listener registered`, `[hooks] launch URL read on attempt 1, 11ms after the bundle ran` (cold),
  `[hooks] onOpenUrl called with 1 URL(s)`, `[hooks] Processing URL` and `[notifNav] deep link
  received`. So the plugin's `current` is NOT empty on iOS and the scheme reaches the page: the
  `canari_push.mm` half of H1 (a cold `openURL` lost on its way to the plugin) is REFUTED for the
  scheme path, and H5 (listener late) with it.
- **FOUND, warm, JS routing (H4)**: a link to the SAME conversation a second time, from another
  page, is received and then DOES NOTHING - no `[notifNav] routing to /chat` line, the app stays on
  `/posts`. `ChatBackgroundService`'s `lastNavigatedNotifTarget` is set on the first landing and
  never reset, so `landingStep` answers `await-arrival` for a target it already routed to once. A
  link to a DIFFERENT id routes at once (`[notifNav] routing to /chat`, page `/chat`). Android runs
  the same code. A repeat tap on one conversation in a session is therefore dead; it is not the
  report of a first tap, which this does not explain.
- **COLD**: the link reaches the page, which then shows the encryption PIN gate (the app locks on
  every cold start); `notifNav.pending` is held and `isLoggedIn` gates the landing. Whether it lands
  after the unlock is NOT observed - an agent does not type the PIN. One human unlock settles it.
- **UNOBSERVED**: H2 (a notification with no `deepLink` because the NSE expired) and H3 (the
  self-`openURL` ignored). `canari_push.mm` already logs the tap's `deepLink` or its absence, and a
  non-URL; this pass adds the completion handler of the `openURL` (`success=0` means the system
  declined). The next real tap on a TestFlight or sandbox-credentialed build reads: `[CanariPush]
  notification tap type=... deepLink=...`, then `openURL completed success=...`.
- **SUPERSEDED 2026-11-01.** The real tap was read on `v1.5.4-alpha.1` and `canari_push.mm` never
  saw it: `tauri-plugin-notification` held the notification delegate slot and dropped every remote
  push. Canari takes the slot back at launch and the tap no longer `openURL`s: it waits in
  `pending_notification_tap.json` for the page ([mobile](frontend/mobile.md#one-notification-delegate-and-a-tap-that-waits-for-the-page-2026-11-01)).
  A tap now reads `[CanariPush] notification tap type=... deepLink=...`, `notification tap queued
  for the page: ...`, then `the page was told` (or `waits before the WebView` on a cold start), and
  on the page `[NotifTap] native tap taken: ...` followed by `[hooks] Processing URL`.

## Every row

`a` = runs with the adapter (once C1 lands), `b` = needs the observable named, `c` = what the row
tests does not exist on iOS. A `b` row whose observables are all `DONE` above is ported like an `a`
row once C1 lands and the live confirmations above hold; its class here stays `b` until then.

| Rows | Class | On the iPhone |
| --- | --- | --- |
| SETUP-1, SETUP-2 | a | `ios.yml` `local_url` + `sign-install.mjs`; uninstall with `pymobiledevice3 apps uninstall` (the jniLibs rescue is Android's) |
| SETUP-3 | a | `startSyslog()` |
| SETUP-4, SETUP-5, SETUP-9 | a | the browsers' own setup, unchanged |
| SETUP-6 | b | O9 |
| SETUP-7, SETUP-8 | b | O5 |
| MSG-1, MSG-1-cold, MSG-1b, MSG-3, MSG-6, MSG-7, MSG-9 | a | I1 as W1 (MSG-9 cuts W2, a browser) |
| MSG-2, MSG-5, MSG-8, MSG-8b | a | I1 as A1 |
| MSG-4 | b | O14 |
| MSG-10 | b | O3 |
| TYPE-1, TYPE-2, TYPE-3, TYPE-4, TYPE-5 | a | TYPE-3's tab kill is `forceStop()` |
| READ-1, READ-2, READ-3, READ-4, READ-5, READ-6, READ-7, READ-8, READ-9, READ-10 | a | READ-3's focus is the app in front; READ-5 stays `SKIPPED` (four readers) |
| MUT-1, MUT-2, MUT-3, MUT-4, MUT-5, MUT-6, MUT-7, MUT-8, MUT-9, MUT-10, MUT-11, MUT-12, MUT-13, MUT-14, MUT-15, MUT-16, MUT-17, MUT-18, MUT-19, MUT-20 | a | the phone's toolbar is the long-press sheet (C1 with `longPressAt`); MUT-20 stays `SKIPPED` |
| MUT-21 | c | the desktop HOVER bar is never rendered at phone width; the phone's sheet is MUT-18 |
| SEARCH-1, SEARCH-2, SEARCH-3, SEARCH-4, SEARCH-5, SEARCH-6 | a | |
| MENTION-1, MENTION-4, MENTION-5, MENTION-6 | a | |
| MENTION-2, MENTION-3 | b | O4 |
| FWD-1, FWD-2, FWD-4, FWD-5, FWD-5-repeat | a | |
| FWD-3 | b | O3 |
| GRP-1, GRP-2, GRP-3, GRP-4, GRP-5, GRP-6, GRP-7, GRP-8, GRP-9, GRP-10 | a | |
| COMM-1, COMM-2, COMM-3, COMM-4, COMM-5, COMM-6, COMM-7, COMM-8, COMM-9, COMM-10, COMM-11, COMM-12, COMM-13, COMM-15, COMM-16, COMM-17, COMM-19, COMM-20, COMM-21, COMM-22, COMM-23, COMM-24, COMM-25 | a | COMM-17's drag is C1 |
| COMM-14 | b | O4 |
| COMM-18 | b | O10 |
| DEL-1, DEL-2, DEL-3, DEL-5, DEL-6, DEL-9 | a | |
| DEL-4 | b | O14, O3 (throttle) |
| DEL-7 | b | O4 |
| DEL-8 | b | O5 |
| DEL-10 | b | O3 |
| TAB-1 | b | O4 - a backgrounded app is told by push |
| TAB-2, TAB-3, TAB-3b, TAB-5 | a | tab/browser closed = `forceStop()` + `launch()`; `Page.reload` exists in WebKit |
| TAB-4a, TAB-4b, TAB-4c | c | two tabs of one account: the app is one WebView |
| TAB-6 | b | O15 |
| TAB-7 | b | O3 |
| MULTI-1, MULTI-2, MULTI-5, MULTI-7, MULTI-8, MULTI-9, MULTI-10 | a | |
| MULTI-3 | b | O9 |
| MULTI-4 | b | O5 |
| MULTI-6 | b | O3 |
| LIFE-1 | a | |
| LIFE-2, LIFE-8 | b | O4 (LIFE-8's death is `kill()`, WDA terminate) |
| LIFE-3 | b | O6, O4 |
| LIFE-4 | c | Doze is Android's |
| LIFE-5 | b | O8, O4 - measures the NSE after a reboot; `CanariBootReceiver` is Android's |
| LIFE-6 | b | O3 |
| LIFE-7 | b | O7 |
| NOTIF-1, NOTIF-1b, NOTIF-2, NOTIF-3, NOTIF-4, NOTIF-4b, NOTIF-5, NOTIF-7, NOTIF-7b, NOTIF-7c, NOTIF-7d, NOTIF-9, NOTIF-12, NOTIF-13, NOTIF-14, NOTIF-15, NOTIF-17, NOTIF-17b, NOTIF-19, NOTIF-21 | b | O4 (NOTIF-15 without its Android channel clause; NOTIF-17 keeps its third-account block) |
| NOTIF-11 | b | O4, re-expected: a STACK of three under one `threadIdentifier`, not one InboxStyle notification |
| NOTIF-6, NOTIF-6b, NOTIF-6c, NOTIF-6d | b | O4, O11 - iOS has the reply and mark-read actions (`UNTextInputNotificationAction`) |
| NOTIF-8 | c | Doze is Android's |
| NOTIF-10 | b | O3, O4 |
| NOTIF-16 | b | O13 |
| NOTIF-18, NOTIF-20 | b | O4, O5 (the Graine mirror) |
| CALL-1, CALL-2, CALL-4, CALL-8, CALL-14, CALL-15, CALL-17, CALL-18, CALL-19, CALL-20 | a | |
| CALL-3, CALL-5, CALL-6, CALL-7, CALL-9, CALL-12, CALL-13 | b | O12 |
| CALL-10 | b | O12, O4 (a VoIP push) |
| CALL-11 | c | Doze is Android's |
| CALL-16 | b | O3 |
| HEAL-W1, HEAL-W2, HEAL-W3, HEAL-W4, HEAL-repair | b | O5 - the rewound client is I1 |
| HEAL-A1, HEAL-NEXT | a | the rewound client stays W2, a browser; I1 detects and repairs |
| HEAL-REVOKE-1, HEAL-REVOKE-6 | b | O5 |
| HEAL-REVOKE-2 | b | O5, O9 |
| HEAL-REVOKE-3, HEAL-REVOKE-4, HEAL-REVOKE-5, HEAL-REVOKE-7, HEAL-REVOKE-8 | b | O9 - the revoked iPhone signs back in |
| HEAL-REVOKE-9 | b | O3, O9 |
| HEAL-NEW-3, HEAL-NEW-4, HEAL-NEW-11, HEAL-NEW-13 | a | I1 is the responder |
| HEAL-NEW-5, HEAL-NEW-5b | b | O4 - a backgrounded or killed responder is woken by push |
| HEAL-NEW-0, HEAL-NEW-1, HEAL-NEW-2, HEAL-NEW-6, HEAL-NEW-7, HEAL-NEW-8, HEAL-NEW-9, HEAL-NEW-10, HEAL-NEW-12, HEAL-NEW-14, HEAL-NEW-15 | b | O9 - the fresh device is I1 |
| PIN-1, PIN-3, PIN-4, PIN-5, PIN-7, PIN-8, PIN-9, PIN-11 | a | PIN-8's outage is the estate's; PIN-9 is an app relaunch |
| PIN-2, PIN-6, PIN-10 | b | O5 |
| CORRUPT-3 | a | the vault blob is in the WebView's `localStorage` on the app too (`deviceKeyVault.ts`) |
| CORRUPT-1, CORRUPT-2, CORRUPT-4, CORRUPT-5, CORRUPT-6, CORRUPT-8, CORRUPT-9, CORRUPT-10 | b | O5 (CORRUPT-6 also O4) |
| CORRUPT-7 | c | the app keeps messages in SQLite, not the web IndexedDB store ([mobile](frontend/mobile.md#local-message-store)) |

**Counts (253 rows): 143 `a`, 102 `b`, 8 `c`.** The `c` rows are not iOS rows; each still tests a live
Android or web mechanism, so it leaves the iOS ladder and stays on the board.
