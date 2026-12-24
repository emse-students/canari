# Calls: the call in the background (iPhone microphone, Android ongoing-call service)

Part of the [calls module](calls.md). What the app does while the call is on screen is in
[the call screen and sounds](calls-screen-and-sounds.md); the phone-like behaviour (earpiece, proximity, audio focus) is in
[a call behaves like a phone call](calls-phone-like.md).

## WP-C-BG-I - the iPhone's microphone in the background (2026-10-20)

**Measured** (iPhone 12, Mi 9T caller, the Mi 9T's `getStats()` every 5 s, the iPhone's app state through WDA): locked for 3 min
20 s mid-call, **nothing is suspended, CallKit or not; only the capture is muted.** The process kept its pid (app state 3, never 2),
its WebRTC stack stayed alive (RTCP reports kept arriving), the microphone was gone within 3 s, and packets resumed within 10 s of the
unlock. WKWebView mutes a page's microphone when the app is hidden **unless `UIBackgroundModes` contains `audio`** (WebKit bug
226620, Apple forums 689182); WebKit configures the audio session itself while it captures, so no native `AVAudioSession` code is
written.

- **The `audio` mode is in the committed `Info.plist`** (since the flip, 2026-10-22; the pre-release patch in `ios.yml` is deleted). A
  mode declared and unused is what App Review refused once (2.5.4), so `callsCompiled.test.ts` asserts the committed mode follows
  `CALLS_COMPILED` and that no build step writes it.
- **CallKit is NOT the fix for this** (the process was never suspended); reporting every call to CallKit stays with the VoIP ring.
- **The partner is told, whatever the cause** (Siri, another app's call, a build without the mode): `CallService.watchSystemMicrophone`
  listens to the capture track's `mute`/`unmute` and sends `MicSuspended { suspended }` over the relay (only the sender knows;
  silence, a lost path and a quiet room look alike from the other end). The partner's full screen, top bar and live region read "Le
  telephone de X a coupe son micro" while it lasts; the local screen reads "Votre telephone a coupe votre micro" and, because that
  screen was hidden meanwhile, a toast says for how long on the way back (`call_mic_was_suspended`, measured on `performance.now()`).
  **One rule, `callMicNotice`**, read by the full screen, the bar and the live region: the notice shows and is announced only while the
  call is LIVE; when it ends the live region says the other party is heard again ONCE (nothing for this device's own: the toast says
  it) and never falls back to "connected". A `PeerAway` clears the partner's report; each pairing (`PeerReady`) re-announces a
  microphone still held, so a `false` lost with a dropped socket cannot leave the notice stuck. Server half:
  [call-service](../../services/call-service.md#signal-frames).
- **Owed on hardware** ([CALL-L1](../../device-checks-media-calls.md#call-l1-a-11-audio-call-between-the-two-bench-phones) row 12):
  the iOS job's `UIBackgroundModes of the built app:` line lists `audio`; the iPhone locked 60 s and backgrounded 60 s mid-call, the
  Mi 9T's inbound packets keep rising, no `the system took the microphone`. Three more, because the mode is APP-WIDE and the signal is
  new: whether a reel or voice message now keeps playing locked (accept or refuse); an audio route change (AirPods, a wired headset)
  and a short interruption measured for a `mute`/`unmute` FLICKER (each would put a false notice on the partner's screen, and no
  debounce is written before that rate is read); a call accepted from the lock screen (track handed over already muted). If the mode
  does not keep the capture, the next candidate is WebKit's own policy read from the iPhone's syslog, never a native audio session
  written blind.

## WP-C-BG-A - the Android ongoing-call service (2026-10-20)

**Why.** Locked or sent HOME for 40 s, the call socket reset 5 s in and both directions stopped while the page's JavaScript kept
running: the process was cut off from the network and the microphone, as Android does to a process with nothing in the foreground. A
foreground service is the platform's answer.

| Piece | Where | What it does |
|---|---|---|
| The service | `CallForegroundService.kt` | type `microphone`; the ONGOING `CallStyle.forOngoingCall` notification (peer name, a chronometer from `CallService.connectedAt`, the system hang-up button, a tap brings the task forward with a launcher intent, never a deep link); the audio MODE set only when nobody set it before; a PARTIAL wake lock released by every end path, acquired for 4 h and renewed while the call is up; silent channel `canari_call_ongoing`, created on the first call |
| The route | `CallAudio` (same file), `call/OngoingCall.kt` (`pickCallOutput`) | speaker on: the loudspeaker; off: the most personal output present (hearing aid, BLE then SCO headset, wired, USB, earpiece), re-chosen when a device comes or goes, logged only on a change. API 28-30: `isSpeakerphoneOn` only. Replaces the label-matched `setSinkId` on Android |
| The transition table | `call/OngoingCall.kt` (`decide`) | start / update / stop / hang-up against the CALL ID in the foreground; every command logged with its effect. A start of the running call is a refresh; a start of ANOTHER call takes the foreground over and logs an ERROR (the earlier stop was lost); an update or stop of a call that is not the running one is an earlier call's command landing late, EXPECTED, INFO; a stop naming no call stops whatever runs; the notification's hang-up makes the service LEAVE THE FOREGROUND ITSELF and then tell the page |
| The bridge | `CallBridge.kt` (`window.canariCall`: `start(json)`, `update(json)`, `stop(callId, reason)`, `pageLoaded()`), one DOM event up `canari:call-native` (`started`, `failed` with `off-screen` or `refused`, `stopped`, `hangup`, `mute`, `foreground`), each naming its `callId` (the page DROPS another call's event) | registered by `MainActivity` only when the service is in the merged manifest. `start` is refused BEFORE it is attempted when the activity is not RESUMED (`off-screen`) or `RECORD_AUDIO` is not granted (`refused`). A PLAIN `startService` (legal: the app is on screen), the service calls `startForeground` in `onStartCommand`; a `SecurityException` or `ForegroundServiceStartNotAllowedException` met off screen is `off-screen`, not `refused` (`classifyStartRefusal`). Every `stopSelf` names its `startId` |
| The page's side | `lib/mobile/androidCallService.ts`, opened by `CallOverlay` once per call | `ongoingCallSpec` turns the status kind into the description (a Paraglide word, never the running timer); `start` once the call HOLDS the microphone and is the caller's `ringing` or the callee's `connecting`; `update` only on a change; `stop` at `ended`. An `off-screen` refusal is a WARN and is asked ONCE more when native sends `foreground` (an EVENT, never a clock); a second refusal, or any `refused`, is an ERROR and final. A build without the bridge logs `ERROR this Android build has no ongoing-call service` once per call; the speaker toggle shows on Android only when the bridge exists and is DISABLED while a start waits |
| Teardown | `MainActivity.onDestroy`, `onTaskRemoved`, `onBackPressed`, `+layout.svelte` | a destroyed activity or a swipe from Recents stops the service; a page that LOADS calls `pageLoaded()` once; Back at the root moves the task to the background on every API level ([mobile](../mobile.md#back-at-a-root-tab-goes-to-the-background-owner-2026-11-14)) |

- **The audio mode has another owner.** Chromium's `AudioManagerAndroid` may set `MODE_IN_COMMUNICATION` itself for a capture, so
  `CallAudio` never saves and restores: if the mode already reads `MODE_IN_COMMUNICATION` it is left to its owner (`left to its
  owner`); only otherwise does the service set it, and only then reset it at the end, to `MODE_NORMAL` and only if it still reads
  `MODE_IN_COMMUNICATION`. The OUTPUT (`setCommunicationDevice`, cleared at the end) is the service's alone. A voice note recorded
  during a call asks the call's own constraints for that reason ([sounds](../sounds.md#a-voice-note-is-a-recording-not-a-call-owner-2026-11-20)).
- **Every end path, and none waits on the page.** The notification's hang-up leaves the foreground in the SERVICE, then tells the page
  (no page attached: a WARN, the leaving is the whole answer); the root layout calls `releaseCallServiceOfPreviousPage` once per page
  load on Android, so a reload mid-call stops an orphan service (silent when none runs). A stop the page asked for or caused sends no
  `stopped` back; `stopped` is reserved for an exit the page did not cause. The wake lock is released by `leave()` on every path. No
  clock ends a call: 4 h is only the EXPECTED horizon (the server's 4 h is a Redis room-binding TTL and a counting cap,
  `MAX_COUNTED_CALL_SEC`), the lock is renewed, logged at INFO.
- **An off-screen refusal is answered by the next resume, whatever thread met it.** `OffScreenGate` (`call/OngoingCall.kt`) holds the
  pending call id under one lock with `isInForeground` written before the gate is asked: every interleaving ends in exactly one of "the
  start goes ahead" or "`failed` then `foreground`" (`OngoingCallTest.kt`, a 20 000-iteration two-thread test).
- **Started at `ringing`, not at `incall`**: Android grants a microphone service only to an app on screen (`startForeground` with a
  while-in-use type throws from the background on API 34+), and a caller who dials then pockets the phone would be refused at `incall`.
- **`microphone`, not `phoneCall`**: `phoneCall` needs the default dialer or `MANAGE_OWN_CALLS` (a self-managed `ConnectionService`);
  moving to it is a larger piece of work with its own Play declaration.
- **The declaration is in the main manifest** since the flip (2026-10-22): `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE` and the
  service; `androidCallServiceManifest.test.ts` asserts it exactly when `CALLS_COMPILED` is true (not the native ring's constant: an
  in-app call needs it). **What was BUILT is checked too**: `android.yml` reads the merged manifest of BOTH artifacts (the AAB's
  protobuf manifest through `unzip | grep -a`, the APK's through `aapt2 dump xmltree`) and FAILS on the permission or service present
  while `CALLS_COMPILED` is false, or absent while it is true; `RECORD_AUDIO` is the anchor (a dump that lost it is reported unread,
  never a pass).
- **Google Play**: since API 34 every foreground service declares a type and Play asks for a per-permission declaration with a video;
  **the owner filled it on 2026-10-21** for `FOREGROUND_SERVICE_MICROPHONE`; what the review answers is not known yet. If the Play step of
  `android.yml` is refused, the GitHub release APK is still built.
- **Pinned by** `androidCallService.test.ts`, `androidCallServiceManifest.test.ts` and `OngoingCallTest.kt`. **None of them proves**
  that Android keeps the network and microphone with the service up, that the WebView is not frozen, that Chromium does not override the
  mode or the output.
- **Owed on the Mi 9T** (in a call with the iPhone or a desktop peer): lock 40 s and HOME 40 s (both ways keep audio, no `closed
  code=1006`, no server `held dead`); the notification shows the name and a timer and its hang-up ends both ends; Back at the root keeps
  the call; speaker/earpiece read with `adb shell dumpsys audio` (mode, communication device, WHO set the mode); `dumpsys activity
  services` shows `isForeground=true` `foregroundServiceType=0x80` during the call and gone after; `dumpsys audio` AFTER the hang-up
  shows `MODE_NORMAL` and no communication device (settles the mode's owner); a reload mid-call then the notification hang-up; the
  first-ever call through the microphone prompt (the service starts after the grant or on `foreground`, never neither); a swipe from
  Recents; a Bluetooth and a wired headset connected mid-call; notifications denied (the service still holds the call). **The API 28-30
  paths have no bench device** (the Mi 9T is API 36). Logs: `CallFgService`, `CallAudio`, `CallBridge` in `logcat`; `[Call]
  ongoing-call service ...` in the app log.
