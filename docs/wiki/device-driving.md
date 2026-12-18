# Driving the bench phones: install, logs, width, rotation, network

Purpose: the commands that put a bench phone in the state a check needs, and read it back. Traps of each driver are in
[Android](device-traps-android.md) and [iOS](device-traps-ios.md); the rules in [device-bench](device-bench.md).

## Installing a build

- Mi 9T: Play's internal track may hold the build without offering it. Install the release's `app-universal-release.apk` with
  `adb install -r` (data and enrolment kept; same signature), answer the PIN gate with `pin.mjs`, run `a1tester.mjs --tag <tag>`
  (expect ACCEPTED, bundle and versionCode matching), read the versionCode with `dumpsys package` and Settings > A propos. Never
  uninstall (the MLS state is lost and the phone becomes a new device).
- iPhone: TestFlight "Update" (offered about 35 min to 3 h after the upload), then read `CFBundleVersion` with `pymobiledevice3 apps
  query`. To put the iPhone on a PRE-RELEASE: TestFlight > the app > "Builds precedents" > install the wanted alpha (this disables
  auto-update), sign in through "Connexion externe (service-account)" as a bench account, answer the permission prompts and the
  default-browser prompt. Expect Settings > A propos to show `X.Y.Z-alpha.N` and the app on dev; a stable talking to production is the
  failure.

## Reading logs

- Android: logcat for native lines (`adb logcat -s CanariFCM`); the page console over CDP after `adb forward tcp:<p>
  localabstract:webview_devtools_remote_<pid>`; `tools/android/verify-on-device.py` tails logcat with the checks' tags.
- In-app log save: Settings > A propos > "Enregistrer le journal" opens the system picker on Telechargements with
  `canari-log-<version>-<date>-<time>.txt`; "Enregistrer" writes it and the app says "Fichier enregistre.". It is the only log path of a
  non-inspectable store build.
- iPhone store build: `bun tools/ios-device/applog.mjs <out.txt>` after backgrounding the app (`button home`, a few seconds); first run
  prints the db directory to pass as `--db`. Expect tens of thousands of lines and a header `# stored: ok`; `# stored: failed` or a
  short export is a fault (a write cut when leaving to Settings at the largest text size logs `a write was cut short as the app left
  the screen`). Via the Settings export instead: pick "Sur mon iPhone", open in Files, read the `TextView` through WDA (170-260 KB).
- Time a notification tap on the iPhone (F1): sign in with "Rester connecte" ticked, put the app on the feed (not inside the
  conversation), send a DM from a web seat, tap the banner at `195,78` 3.5 s after the send (killed case: `terminate` first, hold then
  tap the Notification Center row), `button home`, then `applog.mjs`; take t0 from the syslog `Received response ...` line and the events
  from the in-app log timestamps (clocks agree to about 0.5 s). Expected lines: `[NotifTap] native tap taken`, `[notifNav] routing to
  /chat`, `[CHAT_VIEW] entry settled`, `[HISTORY] stored page drawn`, `[INIT] MLS ready`.
- Raise the PIN gate on the iPhone: delete the phone's device from the same account's web seat, sign in again with "Rester connecte"
  unticked (the box is on the gate's "Manual entry" view), `terminate`, send a DM from a web seat, tap the banner, type the PIN through
  the keypad, "Unlock". Tick "Stay signed in on this device" again at the gate to restore.

## Putting the phone at a chosen CSS width

Screen is 1080 physical px; CSS width = 172800 / density.

1. `adb shell wm density <n>`.
2. The app restarts: re-read `adb shell pidof fr.emse.canari` and forward the devtools socket again (`localabstract:webview_devtools_remote_<pid>`,
   NOT `chrome_devtools_remote`, which answers nothing and looks like a dead WebView).
3. Read `window.innerWidth` over CDP.
4. Restore the baseline and check with `adb shell wm density` (no argument prints physical and override).

| `wm density` | CSS px | Use |
| --- | --- | --- |
| 396 | 436 | the device baseline (the owner's override; always restore it) |
| 443 | 390 | the sweep width |
| 461 | 375 | truncation budgets reference ([design-reference](frontend/design-reference.md)) |
| 480 | 360 | the narrow end (the page reloads and the PIN re-locks) |

Other layout emulations on the Mi 9T: doubled font `settings put system font_scale 2.0` (root 32 px; restore 0.85); zero bottom inset by a CDP
override of `--safe-area-inset-bottom` to `0px`; three-button navigation `cmd overlay enable com.android.internal.systemui.navbar.threebutton`
then the gestural overlay again (after each switch list the pages over CDP: expect ONE page, attached, same pid, no `FATAL`, no ANR; two
pages or a blank app is a defect). Keep the phone awake with `svc power stayon usb` and set it back after.

## Rotation

- Android: `settings put system accelerometer_rotation 0` and `user_rotation 1` per turn; read `configuration changed in place:
  landscape (activity not recreated)`, `turn N laid out`, `draw released`, 0 `released WITHOUT`, 0 `onCreate`; restore
  `accelerometer_rotation 1`, `user_rotation 0`.
- iPhone rotation lock: open Control Center with a WDA swipe (370,2) to (370,400); tap the rotation-lock tile at (72,328) on the main page
  (if Control Center reopens on the media page, tap the heart icon in the side rail first); the status bar shows the lock. With the lock ON
  the live viewer's "Passer en paysage" turns the window to 844 x 390 with the top bar and reactions whole and the revert button returns
  390 x 844. Lock OFF: WDA orientation LANDSCAPE then PORTRAIT does the same.

## Network and kill

- Offline without a SIM: `svc wifi disable` (Android) and back. Mid-upload cut: Wi-Fi off 12 s about 3 s after "Envoyer" and read the console
  over CDP; expect `[UPLOAD-RESUME] ... resumed: the server holds k/n part(s)` with k > 0 then `completed`, one `sent in` per target.
- Dev drill under a sending phone: stop dev's `chat-delivery-service` (about 40 s) while the phone sends a text every 6 s; expect edge
  502/503 for the phone's own native HTTP requests, the screen reading "En attente du serveur..." and never "Echec" or "Non confirme", and the
  held sends going out once each after the restart. (`serve-dev.yml` is a `workflow_call` library, it cannot be run by `gh workflow run`.)
- Kill for a push test: Android HOME then `am kill` with `pidof` empty; iPhone `ios.mjs terminate` (an OS kill) or a true force-quit.
- Weak network on web: CDP `Fetch` holding requests, or `Network.emulateNetworkConditions`.

## Take a live reading on dev

Mi 9T as broadcaster and a web seat as viewer: feed composer, "Go live", pick an association identity, watch from the web seat; or script it with
`tools/live-bench/bench.js` evaluated in the broadcaster page through `inject.mjs` (its README), after adding `associationId` to the `POST
/api/lives` body (the stock body has none); Chrome must be launched with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` (the
launcher does not set them).

## Build the notification-with-a-face fixture (local estate)

1. `update users set admin = true where id = <peer>` on local Postgres (creating an association needs global admin or BDE MANAGE_ASSO).
2. As that account open `/associations/new` (name and slug only), then `/associations/<slug>/edit`, "Changer le logo", stage `fixtures/msg4-image.png`
   on the cropper's `input[type=file]`, then "Utiliser cette image" (the one step that cannot be an API call: the cropper exports a Blob).
3. Verify: `logoMediaId` is set and `curl -o /dev/null -w '%{http_code} %{content_type}' /api/media/public/<id>` gives `200 image/webp`.
4. Publish as the association: `apiPost(cx, '/api/posts', { associationId, markdown })`; the announce tick is every minute and
   `[ANNOUNCE] post=... kind=association recipients=N` in the social-service log says it went.
   Expected on the phone: `CanariFCM: fetchPublicMediaIcon: cached for <id>`, `decodeSampled: 512x512 -> inSampleSize=2, target=158`,
   `showSimpleNotification: ... largeIcon=true`. A `[NOTIFY] association <id> pushes the actor's face, not its logo` warning means the fixture has no logo.
