# Calls: a call behaves like a phone call, and the answer's setup

Part of the [calls module](calls.md); the service itself is in [the call in the background](calls-background.md).

## A call behaves like a phone call (2026-10-30, after the owner's first production call)

The first production 1:1 audio call (Pixel 6a) worked and was not a phone call: it started on the LOUDSPEAKER, the screen stayed lit
against the cheek, the notification had no photo, music kept playing.

| Defect | Fix | Where |
|---|---|---|
| Every call started on the loudspeaker | The voice STARTS where `callStartsOnSpeaker(video)` says: a VIDEO call on the loudspeaker, an AUDIO call on the earpiece or a connected headset (`pickCallOutput` prefers one off the speaker). Decided when the call first holds the microphone (`CallService.hasVideo` is set before the stream is published), moved to the loudspeaker if video shows later; the user's tap wins for the rest | `androidCallService.ts`, `CallOverlay.svelte` |
| The screen stayed on at the cheek | Android: `PROXIMITY_SCREEN_OFF_WAKE_LOCK` held while the APPLIED output is the earpiece (`holdsProximityScreenOff`), released with `RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY` on a move to speaker/headset and every end path; a device without the sensor says so once. iPhone: `UIDevice.proximityMonitoringEnabled` through the `canariProximity` message handler (`canari_ios.mm`), set while the call holds the microphone on the receiver (`iosCallProximity.ts`) | `CallForegroundService.kt`, `canari_ios.mm` |
| No photo on the ongoing notification | the `CallStyle` person carries the peer's photo: `peerUserId` crosses the bridge, `CanariFirebaseMessagingService.callAvatar` (the SAME `fetchAvatar` as message notifications: push-secret route, 24 h cache, remembered absence) runs off the main thread, the notification is re-posted when it lands, never held for the picture | `CallForegroundService.kt` |
| Music kept playing | `CallAudio.open` requests `AUDIOFOCUS_GAIN_TRANSIENT` with `USAGE_VOICE_COMMUNICATION`; `close` abandons it. A refusal (a phone call holds the focus) STARTS THE CALL HELD | `CallForegroundService.kt` |
| No mute on the notification | a mute/unmute action (`notif_action_call_mute`/`_unmute`) sends `ToggleMute` -> `ForwardMute` -> a `mute` event; the page toggles and its next `update` carries `muted`, so the label shows the CALL's state; the action draws a microphone, struck while muted | `OngoingCall.kt`, `androidCallService.ts` |

**Rules the review of #2723 added.**
- **A headset beats the speaker DEFAULT, never a tapped speaker.** The page sends `speakerChosen`; a video that shows mid-call moves
  the default to the loudspeaker (`nextSpeakerDefault`), never back. **The toggle shows the route APPLIED**: the service emits an
  `output` event each time it applies one, and the overlay shows that over what it asked.
- **The proximity lock follows the screen** (Android): held only with the voice on the earpiece AND the app on screen
  (`MainActivity` resume/pause re-decide it), renewed from a WANTED field, not from `isHeld`.
- **The iPhone arms the sensor on the RECEIVER route only**: native checks `AVAudioSession.currentRoute.outputs` for `Receiver` on
  every ask and route change (AirPods or a speaker the page did not choose keep the screen lit; a change that moved neither ports nor
  state writes no line). Every page boot posts `false` once (`releaseIosProximityOfPreviousPage`), so a reload or WebContent kill never
  leaves the sensor armed.
- **A focus loss HOLDS the microphone, never hangs up** (D056, lead under the owner's delegation, 2026-11-12, reversible).
  `LOSS_TRANSIENT` (a phone call) and `LOSS` emit `focus`/`lost` once (`call/CallFocusHold.kt`, pure, `CallFocusHoldTest`); the page
  (`CallService.onAudioFocus`) disables every capture track whatever the member's mute, shows "Votre telephone a coupe votre micro"
  and tells the peer `MicSuspended` (the same state, strings and frame as the OS microphone hold, the two sources counted apart so
  neither clears the other). The `GAIN` after a transient loss emits `focus`/`gained`: tracks follow the member's OWN mute again
  (muted before stays muted), the toast says how long. `LOSS_TRANSIENT_CAN_DUCK` changes nothing. Rejected: hanging up on `LOSS`
  (only the member ends a call), muting both ways.
- **A permanent `LOSS` is never followed by a GAIN**: the way back is ASKING (a mute control's tap while held:
  `CallService.muteButtonTap` -> `askFocus` -> `CallBridge.askFocus` -> `CallServiceCommand.AskFocus` -> `CallAudio.askFocus`; and the app
  coming back on screen). A grant is `focus`/`gained`; a refusal (a phone call still holds it) is `focus`/`refused`, the hold stays,
  the member reads "Une autre application garde le son". A call not held asks nothing.
- **A focus REFUSED at the call's start holds the call, and the focus's return releases it** (2026-11-23, review of #4012): a cellular
  call in progress keeps the focus, so no `LOSS` ever arrives. `CallAudio.open` hands the answer to `CallFocusHold.onOpen`: anything
  but `GRANTED` holds and emits `focus`/`lost` (reason `refused at the call's start`), ONE log line per outcome. The request accepts
  DELAYED gain (`setAcceptsDelayedFocusGain(true)`: while Telecom holds the voice-call focus AOSP neither grants nor queues an
  ordinary request); `AUDIOFOCUS_REQUEST_DELAYED` counts as not granted, and every `GAIN*` code maps to `GAIN` in `focusListener`,
  releasing the hold with no tap. Tests: `CallFocusHoldTest`, `androidCallService.test.ts`. **The two cellular-call readings are CLOSED,
  not owed** (owner, 2026-11-24, [decisions](../../decisions/owner-decisions-of-2026-11-24.md): the bench Mi 9T has no SIM).
- **A call that REPLACES another in the service TAKES ITS AUDIO OVER** (2026-11-23, review of #4012): the service opens, hands over
  and closes its audio through ONE path, `CallAudioSlot` (`call/CallAudioSlot.kt`, pure). A replacement is a HANDOVER
  (`CallAudio.handOver`), never a close and a reopen (closing would dip the mode, drop a Bluetooth SCO link and blip the paused music):
  the audio keeps mode, output and focus, takes the new id, and re-sends under it the hold (reason `held when the call was handed
  over`) and the output. `release` closes it exactly once; a closed audio (`CallAudioLife`) refuses a late callback with ONE accusing
  line. `CallAudioSlotTest` pins it. **Read on the Mi 9T, `1.8.0-alpha.6` (2026-11-24): PASS** (`audio hands over from call=<old> to
  call=<new> - mode, output and focus kept`, no `released:` line, one close at the end).
- **EVERY mute control shows the call MUTED while held**: the in-app button, the bar, the notification and the OS media controls all
  read `micShownMuted` (`isMuted || audioFocusHeld`, `useCallModel`) and tap through ONE function, `CallService.muteButtonTap`: while
  held and not muted by the member, ONE tap asks the focus again and leaves the member's own mute alone; otherwise it is the member's
  toggle, which also asks while held.
- **A hold never outlives its service or its call.** A session whose service Android stops (`stopped`) while the call goes on, or
  whose surface closes while the service runs, hands the call `released`, ending the hold like a gain. A hold that ends WITH the call
  (a notification hang-up, the page stopping the service once the call is over) hands nothing (a `released` would enable the tracks,
  send `MicSuspended: false` and toast during the ended summary). A `focus` event reaching a session whose service is not started is
  dropped, `onAudioFocus` ignores any state with no live call, and a new capture starts unheld.

**What a gate holds, and what nothing does.** `CallForegroundService.kt`, `CallBridge.kt` and `CanariFirebaseMessagingService.kt` are
COMPILED by CI's `compile-android-app` job and tested by nothing: `android-tests` runs only the pure packages (`call/`, `push/`,
`gesture/`, `share/`), where `OngoingCallTest`, `CallFocusHoldTest` and `CallAudioSlotTest` live; `canari_ios.mm` is compiled only by the
iOS CI job. **Owed on BOTH phones**: an audio call starts on the EARPIECE (`CallAudio voice -> EARPIECE (call started)`, `[Call] voice
starts on the earpiece`), a video call on the loudspeaker; a wired then a Bluetooth headset connected BEFORE the call (the voice starts
there, video too); the screen dark at the cheek on the earpiece and lit on the speaker and in another app (`proximity screen-off held`;
iPhone `call proximity (...): page=1 outputs=[Receiver] receiver=1 now=1`); the caller's photo on the ongoing notification and the
name alone without one; music pausing for the call and resuming (`audio focus taken`); the notification's mute (peer stops hearing,
the action reads "Reactiver le micro", a second press undoes it).

**Four log lines the same call's log misread, fixed with it.** `audio_level_in` read `0.000` on most ticks (the INSTANTANEOUS
`audioLevel`): `[CALL_REPORT]` now writes the RMS level OVER THE INTERVAL, `sqrt(dTotalAudioEnergy / dTotalSamplesDuration)`; the ICE
line lists every url (TURN is last); the E2E success line says `PASS - all media went through the E2E transform`; an answered call
ends `answered` or `unrung`, never `answered-or-unrung`.

## "It stays a long time on encryption before the call" (owner, Android 1.5.3, 2026-10-31)

**The encryption is not slow** (`exportSecret` takes 20-60 ms). What was serial or misleading:

- **The label.** "Verification du chiffrement..." showed through the WHOLE ring. The line is chosen by `callE2eLine(kind, proven)`
  (`utils/callStatusText.ts`): nothing while `incoming` or `ringing`, the check from `connecting` on, the shield once proven; the ended
  summary keeps an earned shield and starts no check (`callE2eLine.test.ts`, `CallOverlay.svelte.test.ts`).
- **The callee's answer ran side by side** (`acceptCall`): the room token, the ICE servers, the microphone and the keys in
  `Promise.all`, each logged (`[Call] setup step <name>: N ms`), then the join. The token is where the server refuses, so the notice
  and ring-end leave only once it is in hand; the ICE servers need only membership; `fetchIceServers` RETURNS the withheld-relay code
  instead of setting it (an answer landing after its call ended leaves nothing for the next one); a microphone granted beside a refused
  token is released by `setupMedia`'s `assertSetupLive`; keys derived for an ended call are zeroed by `setupEncryption`. **A cost taken
  knowingly** (review F7 of #2830): an answer the server REFUSES (a block set during the ring, a closed window) may still light the
  microphone or show the permission prompt for a moment. A step stopped because a sibling failed logs `setup step <name> abandoned
  after N ms (the call ended)`.
- **The "answered" notice is no longer awaited** (`announceAnswered`): its only reader is a SIBLING device still ringing the same call
  (`callMsg.answered`); it still leaves after the token. A notice that fails is ERROR (`answered notice for <call> not sent - our
  other devices keep ringing until their window closes`). **Not done: prefetching ICE during the ring** (a TURN credential per ringing
  device per ring, and an early failure would fail an answer made on a link that works by then).
- **The caller builds its peer connection right after the join, BEFORE the ring** (`initPeerConnection({ awaitingPeer: true })`,
  `iceCandidatePoolSize: 1`). While it waits (`pcAwaitingPeer`) nothing that needs the peer runs: no offer, no report tick, no E2E
  path check, no video ladder. `PeerReady` ADOPTS it (`adoptRingPeerConnection`). **Every exit of a ring closes it**:
  `endCall` closes it at once (`closeRingPeerConnection`: it holds a TURN allocation for a call nobody answered), `cleanup` on every
  other path; tested per exit in `CallService.p2p.test.ts` ("the peer connection built during the ring is closed on every exit").
  **A signalling loss DURING the ring records no outage baseline** (`onPairBroken` skips a connection still awaiting its peer; the
  adoption clears `packetsAtLoss`, review F6 of #2830), else a later outage whose path read `connected` while carrying nothing was
  never restarted.
- **`setup_ms` counted the human**: split into `ring_ms` (ring start to the answer; on the caller from the moment the ring LEFT) and
  `connect_ms` (the answer to the first E2E proof), in `[CALL_REPORT]` and on `[Call] answered (...) ring_ms=N` / `[Call] E2E proven
  ... (connect_ms=N)` ([observability](calls-revival-plan.md#6-observability---a-call-report-that-carries-evidence)).
- **Noise**: `[Call] no Media Session API` was logged 313 times in 46 s because `participants` was re-derived on every conversations-map
  change; the effects now read `peerTitle`/`peerUserId` (strings stay equal) and `callMediaSession.ts` says each refusal once per call.
  The probes after pause and the "3/2" stall counter are [offline-and-weak-network](../offline-and-weak-network.md#21-no-probe-while-the-app-is-off-screen-and-a-stall-count-that-stops-at-its-limit-2026-10-31).

**Owed (bench phones)**: `connect_ms` per direction against the old 1.2-2.6 s; the callee's five `setup step` lines; on the caller
`ice gathering=` at the adoption line, and a ring cancelled before the answer showing `closing the peer connection built during the
ring` with no `[CALL_REPORT]`; no encryption line during the ring; one `no Media Session API` line per call at most.
