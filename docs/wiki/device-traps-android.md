# Android devices: what the bench phone and the tools really do

Purpose: the traps of the Android bench phone (the Mi 9T, LineageOS) and of the tools that drive it, so a
reading is not voided by the rig. Not here: the checks themselves ([index](device-verification.md)).

## Install, build identity, signing

- A debug build is about 10x slower than release on the same fixture, so every timing verdict on it is
  void (behaviour checks still hold). Read `adb shell dumpsys package fr.emse.canari | grep -E
  "pkgFlags|signatures|lastUpdateTime"` before any reading: `pkgFlags=[ DEBUGGABLE ]` is a debug APK, and
  `versionName` is a constant edited at release time, never proof of the build.
- A debug-keystore install cannot be replaced by a release-signed APK (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`,
  symmetric, names neither side). Crossing needs an uninstall, which wipes `mls.bin` and re-enrols the
  device. Nothing says it happened: `firstInstallTime == lastUpdateTime` means a NEW device (no enrolment,
  no MLS store, `POST_NOTIFICATIONS` back to denied). Decide before the setup, never at the install step.
- `adb install -r` keeps data only with the same signing certificate. `INSTALL_FAILED_VERSION_DOWNGRADE`
  blocks an older build (an uninstall would destroy the MLS state), so "upgrade from an old build" rows
  need a device that is already on an old build.
- A STABLE APK is a production build (no `VITE_DEPLOY_ENVIRONMENT`) and would sign the bench account into
  production. To read a store upgrade on dev, install an older ALPHA with the same certificate
  (`apksigner` digests equal) and `install -r` over it.
- A sideloaded bench APK is signed by the upload key: dev refuses its restore key, and every boot logs
  `[RESTORE] register skipped: this estate refused this build` (expected, see
  [account-restore](account-restore.md)). Its `installerPackageName` is null, so Play never offers it an
  update: it reads the same binary, not the Play delivery.
- Play's internal track often does not deliver an alpha in time and Play Protect shows an upload prompt on
  sideload: install the run's `app-universal-release.apk` with `adb install -r` and decline the prompt
  ("Ne pas envoyer", by selector click, never a coordinate tap).
- A store serves the HIGHEST build number: stable `1.3.0` (`100300099`) outranks `1.3.0-alpha.4`
  (`100300004`), so Play can update the phone to a build that cannot do what the alpha does. Build code:
  X.Y.Z becomes `1XXYYZZ`, `99` for a stable, `01...` for alphas.
- `gh release download` and `gh release view --json assets` can report zero assets for minutes after a
  release is cut: download BY ASSET ID from `gh api repos/{owner}/{repo}/releases/{id}/assets`.
- A release APK is not debuggable: `run-as` is refused, so app-private files (`cache/share_out`, SharedPreferences,
  the Keystore alias, `CNSEAL1` headers, the seed mirror) cannot be listed or removed from adb. A reading
  that needs it needs a debuggable build.
- The bench Mi 9T reports `ro.build.type=userdebug`, a ROM that enables WebView debugging for every app, so
  `@webview_devtools_remote_<pid>` in `/proc/net/unix` proves nothing about the app's own setting. The
  binary is the proof: `strings lib/arm64-v8a/libmines_app_lib.so | grep -c setWebContentsDebuggingEnabled`
  must be 0 (and 0 in `classes.dex`). The `devtools` Cargo feature in `[dependencies]` re-enables the call
  even in release; auditing `open_devtools()` does not clear that.
- A debug-APK pass covers nothing of the shrinker check: `isMinifyEnabled` is false in debug, so R8 never ran.
  An inventory of the app's native UI comes from the LAYOUTS its dependencies ship, never from this repo's
  Kotlin (biometric's `auth_activity.xml` needed a coordinator layout only material carried).

## Killing the app, logs, network

- Never `am force-stop` for a killed-app push test: it puts the package in the STOPPED state and cancels
  every FCM broadcast, so a "no push" result is void. Press HOME, then `am kill fr.emse.canari`, and assert
  `pidof fr.emse.canari` is empty. `am crash` leaves the process a few seconds, then the OS restarts the
  push service in a fresh pid without a page: "killed" means no page and no socket, the state a ring finds.
- While the mail watch's foreground service runs, `am kill` does not end the process and a live socket makes
  the server send no push: switch the mail watch off first (or use `am crash`).
- On the Mi 9T both `am force-stop` and `am kill` log `[PROCESS_EXIT] reason=user-requested` (never
  `user-stopped`, which is `am stop-user`).
- A release build prints NO page console to logcat. Read it over CDP (`Runtime.consoleAPICalled`; `Runtime.enable`
  replays the buffer, so start the capture before the page for a "no warning" reading) or from the in-app
  log ring (`CanariDBLog`, flushed when the app leaves the screen: press Home first). Rust lines do reach
  logcat, so read native paths from logcat and JS from CDP. "No line in logcat" proves nothing.
- Filter logcat by the app pid or uid: `FATAL EXCEPTION` with uid 2000 and `UiAutomationService already
  registered` are `uiautomator`, not the app. SELinux `avc: denied ... cgroup`, `AppOps attributionTag`,
  TURN `CreatePermission 600/403`, `BLUETOOTH_CONNECT permission is missing`, `CameraManagerGlobal Ignoring
  status update`, WebView `Fenced frames/Topics/SharedStorage cannot be enabled` and pdf.js `Cannot load
  system font: Helvetica` are platform noise on every cold start or call.
- The adb daemon can die mid-session and the preflight then reports the PHONE unreachable: `adb kill-server
  && adb start-server` (it also kills any background logcat capture). Stop only processes this sitting
  started, by pid.
- Under Battery Saver a background app gets NO network (`dumpsys netpolicy`: `BATTERY_SAVER|APP_BACKGROUND`),
  so a held wake waits for the next push or the app opening; Data Saver likewise. Battery saver needs
  `dumpsys battery unplug` (it does not engage on USB power); mark the Wi-Fi metered (`cmd netpolicy set
  metered-network`) to give Data Saver something to withhold.
- Cutting the radio from the workstation around a send never fails a wake fetch (FCM delivers when the radio
  returns). The trigger must run ON the phone: `logcat -T 1 -e "<line>" -m 1` then `cmd connectivity
  airplane-mode enable`, keyed on `onMessageReceived: type=wake`. Denying only the app's network cannot make
  the outbox drain run and fail (`OutboxRetryWorker` is gated on a connectivity constraint).
- Airplane mode fails a request in about 110 ms, so it never exercises the stalled-link `REFRESH_DEADLINE_MS`
  path. A slow link without root: `settings put global ingress_rate_limit_bytes_per_second 18000` then cycle
  Wi-Fi (at 8-14 KB/s two 20 s stalls turn the corner badge into "Hors connexion"). The WebView ignores a
  system HTTP proxy; stalling needs CDP `Fetch` holding requests (web seat) or dropped packets.
- The bench Mi 9T has no SIM: no cellular call, no `CallFocusHold` reading. An empty battery shows as "Arret
  en cours..." and the phone leaving adb (boot reason `shutdown,battery`), not an app fault.

## Driving the screen

- A system gesture zone belongs to the OS: a stroke starting at x < about 80 px or > about 1006 px (of 1080)
  is a system Back, not a touch (a reply swipe from x=985 arms, from x=1040 the conversation closes); test
  edge gestures from x >= 80. Back (`KEYCODE_BACK`) is the same Back as the gesture's.
- The accessibility tree does not reflect an inner scroll container's offset in this WebView; witness a scroll
  by CDP `scrollTop` across a real swipe. `uiautomator dump` can return the photo picker's stale window.
- **`uiautomator dump` can write NOTHING and still exit 0** while an android-mcp server holds the
  accessibility service (2026-12-20, the Mi 9T). A `cat /sdcard/u.xml` then reads an OLD capture,
  and two sessions each took the other for a script driving the phone. Run `rm` on the file before every dump,
  and treat a missing file as "no reading". Judge the screen on `adb exec-out screencap`.
- A DevTools `Emulation` override lives only as long as the connection that set it: a phone-width flow is ONE
  script. `Page.captureScreenshot` can clip what `adb screencap` shows whole: judge a layout on `adb screencap`.
- `cdp.mjs click` mis-hits while the keyboard pans, and scrolls its target into view first (it moved a reel
  viewer's `scrollTop`): use a coordinate tap or a page-side `.click()` by `aria-label`. With the AdbKeyboard
  bar up a tap on the comment send arrow lands on "Switch IME": click it by selector. A button low in a page
  needs `scrollIntoView` before its rectangle is read. The ADB keyboard is the phone's default input method;
  GIF tests use Gboard and the keyboard is put back afterwards.
- `holdAndSlide` in `tools/cross-client-harness/cdp.mjs` presses a touch through the WebView (a 3.5 s hold is
  a 3 s video) and is the way to hold a shutter; a bare `adb input swipe` is refused or becomes a system gesture.
- A tap on the profile settings icon during the page transition hits the camera badge and opens the photo
  picker: tap again once drawn. The notification-permission prompt covers the community bar until "Plus tard".
  `CAMERA` and `POST_NOTIFICATIONS` may be found not granted: `pm grant fr.emse.canari <perm>` then restart.
- A ring on an UNLOCKED awake phone is a heads-up banner, never `IncomingCallActivity` (it shows only with the
  screen off over the keyguard): take native answers with the screen off. A tap on the GROUPED Canari shade row
  (three collapsed) opens the feed, not the first row's target (shade behaviour, not a push defect).
- The rig's `unlock.mjs` navigates to `/chat` before the PIN: use `pin.mjs --device A1` to type the PIN and leave
  the route. A full navigation re-arms the PIN gate; measure routes through in-app links. `pin.mjs` can exit 1
  on the first preflight after a reload or density change. After HOME, `am start` brings the app forward, a
  monkey launch does not. `recv.mjs --android` / `send.mjs --android` expect the dev origin: read the phone
  through `client(9333, 'tauri.localhost')` after `adb forward` to `webview_devtools_remote_<pid>` (the socket,
  not `chrome_devtools_remote`), re-run after every new process.
- Pointing the WebView over CDP at `https://dev...` instead of its bundled origin (`http://tauri.localhost`)
  makes native plugins refuse (`Command plugin:http|fetch not allowed by ACL`): drive the app only from its
  bundled origin. `am start -a VIEW` of a dev link does not open the app: dev is no app link, so deep-link
  joins are tested only on a stable on the real host.
- The Chrome Custom Tab keeps the previous account's identity-provider cookies: `am force-stop com.android.chrome`
  between accounts (`login.mjs`/`pin.mjs` take the account from the device's owner unless `--account peer`).
  During a MiConnect sign-in the redirect stalls while the phone browser is not in front: bring it forward
  after the password submit. The phone sign-out is a header button hidden on mobile: click it by `aria-label`.
- An overlay or configuration change (navigation mode, WebView update) relaunches the activity in the same
  process and leaves the OLD WebView alive: CDP lists two pages, the old one still holding its Web Locks, so
  sibling-tab logic says "a live sibling tab owns them". Kill the app before reading after such a change.
- The system permission prompt hides the page first on this WebView: a voice-note press answered through it
  logs `the press was interrupted while arming (page hidden)` and records nothing; a second press records.
- A microphone or camera permission granted "only this time" is revoked when the app leaves the foreground and
  Android kills the process, so any trip to a system dialog kills the app.
- `dumpsys audio` reads `MODE_NORMAL` about 10 s after a plain call start too (the OS drops an unused
  communication mode): read it within about 1 s of the handover.
- With cloud-synced galleries the photo picker is a trip out of the app: push the fixture to the gallery and
  send BEFORE granting a one-time permission.

## App behaviour worth knowing while reading

- The orientation lock is Kotlin, not the manifest: `MainActivity.kt` sets `SCREEN_ORIENTATION_PORTRAIT` when
  the resource boolean `R.bool.canari_lock_portrait` is true (phones, under 600 dp) and leaves it unspecified
  on a tablet. A manifest grep answers with silence. The bench cannot tilt a phone: emulate with
  `settings put system accelerometer_rotation 0` and `user_rotation 1` (a screen asking `auto` turns, one
  asking `portrait` does not; put `user_rotation` back to 1 before each turn). It is not a sensor turn.
- Chromium declines to step back from a history entry pushed from a Back handler until the page sees user
  activation, so Wry's `canGoBack()` answers false and `MainActivity.onBackPressed` would finish the app: the
  page publishes `window.canariBack.setOverlayDepth` and the Kotlin reads it synchronously.
- Custom Tabs: a provider is picked only if it lists a `CustomTabsConnectionService` and resolves an https
  BROWSABLE VIEW; with a non-Chrome default browser the plugin falls back to the external browser.
- The Mi 9T reports 436 CSS px (density 396), not 390; every phone breakpoint is written for 390, 375 or 360,
  so a layout claim is made at the width it is about ([driving](device-driving.md#putting-the-phone-at-a-chosen-css-width)).
  It has no display cutout, so a notch's clearance cannot be exercised on it.
- A PDF preview is an `<img>` (blob:), not a canvas: assert `naturalWidth > 0`.
- A declined pull-to-refresh is correct while the socket is up and a defect offline: read the socket state first.
- "Rester connecte" cannot be unticked without a sign-out; a phone on the vault path shows no PIN gate on cold
  open, so a PIN-path reading signs out and in again with the box unticked. On the vault path an offline cold
  start shows an EMPTY community rail; a PIN-only start cannot unlock offline at all, by design.
- A keyboard shorter than `keyboardOpenThresholdPx` (160 px; the ADB keyboard is 90 px) escapes the double-report
  guard and the composer spends one frame at a wrong position: use LatinIME, not the ADB keyboard, for the
  keyboard check.
- Text-size readings: `settings put system font_scale 2.0` (default on the bench is `0.85`; restore it). The
  change reloads the WebView, scales fonts not lengths (icons stay), and fixed boxes with text are the defect
  class (`.text-zoom-exempt` exempts). `window.innerWidth` jumps with `wm density`, see the density table.
- `[TAURI] Couldn't find callback id N` repeating (same id, about 15 s) after a WebView reload means Rust still
  answers a callback registered by the previous page; the cause is not proven (candidate: the `plugin-websocket`
  listener in `TauriMlsService.connect()` is released on backgrounding, not on reload). Do not mute the line or
  add a `pagehide` disconnect without proving it.
- Keystore: adding `.setKeySize(256)` to `generateBiometricProtectedKeyForAlias` only affects NEW aliases and
  would split behaviour between fresh and upgraded installs. `MlsDeviceKeyStore` uses two Base64 flavours on
  purpose (`DEFAULT` for IV/CT, `NO_WRAP` for the returned key, because the Rust `decode_base64_to_32_bytes`
  does not trim a newline): do not unify them. The device key is RAW 32 bytes in the keystore and base64 across
  the FFI; an empty `deviceKeyB64` is not "no context".
- The Tauri Android app embeds the frontend: a fix to revocation or wipe is exercised only on a NEW APK; a CD
  deploy never reaches it.
- A killed app that must be read after a wipe is read on disk, not by `[RESET] done` (see the revocation check).
  Residue seen in the past: `mls.bin`, `canari_<userId>.db` and WAL, `graine_seeds.json`, `channel_keys.json`,
  `push_context.json`, `pending_push_secret.txt`, `fcm_token.txt`, `session-meta.json`, `keystore_aliases`,
  `canari_*.xml` prefs, cached avatars.
- Play may cluster the deliberate dead-wake-pipe abort with the wry main-pipe crash (both SIGABRT from the
  looper callback): read the frames below `cb_handler`; an `onFirstActivityCreateWry` closure is the owner-decided
  abort, `get_webview` or `handle_message` is a real regression.
- With `always_finish_activities 1` this MIUI-derived build keeps the activity alive, so the "no WebView for
  activity" path may not be reached; reset the setting to 0 afterwards.
- A stuck `/camera` defect, if it returns, reads: `location.pathname` still `/camera` with
  `<html class="fullscreen-place-open">` and `[reel-capture] leaving (navigation) ... the camera stays closed`
  with no `a navigation ended on this screen` line after.
- Three-button navigation: `cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.threebutton`
  (bottom inset 49 px), restore the gestural overlay afterwards; the activity restarts on the PIN gate.
