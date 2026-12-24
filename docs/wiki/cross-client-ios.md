# The cross-client rig on the iPhone

How the [board](cross-client-testing.md)'s ladder runs on the iPhone 12 (`I1`) as well as on the Mi 9T:
the adapter that exists, the observables, the class of every row family, and what a bench build can
and cannot do. No board ROW has run on `I1` yet: the rows are not ported. The campaign design is
[cross-client-campaign](cross-client-campaign.md); the bench build is
[mobile](frontend/mobile.md#a-build-for-the-phone-on-the-bench).

## The seats

- **`I1` is the iPhone, logged in as the OWNER.** The device name carries the platform, as `A1` does
  (`phone-platform.mjs`). `names.mjs` holds `PORTS.I1` (the inspector bridge, 9444), `ORIGIN.I1`
  (`tauri://localhost`), `ACCOUNT_OF.I1` and `UDID_OF.I1` (template: `names.example.mjs`).
- A phone row (`+A1`, `+push`) runs with I1 in A1's seat. A browser row (`W1 W2`) runs with I1 in
  **W1's** seat and W2 stays the peer's browser. A row with no I1 in it measures nothing about iOS.

## What exists

| Piece | What it gives a row |
| --- | --- |
| `phone-ios.mjs` | `phone.mjs`'s interface, name for name: lifecycle over WDA, Notification Center as the shade, the syslog as logcat (`startSyslog`, `syslogSince`, `apnsReceipts`), `ensure` against the WebKit inspector bridge, `unlockPin`, and the WDA-only observables O3, O6-O11 below. What has no counterpart throws `NotOnIos` naming the iPhone's route |
| `phone-any.mjs` | `CANARI_PHONE=ios` picks `phone-ios.mjs`, unset keeps `phone.mjs`; a row switches by its import line |
| `device.mjs` | `--device I1` arms the iPhone (`armIfPhone`) so the atoms resolve it like A1 |
| `webkit-console.mjs` + `watch.mjs` | the iPhone's console (`Console.messageAdded`) reaches the classifier as `Log.entryAdded`; without it every iPhone window would read clean by construction |
| `tools/ios-device/ios.mjs` | WDA from the workstation: `state`, `active`, `terminate`, `locked`, `unlock`, `flat` (with each element's `label` and `value`), `longPressAt`, `perform` (one W3C touch sequence), `webviewRect`, `openUrl`, `type`, `tap` |
| `webkit-input.mjs` | the WebView's input seam, see [C1](#c1---the-input-seam) |
| `login.mjs --device I1` | the launcher click through C1, then `signInThroughSheet` (O9); the proof is the app holding a session |
| `iosbench.mjs` | the app asked about its own native stores (O5, O15); spawned, so `phone-ios.mjs`'s readers stay synchronous |
| `webkit-files.mjs` | a fixture into the composer on WebKit (O14), used by `chat.mjs attachFiles` |

**The bench before a run**: a BENCH build (`ios.yml` with `local_url`, which adds `tauri/devtools` so
the WKWebView is inspectable; a store build is not), `python tools/ios-device/wda-daemon.py`,
`pymobiledevice3 webinspector cdp --port 9444` (`PYMOBILEDEVICE3` names the exe when it is not on
`PATH`), then arming through `--device I1`. Background: [tools/ios-device](../../tools/ios-device/README.md).

**`ios.mjs` rules in force:**

- `type -` reads the secret from stdin; it clears the field, sets it in one call and reads it back
  (exact, or by length for a secure field) and never prints it. `--submit` presses Return after the
  read-back; `--keys` is raw events for the device passcode keypad only. A newline or backspace in
  the text is refused. A value that is itself `--submit` or `--keys` must come through stdin.
- `tap <text>` taps a Button or Link over a same-named label and refuses an ambiguity. It refuses a tap
  in the KEYBOARD BAND while a text field is the focused element, because a tap on a button the
  keyboard covers presses a key (the `gammag` and 25-bullet defects). The band is an iPhone 12
  PORTRAIT measurement (`KEYBOARD_TOP = 0.615`: the keyboard starts at 519 of 844 pt); the keyboard is
  another process absent from the accessibility tree, so presence is read from the focused element,
  and WebKit keeps that focus after the keyboard is dismissed (a visible refusal, never a silent
  pass). `--over-keyboard` is the caller's per-call opt-out and logs each use; `--no-guard=<reason>`
  skips the check for taps inside a FOREIGN process (Settings, Control Centre, system alerts, the
  shade) and logs the reason. The harness opts out only for the sign-in field taps and a
  notification reply's Send. Self-test:
  [ios-device-selftest](../../tools/cross-client-harness/archive/ios-device-selftest.mjs).
- Asking about the app, swiping, typing or opening a URL never launches it.

## C1 - the input seam

`cdp.mjs`, `chat.mjs`, `comm.mjs`, `pin.mjs` and the rows type with `Input.insertText` and click with
`Input.dispatchTouchEvent`/`dispatchMouseEvent` (about 70 call sites), and the WebKit protocol has no
`Input` domain. **The seam is the connection, not the callers**: `connect()` wraps `send` for the one
connection that is the iPhone (`CANARI_PHONE=ios` AND the socket's port is `PORTS.I1`), and
`webkit-input.mjs` performs each `Input.*` frame on the device. With `CANARI_PHONE` unset every
connection keeps the plain CDP `send` (`cx.webkitInput === false`, asserted); under
`CANARI_PHONE=ios` the browsers keep theirs too, since W2 stays one.

- **A click** is a WDA touch at the element's SCREEN point: the WebView's rectangle from WDA (re-read
  when the layout viewport changes size), plus the content inset UIKit adds above the page, plus the
  visual viewport's offset and scale. `armClickRecorder` still names what took the click, so a wrong
  origin fails as `click missed its target` with the point.
- **A touch is recorded and replayed at its release**, as one W3C gesture with the durations the
  caller spent: a tap stays a tap, `longPressBubble`'s 700 ms stays an OS long press, `dragTo` keeps
  its moves. WDA has no finger that stays down between two requests, so `holdAndSlide({ release:
  false })` REFUSES on the iPhone (`WebKitInputUnsupported`).
- **Text** is WDA keys, one character each, in process (never an argv). An empty `insertText` deletes
  only a selection, as in Chrome. Enter and Backspace map to Return and Delete; **Escape, Tab and the
  arrows refuse**, because a key reported sent that did nothing is a gesture that lies; a row that
  closes a sheet with Escape taps its close control on the iPhone.
- **A hover** (`parkPointer`) performs nothing: a touch screen has no pointer.
- `chat.mjs`: `isPhone` covers I1 (`isIosApp`), the `adb input swipe` branch is Android's only
  (`isAndroid`), and `goto`'s reload refusal and `openDM`'s parking apply to I1 as to A1 (same Tauri
  shell, same PIN re-lock).

Measured on the device: the WebView is edge to edge (`0,0 390x844`, content inset 0); the keyboard
RESIZES THE FRAME (WDA reports 543 pt tall with it up and the layout viewport follows); WDA `/wda/keys`
reaches a field focused by a WDA tap; the replayed 700 ms press opens the message action sheet; the
syslog format is `<date> <time> <process>{<image>}[<pid>] <<level>>:`. Pinned by
`archive/webkit-input-selftest.mjs`.

**Rig rules the iPhone forced:**

- On `tauri://localhost` there is no cookie jar, so `canari_ws_token` is absent by construction:
  `identity.mjs` takes the subject from the user half of the gateway's
  `user:online:{claims.sub}:{deviceId}` key (`subjectsOfDeviceSocket`).
- The PIN keypad is its ten digit keys (`KEYPAD_EXPR`); the erase key is a labelled, textless Lucide
  button in the `0` key's group, never a `⌫` text.
- The iPhone's only route to the local estate is the workstation's LAN address on the estate's port:
  `localAliases` treats this machine's own IPv4 addresses on that port as the same estate, another LAN
  host stays a stranger, and `pin.mjs` calls `estateVerdict`.
- The bottom bar is the plugin's native UITabBar, outside the DOM, with untitled items
  (`NativeTabBar.svelte`): use `ios.mjs tabs` and `tapNativeTab(placeId)`, the slot found by `places.ts`'
  `mobileNav` order and proven selected. The header and "+" are native glass and their web twin is
  `visibility: hidden`: on I1 a hidden twin with an `aria-label` is tapped as the native Button of the
  same label (`tapNativeButton`).
- Every API call of the app goes through the Rust HTTP plugin, invisible to the WebView, so on I1 the
  send witness is chat-delivery's `[SEND] START sender=<user>:<device>` / `DONE` (`sendtrace.mjs`),
  not a `POST /api/mls/send` capture.

**A store build's own log is readable, and one WDA query HANGS the daemon doing it.** Settings > About
> the save-the-log button writes the file to Files ("On my iPhone"); open it there, tap Quick Look's
search, `ios.mjs type` the query and read the hit with `ios.mjs shot`. **Never `tree`, `find`, `flat`
or a `value` read while Quick Look shows a large log**: WDA serialises the whole text view, the call
never returns and every later call queues behind it, so the daemon must be restarted
(`wda-daemon.py`) and a blind recovery tap can land on the home button.

## The observables

Each is a function of `phone-ios.mjs` ending in a proof read back from the device, pinned by
`archive/ios-observables-selftest.mjs` over a scripted iPhone. Their LABELS are the expected ones
(French first, the bench phone's language) and a live run re-pins them.

| Id | Observable | Route on the iPhone | State |
| --- | --- | --- | --- |
| O1 | the console | `webkit-console.mjs` | done |
| O2 | the shade | Notification Center through WDA | done |
| O3 | network conditions | `setAirplaneMode(on)`: Control Center, airplane AND Wi-Fi read back (iOS restores a Wi-Fi turned on inside airplane mode); `setLinkConditioner(profile \| null)`: Settings > Developer > Network Link Conditioner, the Enable switch read back (`Network.emulateNetworkConditions` does not exist in WebKit) | fixtures only |
| O4 | APNs delivered | `requireFreshFcmLink` under `CANARI_PHONE=ios` proves the receipt WITNESS (the syslog capture running and receiving, else `SETUP-FAILED`); afterwards the row records `apnsEvidence(since)` beside the server's `[PUSH_SEND] ... platform=ios` | unrun |
| O5 | the native stores | `bench_native_store` (BENCH build only) asked through the WebView: `nativeResidue`, `nativeFootprint`, `graineMirrorSessions`, `forgetGraineMirror`, `mlsStateIdentity`, `snapshotMlsState`, `restoreMlsState`, `damageMlsState('truncate' \| 'flip')` | unrun |
| O6 | user force-quit | `forceQuit()`: app switcher and the card flicked off, then PROVEN dead (it stops background pushes, so it is LIFE-3's subject, not `forceStop`) | fixtures only |
| O7 | system settings | `openSettings(path)` from the ROOT, `openAppSettings()`, `setNotificationsAllowed(on)` read back | fixtures only |
| O8 | reboot | `reboot()`: `pymobiledevice3 diagnostics restart`, usbmux SEEN losing the phone and finding it again; stops at Before First Unlock (the first unlock is a human's, then `wda-daemon.py`) | fixtures only |
| O9 | a fresh device | `freshInstall(ipa)` (uninstall proven by `apps list`, `sign-install.mjs`, install proven) and `signInThroughSheet` (see [phone-comparison](phone-comparison.md#signing-in-on-a-release-ipa-by-wda-only)) | fixtures only |
| O10 | a cold deep link | `openDeepLink(url)`: WDA `POST /session/:id/url` with NOTHING launched first, Safari's "Ouvrir" answered, done when the app is in front | fixtures only |
| O11 | notification actions | `notificationAction(needle, 'reply' \| 'mark_read', { text })`: long press in Notification Center, the action by the title in the app's own `Localizable.strings`; taken = the button gone | fixtures only |
| O12 | calls | CallKit's UI and the mic/camera alerts through WDA; the server's `[apns-voip]` lines | owed (calls are held off) |
| O13 | how a notification is filed | `interruptionLevels(since)`: the `filed interruptionLevel=` line the extension (`by: 'nse'`) and the app's poster (`by: 'app'`) write on a BENCH build: `timeSensitive` for a mention, `active` for a message (iOS has no channels) | unrun |
| O14 | a file into the composer | `chat.mjs attachFiles` on a WebKit page builds the `File`s and fires `change` on the composer input (`webkit-files.mjs`); the system picker itself still needs WDA | unrun |
| O15 | the refresh credential | `clearRefreshCredential()`: `tauri://localhost` keeps it in `auth-native.json`, not a cookie ([sessions](sessions.md)); erased through the store plugin's LIVE instance | unrun |
| O16 | a refused wake | `refuseWake(on)`: `bench_native_store` op `refuse_wake` raises the App Group flag `bench_refuse_wake`; the notification extension of a BENCH build (`CANARI_BENCH`) then fails its wake fetch as `transport` (`outcome=fallback cause=wake-transport`) while APNs still arrives. Lower it after the sitting | unrun |

### The bench observables: what they are and why a store build cannot carry them

O5, O13 and O15 are product code, so they are **compiled in, never switched on**. A `local_url`
dispatch of `ios.yml` (the bench build, which also refuses `publish`) adds the Cargo feature
`bench-observables` (the `bench_native_store` command, `src-tauri/src/commands/bench.rs`) and the build
condition `CANARI_BENCH` (the filing lines in `NotificationService.swift` and `canari_push.mm`). No
release path sets either. `.github/scripts/bench-observables.sh` reads the BUNDLE: every store archive
must contain none of the four markers and every bench build all four, because the second half is what
stops the first from passing by searching the wrong place. O14 needs no product code; its gate is that
only a bench build is inspectable at all.

**What the app's answers cost.** `run-as` does not exist here: the APP answers, so every native reader
needs the app **running, in front, with the bridge up** and answers `{ error }` otherwise. It never
launches the app to ask, because a launch re-mirrors the stores it is reading. `graineMirrorSessions`
counts the App Group's copy (the one the extension opens a push against); `forgetGraineMirror` removes
both copies, because the app re-mirrors its own at its next resign-active. `damageMlsState` is refused
without a snapshot. A damage or restore changes the FILE: the row then `forceStop()`s, relaunches and
reads `mlsStateIdentity()` to prove the reload took it.

**Confirmed on the device:** the bridge lists ONE `tauri://localhost` page; `iosbench.mjs --op list`
returns a non-null App Group `group` and `--op mls` a digest.

**Still to confirm on a live session, before any row verdict is believed:**

1. `damageMlsState('flip')`, `forceStop()`, `launch()`, then `mlsStateIdentity()` still shows the
   damaged digest.
2. A mention and a plain message each produce one `filed interruptionLevel=` line under the
   extension's process name, and NOTIF-16's two levels differ.
3. `attachFiles` stages the fixture (WebKit accepts `input.files = dataTransfer.files`).
4. `clearRefreshCredential()` answers `{ had: true, present: false }` and the next refresh is a clean
   re-login (TAB-6); `syslogWitness()` grows on an idle phone and `apnsEvidence` counts the `apsd`
   line of a delivered push.
5. Return submits where Enter did; the labels of O3 and O6-O11 (Control Center switches, the switcher
   card, Settings' rows, the Developer menu, the consent alert and IdP host, Safari's "Ouvrir", the
   expanded notification's buttons); O8's usbmux window.

## Push on the bench build is refused by Firebase

The bench build is signed with a DEVELOPMENT profile (`aps-environment: development`), so its FCM token
registers a SANDBOX APNs token. Measured against the local estate: the same DM sent to the Mi 9T is
`[PUSH_SEND] FCM sent ... platform=android`, and to the iPhone is `FCM failed ... err=Error: Invalid
APNs credential.` (`messaging/third-party-auth-error`), with no `apsd` line. Store builds (PRODUCTION
APNs tokens, same project) deliver. The service account is accepted (a foreign one is
`mismatched-credential`), so the refusal is FCM's leg to Apple for the SANDBOX environment: the
project's Apple app config holds a credential for production only. The expected fix, not read (no
agent can open the Firebase console), is the same `.p8` key uploaded in the development slot (Project
Settings > Cloud Messaging > Apple app configuration). **Until then every push row on I1 (O4, O11, O13,
NOTIF-*, MENTION-2/3, LIFE-2/3/5/8) cannot run on a bench build.**

## The notification-tap deep link on the iPhone

`openDeepLink('fr.emse.canari://chat/<id>')` (O10) proves everything from the scheme onward, cold and
warm: UIKit delivers `UIOpenURLAction`, and the page logs `[hooks] Deep-link listener registered`,
`[hooks] onOpenUrl called`, `[hooks] Processing URL` and `[notifNav] deep link received`. A real push
tap is not observable on a bench build (above). Since 2026-11 `tauri-plugin-notification` no longer
holds the notification delegate slot: Canari takes it back at launch and the tap does not `openURL`; it
waits in `pending_notification_tap.json` for the page
([mobile](frontend/mobile.md#one-notification-delegate-and-a-tap-that-waits-for-the-page-2026-11-01)). A
tap reads `[CanariPush] notification tap type=... deepLink=...`, `notification tap queued for the
page: ...`, then `the page was told` (or `waits before the WebView` on a cold start), and on the page
`[NotifTap] native tap taken: ...` followed by `[hooks] Processing URL`. The PIN gate locks every cold
start, so a cold link lands only after a human unlock.

## Every row

`a` = runs with the adapter once C1 holds, `b` = needs the observable named, `c` = what the row tests
does not exist on iOS (the row stays on the board, off the iOS ladder). A `b` row whose observables are
done is ported like an `a` row; its class stays `b` until the live confirmations above hold. Each
port is mechanical: `import phone from '../phone-any.mjs'`, `WEBVIEW_MATCH` and `PORTS.I1` instead of
`'tauri.localhost'` and `PORTS.A1`, `syslogSince` for `logcatSince`. SETUP rows use `ios.yml`
`local_url` + `sign-install.mjs` and `pymobiledevice3 apps uninstall`.

| Class | Rows |
| --- | --- |
| `a`, I1 as W1 | MSG-1, MSG-1-cold, MSG-1b, MSG-3, MSG-6, MSG-7, MSG-9 (cuts W2, a browser) |
| `a`, I1 as A1 | MSG-2, MSG-5, MSG-8, MSG-8b |
| `a` | SETUP-1 to 5 and 9, TYPE-1 to 5 (TYPE-3's tab kill is `forceStop()`), READ-1 to 10 (READ-5 stays `SKIPPED`), MUT-1 to 20 (the toolbar is the long-press sheet; MUT-20 stays `SKIPPED`), SEARCH-1 to 6, MENTION-1/4/5/6, FWD-1/2/4/5/5-repeat, GRP-1 to 10, COMM-1 to 25 except COMM-14 and COMM-18 (COMM-17's drag is C1), DEL-1/2/3/5/6/9, TAB-2/3/3b/5 (tab closed = `forceStop()` + `launch()`), MULTI-1/2/5/7 to 10, LIFE-1, CALL-1/2/4/8/14/15/17 to 20, HEAL-A1 and HEAL-NEXT (the rewound client stays W2), HEAL-NEW-3/4/11/13 (I1 is the responder), PIN-1/3/4/5/7/8/9/11 (PIN-9 is an app relaunch), CORRUPT-3 (the vault blob is in the WebView's `localStorage`, `deviceKeyVault.ts`) |
| `b`, O3 | MSG-10, FWD-3, DEL-10, TAB-7, MULTI-6, LIFE-6, CALL-16, NOTIF-10 (also O4), DEL-4 (also O14), HEAL-REVOKE-9 (also O9) |
| `b`, O4 | MENTION-2/3, COMM-14, DEL-7, TAB-1, LIFE-2, LIFE-8 (its death is `kill()`), HEAL-NEW-5/5b, NOTIF-1 to 21 except NOTIF-8, NOTIF-10, NOTIF-16 (NOTIF-11 is a STACK of three under one `threadIdentifier`, NOTIF-15 has no channel clause, NOTIF-17 keeps its third-account block), NOTIF-6 family also O11, NOTIF-18/20 also O5, LIFE-3 also O6, LIFE-5 also O8 (measures the NSE after a reboot) |
| `b`, O5 | SETUP-7/8, DEL-8, MULTI-4, PIN-2/6/10, HEAL-W1 to W4, HEAL-repair (the rewound client is I1), HEAL-REVOKE-1/6, HEAL-REVOKE-2 (also O9), CORRUPT-1/2/4/5/6/8/9/10 |
| `b`, O9 | SETUP-6, MULTI-3, HEAL-REVOKE-3/4/5/7/8, HEAL-NEW-0/1/2/6 to 10/12/14/15 |
| `b`, other | MSG-4 (O14), COMM-18 (O10), TAB-6 (O15), LIFE-7 (O7), NOTIF-16 (O13), CALL-3/5/6/7/9/12/13 (O12), CALL-10 (O12, O4) |
| `c` | MUT-21 (desktop hover bar; the phone's is MUT-18), TAB-4a/4b/4c (one WebView), LIFE-4, NOTIF-8, CALL-11 (Doze is Android's), CORRUPT-7 (the app keeps messages in SQLite, [mobile](frontend/mobile.md#local-message-store)) |

253 rows: 143 `a`, 102 `b`, 8 `c`.

## See also

[cross-client-campaign-1-4-1](cross-client-campaign-1-4-1.md), [cross-client-harness-findings](cross-client-harness-findings.md),
[testing-methodology](testing-methodology.md), [device-traps-ios](device-traps-ios.md).
