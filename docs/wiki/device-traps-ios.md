# iOS devices: what the bench iPhone and its driver really do

Purpose: the traps of the bench iPhone 12 (iOS 27) and of its tools (WebDriverAgent through `tools/ios-device`,
`pymobiledevice3`), so a reading is not voided by the rig. Usage of the driver is in the header of
`tools/ios-device/ios.mjs` and `tools/ios-device/README.md`. The iOS half ships on compilation alone: every
iOS-specific claim in the wiki is a claim about source until it is run on hardware.

## The device itself

- **The bench iPhone HAS a passcode since 2026-12-19** (it had none before), set for the VSS referent
  key reading; it is held outside the repository, with the bench's other device codes. Turning it off
  needs the owner's Apple Account password, so it stays. It also makes "before first unlock" states
  readable on this phone.

## Builds and installs

- The `ios-release` workflow artifact CANNOT be installed on a device (export `app-store-connect`, no device
  UDID, no `get-task-allow`) and a `workflow_dispatch` uploads nothing to TestFlight: an iPhone pass costs a
  PRE-RELEASE, whose TestFlight upload is the only thing reaching the phone. A build can appear 45 min to 3 h
  after the tag; the list may offer the previous build first; the Update button needs a tap by label. Read the
  installed build back with `pymobiledevice3 apps list` / `apps query` (`CFBundleVersion`) and Settings > A propos.
- A dev-signed `ios.yml` build (`local_url`) points at the local stack and gets a sandbox APNs token that is
  refused: push readings use TestFlight builds. Installing a dev-signed bench IPA over TestFlight works
  (`sign-install.mjs`); to restore, TestFlight offers "Install" (not "Update") with a replace prompt, and the
  device key survives both replaces.
- TestFlight "Mises a jour automatiques" silently replaces a bench pre-release with the STABLE (which talks to
  PRODUCTION), and the first launch after an update can sign the account out and re-ask camera and microphone.
  Installing from "Builds precedents" turns auto-update off for that app. When a background update installs while
  WDA holds a session, the RUNNING process stays on the old build until the next cold start (Settings > A propos
  shows the old version plus "Une version plus recente"): `terminate`, relaunch, read the version before any row.
- The iOS `pbxproj` is hand-maintained, so a green CI does not prove a Swift file compiled: grep the build log
  for `SwiftCompile ...<file>.swift` / `CompileC ...<file>.o`.
- A store build is not inspectable (aps `production`, no `get-task-allow`; `pymobiledevice3 webinspector cdp`
  lists `[]`), so every iPhone reading is a WDA screenshot or touch plus the syslog, never a console line.
  There is no page storage to read either (a `localStorage` key cannot be read), and no geometry can be measured.
  `console.info` does not reach the syslog; Swift `NSLog` is `<private>` there (the shell logs in clear through
  os_log subsystem `fr.emse.canari`).
- A fresh iOS install asks for notifications, microphone, camera and, at the first URL opened, iOS 27's default
  browser: answer it (Safari) before `ios.mjs url` works. A store build offers no reachable sign-out, so a fresh
  sign-in means uninstall and reinstall from TestFlight, which makes the phone a NEW device of the account.
  After an update the PIN is asked again.

## Logs

- `syslog live` (`python -m pymobiledevice3 syslog live`) carries native lines only; the page log comes from the
  in-app ring: `bun tools/ios-device/applog.mjs <out.txt>` pulls the sqlite and WAL over `house_arrest`. The ring is
  written in batches (200 lines, an ERROR, a milestone, or leaving the screen): press Home, wait a few seconds,
  then pull; the newest minutes and lines before a force-kill are missing, and a store build keeps `[API]` lines and
  warnings only. The Settings > A propos "Enregistrer le journal" export read in Files Quick Look hangs on a
  2 MB+ file and cannot be closed over WDA (terminate Files); use `applog.mjs`. A `syslog live` under `timeout` can
  end mid-sitting: a count of 0 may be the stream.
- The syslog redacts notification sound file names (only `hasSound: 1` / `shouldPlaySound: 1`) and nothing here can
  hear the loudspeaker; mono microphone is read from `audiomxd` "Got input layout ... numberDescs=1, descs=[Mono]".
  A viewer-side sound or picture "PASS" is by element state, timestamps or request log, never by ear, and the report
  says no person heard or watched.
- The Rust log plugin rotates the launch line away within seconds and `apps pull` takes about 4 s: poll the log over
  `house_arrest` at about 50 ms through a launch (under Git Bash set `MSYS_NO_PATHCONV=1`). `house_arrest` does not
  serve the App Group; a store build has no `bench_native_store`, only a bench build reads the group.
- A backup (`pymobiledevice3 backup2 backup --full`, unencrypted, about 30 s, 300-330 MB) shows `mls.bin` and
  `push_context.json` kept and `graine_seeds.json` and `fcm_message_cache.ndjson` excluded; a file absent from a
  manifest proves nothing unless known to exist. Delete the backup afterwards.
- Expected, once per session at info: `[LOUDNESS] a WebKit stream is not routed through Web Audio`.

## WebDriverAgent

- WDA cannot rotate the iPhone (`Unable To Rotate Device`, even while the app rotates), cannot reach Control Center
  reliably, cannot do a VoiceOver three-finger swipe, open the app switcher, Face ID, a hold-and-release that sends a
  voice note (`pointer capture lost: discarded`), nor hold the shutter as a video take (a 3.5 s press yields a PHOTO).
  A synthetic tap never raises the keyboard. Rotation with the keyboard up, fast focus-then-blur and a physical
  broadcaster turn therefore need a real finger; close such rows on the unit test that covers them, with the test named.
- A banner on the passcode-locked screen cannot be tapped through WDA and a Notification Center banner tap does not
  open the app: a BANNER opens the app with a coordinate tap (`tap 195,78`) within about 4 s; a ROW in Notification
  Center or on the lock screen needs `ios.mjs hold <label>` (1 s) to expand, then a tap; `ios.mjs nc` pulls
  Notification Center (a W3C pull from y=1). A coordinate `long` press on a banner starts icon jiggle mode (`button
  home` ends it). The display sleeps 8-10 s after a push; a Springboard `tree` costs 15-19 s, so wake, hold and tap in
  ONE process a couple of seconds after the send (the harness send itself takes 5 s: send first). A notification
  cold start needs the unlocked phone. Reading Notification Center is impossible while Control Center is down, and
  returning to the foreground clears the delivered notifications: read after unlock on the home screen.
- `ios.mjs terminate` is an OS kill, after which iOS re-wakes the app for silent pushes that persist new epochs;
  there is no scriptable swipe in the app switcher, so for "app really dead" use a W3C swipe on the card there
  (state: not running). Turn Background App Refresh off for Canari for "not running" rows (a content-available push
  otherwise launches it) and back on at the end.
- `ios.mjs swipe` takes four numbers (`x1 y1 x2 y2`) and is an XCUI press-and-drag that draws no paint stroke: a W3C
  `gesture` (ONE sequence object, not the `{ "actions": [...] }` wrapper) does both; edge-swipe checks use it. `long`
  fails on this runner (`WDA 500 -[NSNull floatValue]`): use `hold <label> <seconds>`. Tap by label, not by bare `x y`
  (an `x,y` pair works). `type` into a Safari field can report a mismatch: `tap --over-keyboard` first. The keyboard
  guard refuses taps on Quick Look's toolbar: pass `--no-guard=<reason>`. A WDA gesture that fails is not proof of a
  product defect (a backward drag on the replay bar was ignored while forward worked). `tapText` logs typed keypad
  digits to stderr: any PIN script redirects stderr. Never open the identity-provider credentials file to sign a
  phone in.
- The WDA daemon can stop answering after a TestFlight update, an unplug, or an app restart (port 8100 held by a dead
  forwarder, `/status` empty): kill it by PID and restart `tools/ios-device/wda-daemon.py` (tunnel up in about 3 s, no
  re-pair). Changing the phone language restarts SpringBoard and kills the runner. While WDA is stuck, queued taps
  and a queued home press replay later; a session left on another app answers "not running" until deleted. Never
  touch a daemon another session started.
- A plain WDA tap on the composer microphone starts a voice recording a synthetic tap cannot stop (it never lifts):
  leave by the back arrow; a long press can come out as a photo. Rig artefacts, not product defects.
- WDA's MJPEG runs about 9.5 fps (a frame every ~105 ms; about 22 fps on another path): too coarse for animation or
  keyboard timing, durations under about 2 frames cannot be measured. A frame taken at night proves the pipeline,
  not the picture: picture readings need a lit scene.
- An edge swipe started beyond the screen height leaves for the previous app; the identity provider's form in the auth
  sheet reaches the accessibility tree only once drawn (an "empty tree" right after opening is not a hang).
- Dynamic Type through `pymobiledevice3 developer accessibility settings set` reverts when that process ends: keep it
  running. "Police plus grande" has NO effect on the app (the WebView ignores it): iOS text-size readings cannot be
  taken that way, and whether to honour it is a decision, not a reading. Emoji `naturalWidth` needs the DOM: judge
  flags, ZWJ families and skin tones by eye in the composer.
- A file reaches the iPhone "On My iPhone" picker only via Safari (serve with `python -m http.server`, `ios.mjs url
  http://<host>:8123/file`, Download); `pymobiledevice3 afc push` into `/Downloads` is not surfaced by Files.
- Control Center takes over 3 s through WDA and its airplane toggle takes 60-90 s to settle, so a cut inside a short
  window (a 15 s upload, a cold-start refresh) cannot be landed; a cut over about 1 min ends a live. Xcode's network
  conditioner (`developer dvt condition set SlowNetwork100PctLoss`) does not cut the app's own upload. Control Center
  answers "Oui"/"Non" in French iOS 27 (`phone-ios.mjs` handles both).
- The PIN gate needs the server (Wi-Fi off gives "Impossible de contacter le serveur"): a relaunch cannot be read
  offline, and after Wi-Fi returns the web view keeps its offline verdict until a second terminate and relaunch.
  On a slow bench link the first live preview can fail with "Pas de connexion" while the app shows "Connexion
  lente"; the retry works.
- "Rester connecte sur cet appareil" ticked outlives sign-out, sign-in and reinstall, so the PIN gate never rises. To
  raise it, delete the phone's device from the account's web seat (Parametres > Securite & appareils > Gerer >
  Supprimer l'appareil), sign in again ("Connexion externe", system alert Continue, "Connexion par mot de passe") and
  leave the box UNTICKED; record the box's final state at the end of the sitting.
- Banner tap timing: take t0 from the syslog `SpringBoard{UserNotificationsServer} [fr.emse.canari] Received response
  ... UNNotificationDefaultActionIdentifier` (WDA `tapAt` returns about 2.4 s after the touch). The phone sign-out is
  tab 4 (Tableau de bord) > "Se deconnecter", and the end-session prompt must be accepted with "Continuer".
- A waiting-share-while-locked reading needs a temporary device passcode, which the agent cannot remove (the owner
  does). Do not leave a passcode on the bench phone.

## App behaviour worth knowing while reading

- iOS declares wake version 2 since WP-W5 (`PUSH_WAKE_DECLARED.ios = 2` in `frontend/src/lib/features.ts`): under
  `push_mode = wake` the iPhone is woken and the extension fetches the content ([as built](protocols/content-free-push-wp-w5.md)); under `full` it keeps the full push.
- Firebase's App Delegate Proxy samples `sharedApplication.delegate` once at `[FIRApp configure]` (from `main()`,
  before the app exists); wry installs its delegate inside `ffi::start_app()`, so the proxy finds nil and never
  retries: `FIRMessaging.APNSToken` needs an explicit hook ([mobile](frontend/mobile.md)).
- An app extension has its OWN data container: `app_data_dir` in the NSE is not the app's, the App Group is the only
  shared storage, and the NSE runs on a locked device (write with `...UntilFirstUserAuthentication` or not at all).
  An NSE run lasts about 250 ms (peak about 3 MB), so a power-off cannot be landed in it. The extension's memory
  budget is about 50 MB.
- Background decrypt is read-only and applies no commits: a message in a newer epoch than the persisted state falls
  back to the generic text (`decryptProtoWithCommits: success after catch-up` is the in-memory catch-up). iPhone
  notifications carry one attachment (the sender avatar), so "Piece jointe" is not a reel thumbnail. The first
  message of a group created seconds earlier, arriving while the app is away, logs `outcome=fallback
  cause=group-absent;direct=mls-refused` until the device is welcomed (expected).
- A killed-in-foreground process never resigns, so the App Group state copy follows every write (if a generic line
  appears for a very new DM after a kill, suspect this first).
- `WKHTTPCookieStore` has no flush API: `flush_webview_cookies` is a no-op on iOS, and a suspended app swiped from the
  switcher is terminated without `applicationWillTerminate`.
- The iPhone WebView answers `document.hasFocus()` false until the first touch: anything gated on it (read receipts of a
  conversation opened by a banner tap) does not run before a touch. "Conversation opened without a touch" is a
  standing check.
- A native XCUITest double tap never likes on the iPhone while a real W3C two-tap pointer sequence does. There is
  no swipe-back in the app (the arrow is Back; an edge drag opens the CanaReels camera); an https dev-host link opened
  cold opens Safari, never the app.
- Opening the native "+" menu (UIKit context-menu presentation) always drops the keyboard (8 of 8): the WebView input
  session ends before any app hold runs. Accepted platform behaviour ([mobile](frontend/mobile.md)); do not file it
  again. The edge swipe over a side panel (Conversation info, not a `Modal`) does not close it.
- `window.open(..., '_blank')` does nothing in the iOS app. WKWebView ignores the system text size for ordinary CSS.
  iPad: switching into Canari from another app does not rotate the window (needs an iPad; none on the bench).
- Account switch: `auth_local_state_unopenable` on the right PIN (a second sign-in on one install) is cleared by
  uninstall, reinstall and sign in; never use "PIN oublie ?" for it, because that resets the ACCOUNT's PIN.
- The in-app log's leave-screen write needs an iOS background task to commit before suspension.

## Read on the bench iPhone, 2027-01-02

- **Named-group header picture:** the glass pill of a named group shows its picture beside the name, and so does the list row (drawn by about 3 s of a cold start, blank at about 1 s). Dark mode was not switched (the fix is the image's CORS mode, not a colour rule).
- **Share sheet after sign-out:** signed in it offered a person, groups and salons; signed out, at 43 s and at 5 min 16 s, no people row at all (only AirDrop, Messages, Mail, Notes, Journal). The old account tile of 2026-11 is gone. The sign-out goes through the MiConnect end-session sheet.
- **Notification before the first unlock:** rebooted and unlocked by hand; the app log's next line after the reboot has `protectedData=true`, the refresh carries the stored credential and succeeds, no sign-in screen, no `session dead`, no `logout`. The pre-unlock LAUNCH half (a call while locked) needs a human to type the code before the first unlock, and is considered passed (owner's-hand rule of 2026-12-07).
- **Never reboot the bench iPhone for a reading without the owner present:** before the first unlock iOS hides the phone from USB, and WebDriverAgent cannot type the code.
