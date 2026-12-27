# Calls: the call screen, the bar, the rings and the app's sounds

Part of the [calls module](calls.md). The native rings' mechanics are in [the native ring](calls-native-ring.md); the
phone-call behaviour in the background is in [the call in the background](calls-background.md).

## Two shapes, one flag (`stores/callView.svelte.ts`, `minimised`)

The rule (owner, 2026-10-19: "either the whole interface or a banner at the top, not a modal that is over or under the rest
of the interface"; a call card under the native glass tab bar once left the hang-up untappable on the iPhone):

| Shape | Component | Where it lives | Why it cannot be covered |
|---|---|---|---|
| Full screen: avatar, name, status/timer, 64px controls (mute, speaker on the apps, hang-up; decline/accept when ringing), the E2E line, a chevron to minimise | `chat/CallOverlay.svelte` | portalled to the body, `fixed inset-0`, `--z-call`, safe-area padding on all four sides | it joins `coversScreen`, which HIDES the native tab bar and glass pieces; `--z-call` is above every sheet, modal, toast and confirmation |
| A slim bar: "Bob . 02:13", a tap returns to the full screen, mute and hang-up on the bar (decline/accept when ringing) | `layout/CallBanner.svelte` | a ROW of the root layout's banner column, in flow, under the status bar | it pushes the page down rather than covering it (the column publishes `--app-banner-height`) |

Every call opens full screen (an incoming ring too, on every route; no compact toast, no `--z-call-notice` rung). **System Back,
Escape, the chevron and the bar's expand all MINIMISE through ONE path**: the binder's `dismissFromUi()`
(`bindHistoryOverlay`), so a minimise leaves a ghost history entry the next expand REUSES (a direct `callView.minimise()` would
leave the stack one entry deeper per cycle; `CallOverlay.svelte.test.ts` counts the depth over two cycles). No gesture ends a call.

**Who is on the other end** is read from the CALL's conversation (`utils/chat/callPeers.ts`, `CallService.currentGroupId`), never
from the one on screen. **What the surfaces say** is one `CallStatusKind` (`callStatusKind`): `ringing`, `incoming`, `connecting`,
`live` (the timer), `reconnecting` (`CallService.reconnecting`, read only once `connectedAt` is set), `ended` ("Appel termine .
02:13").

**Which layer.** The full screen has its own rung `--z-call` (330), ABOVE the whole overlay stack (200-309,
`utils/overlayStack.ts`), confirmations included: a call ringing over a "sign out?" confirmation must be answerable (minimise
the call and the confirmation is there unchanged). **The PIN lock is never covered, and not by a z-index**: `PinModal` is on the
stack below the call, so while it is up (`ChatBackgroundService` -> `callView.setLocked(showPinModal)`) the full screen STEPS BACK
and the call is the top bar (in flow, covers nothing); a ring on a locked app is answerable from the bar, the conversation stays
sealed.

**The bar is never under a layer (CALL-BAR-COVERED).** While a call bar is up, nothing that covers the screen covers the bar.
`CallBanner` sets `data-call-bar` on the root and `app.css` then: (1) lifts the banner column (`.app-banner-column`) to `--z-call`;
(2) pushes every covering surface's top inset below the column (`coversScreen` marks its node `data-covers-screen`, on which
`--safe-area-inset-top` reads `--app-cover-top` = status bar + `--app-banner-height`; every top control reads
`--safe-area-inset-top`, never `env()`); (3) gives the camera TAB its top padding back. A NEW covering surface is covered if it uses
`coversScreen` and a rung below `--z-call`. `styles/callBarLayer.test.ts` fails on a covering file naming a rung at or above
`--z-call`, a component reading `env(safe-area-inset-top)`, or any of the three rules gone.

**No OS banner on top of the in-app ring**: `useNotifications.notifyIncomingCall` is DEFERRED while the page is visible (posted if
the app leaves the screen while the call still rings, dropped when the ring ends; `[NOTIF] incoming call in <group> rings in-app`).

## One screen on every platform, in Canari's look

The in-app screen (web, Android, iPhone) and Android's locked-phone `IncomingActivity` draw ONE look (owner, 2026-11-01), top to bottom:
backdrop = Canari's night gradient `from-cn-ink to-cn-scrim` with the caller's photo blurred over it and a veil (Android:
`RenderEffect` on API 31+, the gradient alone below; the photo is `callScreenPhoto`, the cached avatar FILE decoded uncropped and
sampled to the short edge off the main thread, never the circle-cropped notification icon), a `cn-yellow/15` glow behind the face on a
ring only; the photo 144 px (192 from `md`) with a `cn-yellow/60` ring and an initials tile until or without a photo (the Canari mark
for a caller the phone never named); two `cn-yellow` halos (`animate-call-halo`, `animate-call-halo-late`, 2.4 s, `motion-safe` only;
Android skips them when animations are off); a `text-3xl` name; a pill `Phone` + "Appel audio" or `Video` + "Appel video"
(`call_audio_only_label`, `chat_video_call_label`; Android `call_screen_kind_*`); actions Refuser (red, `PhoneOff`) LEFT and Accepter
(green, `Phone` or `Video`) RIGHT, 64 px discs (72dp on Android), the tokens `--color-call-accept` and `--color-call-decline` fixed in
both themes like `cn-scrim` (Android colours are `res/values/colors.xml` entries naming their `app.css` twin, no night variant).
Outgoing says "Appel..." / "Calling..." (`call_ringing_label`), in call shows `mm:ss`, mute, camera, speaker (apps only), hang-up.
The iPhone's lock screen is CallKit's and cannot be drawn. `IncomingCallActivity.intentFor` takes `hasVideo`. Pinned by
`CallOverlay.svelte.test.ts` ("the screen every platform shows", "the incoming-call screen": subtitles and glyphs, the name after the
photo, the initials fallback, halo and glow on a ring only, Accept and Decline call `acceptCall` and `endCall`, decline-before-accept
DOM order, the tokens). The 64 px controls are size-checked on the RENDERED screen (they are drawn by a snippet markup scans cannot
see). Owed to a phone: a real photo behind the blur (WebKit's `blur-3xl` cost), the notch safe-area, the locked-phone ring on the Mi 9T.

**Ringing, announcing, hearing.** The ring is an `alertdialog` with focus on Accept (`preventScroll`), a plain `dialog` once answered;
ONE `role="status"` region outside the full screen announces each state change ("Appel connecte", never the per-second timer). **A
refused voice says so**: a WebView may refuse `play()` without a gesture (`NotAllowedError`, `utils/callVoice.ts`), the screen says
"Toucher pour entendre" and the next pointer event starts it (`[Call] WARN voice refused without a gesture`). A second call while one
is up is answered BUSY ([the call record](calls-call-record.md)); logged `[Call] invite <callId> in <groupId> meets state=...`.

## The caller's ringback

The caller hears a soft canary roll between the dial tap and the answer (`RINGBACK_PHRASE`,
[soundPalette.ts](../../../../frontend/src/lib/utils/soundPalette.ts), rendered by `bun tools/notification-sounds/render.mjs` into
`frontend/static/sounds/canari_ringback.wav`: ONE loop of exactly `RINGBACK_PERIOD_S` = 4 s, peak -14 dBFS, 11 dB under the
notifications; `notificationSoundsDrift.test.ts` covers it).

- **State, not a timer**: `CallService.ringingOut`, written by `syncRingingOut(why)` from three facts: the caller's ring window is open
  (set in `armRingTimer('calling')`, once the invite left), nobody answered (`peerArrived`), the state is still `calling`. It moves at
  the invite, at `PeerReady`, at `endCall` and at any state change; each move is logged. Never `true` on the callee.
- **What plays it**: `CallOverlay` mounts a second hidden `<audio>` beside the voice sink and hands it to
  [callRingback.ts](../../../../frontend/src/lib/utils/callRingback.ts) (`start`/`stop` follow `ringingOut`, the element's `loop`
  repeats). `prime` (a muted play paused at once, inside the dialling tap) is NOT done on Android (its WebView plays without a gesture
  and a muted play before the microphone is held would open a MEDIA-usage stream on the loudspeaker); a refusal says `[Call] WARN
  ringback refused without a gesture`.
- **The output**: the microphone is held BEFORE the invite, so on Android the ongoing-call service already holds the communication
  route (earpiece, or the speaker or headset the route says); on iPhone the element takes the same label-matched `setSinkId` as the
  voice. Never added to a peer connection; it stops at the pairing.
- Pinned by `CallService.p2p.test.ts` ("the caller's ringback and the app's sound gate") and `callRingback.test.ts`. Owed: the ringback
  from the earpiece, on the loudspeaker with the speaker button, stopping the instant the other side answers (`adb shell dumpsys audio`
  should show usage `VOICE_COMMUNICATION`), and the callee hearing none of it.

## The incoming ring: Canari's own (owner, 2026-11-01)

The tone "C1" (two canaries, the second a third below, resolving on a chord, one 5 s loop) is defined once (`RING_PHRASE`,
[sounds](../sounds.md#the-incoming-ring---c1-owners-choice-2026-11-01)) and rendered by `tools/notification-sounds/render.mjs`:

| Surface | What rings | Where |
| --- | --- | --- |
| Android, app closed or locked | the CallStyle ring on channel `canari_calls_v3`, `FLAG_INSISTENT` so the channel's sound loops | `res/raw/canari_ring.wav` |
| Android, app ON SCREEN | `CallRingPlayer.kt`: a looping `MediaPlayer`, `USAGE_NOTIFICATION_RINGTONE`, transient audio focus; off screen it hands the call to the native ring | the same file |
| iPhone, CallKit | `CXProviderConfiguration.ringtoneSound` | `gen/apple/CallSounds/canari_ring_callkit.wav` (25 s, CallKit repeats it) |
| iPhone open app, web, desktop | the shared tone output, the file looped by its `AudioBufferSourceNode` at -9 dB (`RING_IN_APP_GAIN`) | `static/sounds/canari_ring.wav` |

- **A channel's sound is immutable once created**, so the channel id moves when the ring changes (`canari_calls` deleted at startup,
  `canari_calls_v2`, now `_v3`, created with the ring, the bypass-DND request, the ringtone usage and the vibration pattern
  `IncomingRing.VIBRATION_PATTERN`). What the user set on the old channel is read and logged before the delete
  (`supersededCallsChannel`): importance (a channel turned off, `NONE`, stays off; a fresh install gets `HIGH`), vibration,
  lock-screen visibility and badge are carried, a sound set to None STAYS None. **"Override Do Not Disturb" cannot be carried** (only
  the user grants it): when the old channel had it, native records the ask and, once the user is logged in and past the PIN (never on
  the login screen), the page shows a toast (`call_dnd_regrant_message`) whose button opens the channel settings
  (`canariCall.isDndRegrantOwed()`, a Promise, and `openCallChannelSettings()`); only the user's ANSWER clears it (`dndRegrantAnswered`), or the new
  channel already overriding DND; a toast that only timed out is shown again at the next LAUNCH (`IncomingRing.dndAsk`). Held by
  `IncomingRingTest.kt`, `notificationChannels.test.ts`, `callsCompiled.test.ts`, `androidCallRing.test.ts`.
- **The in-app ring is no longer a media-volume beep** ([callRing.ts](../../../../frontend/src/lib/utils/callRing.ts), driven by
  `ChatBackgroundService` from the incoming state). **Android** rings NATIVELY through the bridge `canariCall.ringStart(json)`
  (`{callId, groupId, callerId, hasVideo, appSounds}`) and `ringStop(callId, reason)` ([CallBridge.kt](../../../../frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/CallBridge.kt)):
  the RINGTONE stream at the ringer volume with transient focus (music pauses), the phone's state honoured as the system ring does
  (`IncomingRing.plan`: silent rings nothing, vibrate only vibrates, ANOTHER CALL in progress only vibrates), a vibration repeating
  until the ring stops; the app's own "sounds" setting off leaves the vibration; it does NOT read the calls channel's importance; its
  state is a fact of the process (`CallRingPlayer.ringingCallId`); the activity keeps the screen on while it rings
  (`FLAG_KEEP_SCREEN_ON`). **A build without the bridge rings NOTHING in the open app and says so at error level** (`[Call] this
  Android build has no canariCall bridge`); the server's `call_ring` still rings it natively. **Everywhere else** the tone output plays
  the file, looped by the node itself, `stop()` ends it; the file is decoded once per page by an `OfflineAudioContext` (no device).
- **ONE ring per call, and a closed call never rings again: [RingSequencer](../../../../frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/call/RingSequencer.kt).**
  The in-app player and the native CallStyle ring share ONE state, every transition under its lock: a start is refused off screen
  (`start refused`, which also refuses one that raced `onStop`) and the native ring is posted instead from a worker thread (the post
  reads the caller's name and fetches the photo, so never on the main thread; a throw is caught at the top of the thread and logged at
  ERROR, the claim already released); the in-app start takes the call from a native ring IN THE SAME CRITICAL SECTION as the cancel, and
  the native post claims the call and calls `notify` in ONE critical section (`claimNative`): a post landing after the in-app ring
  started is refused (`native ring REFUSED: ... rings in the app`), the photo's re-post too; a call is CLOSED, and refused by both
  rings from then on, when ANSWERED on the native ring (`CallRingAnswer.takeAnswer`), ENDED (`call_ring_end`, a decline, the 60 s
  timeout, the MLS end, the page's `ringStop`) or SILENCED (the power button), which also refuses a stale incoming state after Doze and
  a late FCM redelivery; the second call silences the first (releasing its audio focus) before it plays.
- **Leaving the screen**: Android Home or another app: `MainActivity.onStop` -> `RingSequencer.leftScreen` stops the player and posts
  the native CallStyle ring from the facts `ringStart` carried (it loops until answered, declined or ended; Android's WebView never
  reports `hidden`, so the page's deferred notice never posts there). **Android power button** (matching the system dialler): `onStop`
  finds the display not interactive (`PowerManager.isInteractive`) and silences the RINGER, not the call: the call is `SILENCED` (never
  rings again, in the app or natively) and keeps a SILENT native notification (`setSilent`, no `FLAG_INSISTENT`, NO full-screen intent,
  so the classic Answer/Decline layout, since CallStyle is refused without one), answerable from the lock screen. iPhone open app, web,
  desktop: the tone output closes and `notifyIncomingCall`'s deferred notice posts ONE OS notification (a minimised window used to keep
  hearing a repeating beep). On the iPhone a VoIP push arriving while backgrounded still rings CallKit. Coming back while the call
  rings starts the in-app ring again (after cancelling the native ring of that call), unless the return is the ANSWER on the native ring
  (the page sees `hasPendingCallAccept` and does not ask; native refuses it anyway, `ANSWERED`). A page loaded afresh (`pageLoaded`)
  closes a ring left by the page before.
- Logged: `[Call] in-app ring of <id> on the native ringtone (...)` / `... plays on the tone output` / `... stops (<reason>)` / `...
  not restarted - it was answered on the native ring`; natively `CallRingPlayer: start: call=... ringerMode=... audioMode=... ->
  sound=... vibrate=...`, `play: transient audio focus granted`, `start refused`, `native ring ... posted from a worker`, `closed:
  call=... ENDED`, `stop: ... audio focus abandoned`; iPhone `[CanariCallKit] ringtone set to canari_ring_callkit.wav`. **Levels**:
  refusals the design expects (a start off screen, the restart after a power-button silence or an answer on the native ring, a
  redelivery) are INFO; a native post overlapping the in-app ring, an ENDED call asked to ring again, and a failed post are WARN
  (ERROR for the failure itself); a failed network photo fetch is WARN, any other throw there ERROR.
- Pinned by `RingSequencerTest.kt` (the plain JVM, every effect recorded in order), `callRing.test.ts`, `androidCallRing.test.ts`,
  `IncomingRingTest.kt`, `CallSoundHoldTest.kt`, `androidCallServiceManifest.test.ts` (the nine bridge methods).
- **Open**: the iPhone's OPEN app still rings on the tone output (WebKit's media session: the ring/silent switch and media volume
  apply, by design, [native ring](calls-native-ring.md#the-iphone-pushkit-and-callkit)), lifted only by a native player or by CallKit
  for every call; the Objective-C and CallKit bundle are compiled first by a pre-release's `ios.yml`. Readings owed on the bench phones:
  RING-1 (Mi 9T killed: the Canari ring, looping to the 60 s window), RING-2 (app open: ringer volume, music pauses, silent mode rings
  nothing, vibrate mode vibrates, a phone call only vibrates), RING-2b (Home: one ring, CallStyle takes over, back in the app the
  in-app ring resumes, Answer on CallStyle joins with NO ring in the app), RING-2c (power button: silent lock-screen call, Answer
  joins), RING-3 (one calls channel with sound `canari_ring`, the old entry gone, importance inherited, DND toast after the PIN),
  RING-4 (iPhone CallKit rings the Canari ring, no `canari_ring_callkit.wav is not in the bundle`).

## The app's other sounds during a call

**Rule: from the ring (out or in) to the end, the app plays nothing but the call. Messages still arrive and are shown; only their
sound goes.**

| Sound | How it is silenced |
|---|---|
| Message / mention / send / read trills | `toneOutput.playTone` asks [callSoundGate.ts](../../../../frontend/src/lib/utils/callSoundGate.ts) and plays nothing; each is counted and told once on the gate's release line (`[AUDIO] the call released the app's sound (...) - N tone(s) silenced`). The incoming ring passes `purpose: 'call'` and is exempt |
| Voice notes, audio attachments, videos, reels, lives, the reel review | `playbackArbiter`: a media playing WITH sound is paused when the gate is taken, one that starts with sound is paused on `play`; muted ones play on until unmuted (`volumechange`); nothing resumes on the call's end |
| Browser notification (web) | raised with `silent: true` |
| Android message, mention, reaction, social and form notifications | posted `setSilent(true)` (shown, not dropped) while [CallSoundHold](../../../../frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/push/CallSoundHold.kt) holds: `CallForegroundService.running`, or a native ring up (`RingSequencer.nativeCount`), or the open app ringing (`CallRingPlayer.ringingCallId`), all process state, dead with it |
| iOS banners drawn by the notification service extension | `content.sound = nil` while `CXCallObserver` lists a call not ended |

**The one gate**: each `CallService` states its `callState` under its holder id; the gate is held while any holder is `calling`,
`incoming` or `incall`, released at `ended`/`idle` or when a replaced service is retired. Logged once per change through `Log.i`
(`Log.d` writes `console.debug`, which the in-app log never records): `[AUDIO] a call holds the app's sound (...)`. Pinned by
`callSoundGate.test.ts`, `toneOutput.test.ts`, `playbackArbiter.test.ts`, `CallSoundHoldTest.kt`. **Not covered**: on iOS, a call
CallKit does not know (every outgoing call, an in-app ring, a call after the handover) is invisible to the extension (an app-group flag
was refused: a crash mid-call would leave every later banner silent); desktop Tauri `notify-rust` notifications are unmeasured and
ungated. Owed: during a Mi 9T call a message from a third account arrives shown and SILENT and a voice note cannot play aloud; on the
iPhone a message during a CallKit-answered call is delivered without sound (`[CanariNSE] a call is up - delivered without sound`).
