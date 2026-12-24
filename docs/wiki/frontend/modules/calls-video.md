# Calls: video (VP8 behind a clear header, the quality ladder, the screen)

Part of the [calls module](calls.md). Opening video in production is in
[the rollout](calls-production-rollout.md#turning-video-on-in-production). The E2E ordering rules every video
transceiver obeys are in [the E2E path rules](calls-e2e-bypass-and-media-diagnostics.md#the-chromium-bypass).

## Why a whole-frame encryption cannot carry video

The receiver's RTP depacketiser runs BEFORE the receiver transform and reads the codec's payload header itself.
Measured on Chrome 155: VP8 encrypted whole decodes but the P bit is random, so ~500 key frames are decoded in 34 s;
H.264 encrypted whole hands the receiver transform 0 frames (the packetiser finds no NAL units).

## The design (`utils/callVideoFrame.ts`, `workers/encryption.worker.ts`, `utils/callVideo.ts`)

- **A VP8 frame keeps its payload header in clear** (RFC 6386 section 9.1): 10 bytes of a key frame, 3 of an
  interframe. Layout `header || IV(12) || AES-GCM(rest)`, the header bound as **additional data** (altered on the way,
  the frame does not decrypt, counted in `decryptFailuresBy.video`). It reveals key-or-delta, partition size and
  picture size, never a pixel. Every frame's AAD starts with `canari-call-v2|<kind>`
  ([keys](calls-p2p-flow.md#media-keys-and-what-the-user-is-told)).
- **Every video transceiver is held to VP8 (+RTX)** by `setCodecPreferences`: the camera's, and the one the peer's offer
  created (in `ontrack`), so whichever side offers the answer can only be VP8. `CallService.holdVideoToVp8` does it
  BEFORE the transforms are made, in the same task, and the transforms are TOLD the codec
  (`CallTransformOptions.videoCodec`). Nothing relies on codec order (WebKit lists H.264 first).
- **NO FALLBACK, EITHER WAY.** An engine that cannot list VP8 or has no `setCodecPreferences` never opens the camera
  (`call_camera_unavailable`, ERROR); a transceiver that refuses the preference has its sender removed before any
  negotiation carries it. A video frame that still names another codec is encrypted WHOLE and counted `not-vp8` (the
  worker report leads with ERROR and the call logs one `ERROR E2E: video frames of <mime>, not VP8` line); never a
  clear frame.
- **The split is decided by the TRANSFORM's codec, not the frame's metadata** (`framesAsVp8`): it FAILS CLOSED (whole,
  counted `not-vp8`) for a transform with no codec held, or a frame whose metadata NAMES another codec; metadata that
  names nothing is silence, not a contradiction. **Why**: WebKit's `RTCEncodedVideoFrame.getMetadata()` names no codec
  and no payload type, so deciding from metadata made the iPhone frame whole while Android framed VP8: two layouts for
  one codec, every frame failing both ways, no picture, and Android reading it as "key mismatch" (the keys were right).
  The first-frame line carries `transform-codec=`. **The witness WebKit's frames cannot be**: at every `stable`,
  `reportNegotiatedVideoCodecs` compares each video sender's and receiver's NEGOTIATED codec with the codec its
  transform was told and logs the first mismatch once (`ERROR E2E report: the video receiver (mid ...) negotiated
  video/H264, transform frames video/vp8`). A report, never a behaviour. Pinned by the worker suite (a WebKit-like frame
  with no metadata under a VP8 transform seals to the SAME bytes as a Chromium one and opens across engines both ways),
  `CallService.p2p.test.ts`, and the rig row `video-webkit-metadata`.
- **Short frames**: an EMPTY video frame is passed through untouched by both sides; a non-empty one shorter than its
  header is DROPPED by the sender and counted (`short-sent`); a flipped P bit moves the split and the frame does not
  decrypt (the header LENGTH is bound too).
- **No E2E replay window**: a frame replayed inside the call decrypts; replay is covered hop by hop by SRTP. The audio IV
  window stays audio's (30 video frames a second never flush it).
- **Version skew accepted by the owner (2026-11-07)**: no handshake, no fallback. iOS builds `1.5.2` to `1.6.6` framed
  whole; a new iPhone shows pictures with any Android but not with an OLD iPhone (audio unaffected, the receiving side
  logs `undecryptable`) until both update; raising `minClientVersion` ends it for good.
- **The picture shows only once a frame is painted** (`utils/callVideoElement.ts`, `bindCallVideo`, shared by the full
  screen, the bar's thumbnail and the self view): the remote element stays transparent over the peer's avatar until its
  `loadeddata`, so a track unmuted by packets that never decode shows the avatar, never black. `videoShowing` (wake lock,
  speaker default, layout) and picture-in-picture follow the painted picture. `bindCallVideo` drops an `AbortError`
  caused by its own release (a pending `play()` rejected by `srcObject` reassignment) and logs every other rejection. iOS
  neither sets nor clears the Media Session `hangup` action (CallKit owns hang-up).

## The camera

- **OFF** stops the capture (the light goes out), `replaceTrack(null)`, direction `recvonly`: the peer's track MUTES and
  its screen shows the avatar. **ON again** hands a new capture to the SAME sender, `sendrecv`, transform still attached
  and fed. The first camera of a call that had none is a FRESH transceiver.
- **Switch** stops the current capture first (a phone opens one camera at a time), opens the other with an EXACT
  `facingMode` (the first capture is IDEAL; one builder, `facingConstraint`, `utils/cameraFacing.ts`, shared with the reel
  and live cameras), `replaceTrack` on the same sender. A switch that cannot open the other camera turns the camera OFF,
  said (`call_camera_switch_failed`, ERROR), never a silent keep. Offered only when `enumerateDevices` lists two cameras.
- **One camera operation at a time, OFF always wins**: a tap while an on or a switch is opening means OFF, QUEUED and
  applied when that operation ends. A capture resolving after its call ended, or after ANOTHER call began, is stopped
  and never adopted (the operation remembers its call id and local stream; `endCameraOp` and `cameraOff` act only for
  the call their token names).
- **The background turns the camera OFF for real** (capture stopped, peer sees the avatar) and the return turns it ON;
  never `track.enabled = false` (capture open, black frames sent). The pause reads BOTH `visibilitychange` and
  `canari:foreground` (`onAppScreenChange`, `utils/appForeground.ts`): an Android WebView never fires
  `visibilitychange` (it reports `visible` in the background). A camera the OS ends while the app is OFF SCREEN is the
  same pause; one ended on screen (another app took it) stays off. Only a camera HEADED ON is paused
  (`cameraHeadedOn`), so an off the user tapped never comes back at the return; Android's CAMERA permission dialog pauses
  the activity, so the pause's off queued behind the FIRST camera-on is cancelled at the return. A button tap meanwhile
  cancels the automatic resume.
- **The screen**: the peer's picture full screen only while its track is live AND unmuted (else the avatar); the self
  view full screen until there is a peer picture, then a corner (landscape-aware); mirrored for the front camera only;
  `cover` when the peer's picture is held the way this screen is, `contain` when not (read from the picture's own
  `resize`). The ring says "Appel video entrant". The bar keeps the camera on and carries a camera-off button and the
  peer's thumbnail.
- **The report**: the worker line adds `video frames in sender=.. receiver=.. encrypted=.. decrypted=.. decrypt-failed=..
  keyframes-in=.. not-vp8=..` on a call that carried video; a conclusive path check adds the decoder's numbers
  (`describeVideoStats`: size, fps, frames decoded, key frames, freezes, PLI, the send limit, `enc=` and `encode_ms=`).
- **RTX on WebKit is unverified** (whether it pairs and retransmits through the transform).

## The screen stays on during an iPhone video call

WKWebView refuses the Screen Wake Lock (`NotAllowedError`), so on the iOS app the call screen holds the screen through
the idle timer and never asks the engine: the PLATFORM picks the holder at the decision (`screenAwakeHolder('call')`,
`mobile/screenAwake.ts`, `isIosTauriRuntime()`), never a classified refusal. Android and browsers keep
`ScreenWakeLock`. A live broadcast takes the same holder as owner `live`
([live](live.md#the-screen-stays-on-while-broadcasting-on-the-iphone-2026-11-08)).

- **When**: the same `$effect` of `CallOverlay.svelte` as before, while a picture is on screen (`videoShowing`) and the
  call is not ended, either direction; an audio call takes no hold.
- **A SET OF OWNERS, not a boolean**: a call and a live can overlap and one's release must not drop the other's. The page
  posts `{owner, hold}` (`call` | `live`) to `webkit.messageHandlers.canariIdleTimer`; `canari_ios.mm`
  (`CanariIdleTimerHandler`, beside `canariProximity`) adds or removes the owner from an `NSMutableSet` and sets
  `UIApplication.idleTimerDisabled = owners.count > 0`, logging `[CanariIOS] idle timer (hold call): owners=[call]
  disabled=1 (was 0)`; the page's `[CALL-WAKE] iOS idle timer held|released (<why>)` is written once per change per
  owner.
- **Every end path releases it**: the effect's cleanup on the end of the picture, on `ended`, on the overlay's unmount;
  every page load posts `{reset: true}` once, emptying the set (`releaseIosIdleTimerOfPreviousPage`, root layout). A kill
  of the app needs nothing (the property belongs to the process). iOS ignores it in the background, so a call ended
  there is released when the page runs again.
- **The handlers are registered where the WebView comes to exist, not at the activation alone**: a video call answered on
  CallKit from a KILLED app is a PushKit launch where the page loads in the background and no `didBecomeActive` comes
  before the call screen posts its hold. ONE function, `CanariRegisterCallPageHandlers(where)`, registers both
  `canariIdleTimer` and `canariProximity` at the scene's connection (after tao's own `scene:willConnectToSession:`), at
  the end of every page load and at every activation (each handler keeps its `static handler != nil` guard; the first
  point that found the WebView is logged). An ask with no handler yet logs `[CALL-WAKE] ERROR no canariIdleTimer handler
  yet` and is NOT recorded as posted, so the next trigger posts it again.
- **An assumption, unverified**: nothing handles `webViewWebContentProcessDidTerminate:`, so after a WebContent kill
  mid-call the release relies on WKWebView reloading the page (whose boot posts `{reset: true}`).
- Pinned by `screenAwake.test.ts` (overlap released in both orders, one owner released twice, the `.mm` pinned to the
  set rule, a hold made before the handler exists delivered by the next trigger, the `.mm` registering both handlers at
  the one point). The Objective-C first runs on the phone.

## The quality ladder: 720p, and an automatic drop

Code: `utils/callVideoQuality.ts` (the pure step and `CallVideoQualityLoop`, the ONE sample -> step -> apply loop
`CallService.startVideoQuality` AND the rig's page both run) and `utils/callVideo.ts` `applyCallVideoRung`. The camera is
asked for 1280x720 as an IDEAL, never a `max` (both bench phones capture portrait, and a landscape `max` can make an engine
refuse or fall to a smaller preset); the size captured is logged (`[Call] camera captures WxH at F fps`). The SENDER's single
encoding is set to one rung:

| Rung | `scaleResolutionDownBy` | Picture (720p capture) | fps | `maxBitrate` | Needs (estimate) |
|---|---|---|---|---|---|
| `720p30` | 1 | 1280x720 | 30 | 2.5 Mb/s | 1.2 Mb/s |
| `480p30` | 1.5 | 853x480 | 30 | 1.2 Mb/s | 600 kb/s |
| `360p30` | 2 | 640x360 | 30 | 700 kb/s | 350 kb/s |
| `360p15` | 2 | 640x360 | 15 | 400 kb/s | 180 kb/s |
| `180p15` | 4 | 320x180 | 15 | 200 kb/s | - |

A camera STARTS on `480p30` (libwebrtc's estimate starts near 300 kb/s and ramps, so a call opened at 720p would read
"bandwidth" and drop); a clean link climbs to 720p after three clean samples. Every rung is the same capture scaled down by the
sender, so a change never reopens the camera and survives a switch or an off/on. Every change costs a key frame.

**How it moves.** One `getStats()` every 2 s (`CALL_VIDEO_QUALITY_SAMPLE_MS`), each sample read against the previous
(`videoEvidence`): the loss the peer reports (`remote-inbound-rtp`), the round trip, the estimate
(`candidate-pair.availableOutgoingBitrate`), `qualityLimitationReason`, and the encoder's share of the interval.

- **Only a FRESH receiver report is evidence of loss or round trip**: the peer's RTCP report is cumulative and stays in
  `getStats` when reports stop (read naively it is "0 % loss" forever). A loss and a round trip are read only when
  `reportsReceived` (or the report's `timestamp`) moved since the previous sample; otherwise both are UNKNOWN, and unknown
  never counts as clean. The pair's round trip stands in only when the peer sends no report at all.
- **Bad** (`judgeVideoEvidence`): loss >= 10 %, round trip >= 800 ms, a CPU-starved encoder, or one limited by `bandwidth`
  while a KNOWN estimate is under the rung's need (a missing estimate is not bad). **Two consecutive bad samples drop**; a
  SEVERE one (loss >= 25 %, round trip >= 1.5 s, an estimate under half the need) drops at once. A bandwidth drop lands on the
  highest rung the estimate carries.
- **CPU is judged on the encoder's LOAD, not its state**: `qualityLimitationReason=cpu` is sticky (libwebrtc keeps reporting it
  after a drop relieved the encoder; judged alone it walked a call from 720p to 180p). A sample is CPU-bad only when the state
  says `cpu` AND the encoder was busy half the interval or more (`CPU_ENCODE_SHARE_BAD`); a lingering `cpu` counts as not
  limited once the encoder is under 30 % busy (`CPU_ENCODE_SHARE_CLEAR`). `qualityLimitationDurations` was rejected for the
  same reason (it accrues while the state holds).
- **Clean**: a FRESH loss < 3 %, a KNOWN round trip < 350 ms, an unlimited encoder, and an estimate that is absent or carries
  the rung above OR stands 1.3 times above the bitrate actually sent (`HEADROOM_CLIMB`). **Three consecutive clean samples
  climb ONE rung** (measured: the rig's cheap scene sent ~670 kb/s at 480p and the estimate followed what was sent).
- **A stale `bandwidth` does not pin a call**: after a camera switch or off/on Chrome kept reporting `bandwidth` at ~700 kb/s
  sent against a 2.97 Mb/s estimate (libwebrtc's start-up adaptation), so `bandwidth` blocks a climb only while the estimate
  does not show BOTH the rung above's need and headroom; it still drops when the estimate is under the current rung's need.
- **A failed probe doubles the price of the next one**: a drop within 15 samples (~30 s, `PROBE_WATCH`) of a climb doubles
  the clean samples needed to climb into that rung again (up to 48). A simulation test runs a link holding 720p ~16 s for 300
  samples and asserts a handful of climbs, each further apart.
- **A RELAYED call is capped at `480p30`** (`CALL_VIDEO_RELAY_TOP_RUNG`): when the selected pair's local or remote candidate
  is `relay` (billed TURN) a ladder above the cap is brought down at once (`cause: relay`) and never climbs past it.
- **Counted, never timed**: a camera that is off sends nothing and is no evidence (both streaks break, nothing moves, the 2 s
  timer is NOT re-armed while the sender has no track); the sample read across a change is never judged.
- **`degradationPreference` is left unset, deliberately** (two controllers would move the same picture: libwebrtc's own
  adaptation inside the rung's ceiling and this ladder as the ceiling); the start line logs the value the sender carries.
- **Why the estimate alone never drops a rung**: a still scene encodes far under its ceiling, so a low estimate is the SCENE.
  Only the encoder saying it shrank for want of bandwidth, the peer reporting loss, or a round trip that says the path queues
  is evidence about the link. Each rung's need is at most the ceiling of the rung below.
- **Log** (`[Call]`): `video quality ladder starts on 480p30 (degradationPreference=unset)` once, then one line per change
  naming its evidence (`video quality up 480p30 -> 720p30 after 3 clean samples (loss=0% rtt=40ms limit=none avail=2600kbps
  sent=900kbps enc=6%)`, `video quality down ... after a severe sample, the climb into 720p30 failed - the next one needs 6
  clean samples`), then `video sender on <rung>`. Nothing per sample. WARN once per ladder when the peer sends no fresh loss
  figure for five samples (the ladder holds and cannot climb); WARN once if `getStats` fails; an ERROR and the ladder STOPS if
  the engine refuses `setParameters`; refused at the START the line is `video quality ladder not started: the sender refused
  480p30`. An early drop to `180p15` seen once on a phone, recovering in 30 s, was not reproduced; a recurrence names its own
  cause in these lines.
- **The screen** says "Votre video est envoyee en qualite reduite (connexion ou appareil sature)" under the status line while
  this side's camera is on and the ladder is at `360p15` or below (`CallService.videoSendReduced`,
  `CALL_VIDEO_REDUCED_FROM_RUNG`); it speaks of THIS side's picture only.
- E2E unchanged: the clear-header layout does not depend on the size (a VP8 key frame carries a 14-bit width and height).
- Pinned by `callVideoQuality.test.ts` (every threshold, streaks, the severe drop, the probe price, the cap) and
  `CallService.p2p.test.ts` ("the quality ladder"); the rig cannot show the DROP (it impairs at the transform, not on the wire).
  Rig rows `video`, `video-camera-late`, `video-switch`, `video-off-on` PASS (VP8, ~30 fps, 0 freezes, 0 decrypt-failed);
  `video-whole-frame`, `video-h264` are experiments; `fault-video-bare-sender` fails as it must.

**Owed, on the phones** (device-verification [VQ](../../device-checks-media-calls.md#check-vq---call-video-at-720p-and-its-quality-ladder)):
the encoder cost per rung (libvpx is software on the iPhone; whether the Mi 9T gets a hardware encoder is what `enc=` says), the
climb to 720p within ~10 s on good Wi-Fi, and the drop and return under a throttled uplink. Procedure: a desktop Chrome as the
other end (`bun tools/cross-client-harness/callpeer.mjs --browser w3 --launch --dial --video --seconds 300 --hangup`); per rung 5
minutes, the same scene, CPU of the app and the WebView renderer (`adb shell top`, `dumpsys thermalservice`, `dumpsys battery`;
on the iPhone the app's `encode_ms` and `limit=` lines plus `pymobiledevice3 developer dvt sysmon` and `diagnostics battery`);
720p is acceptable if it holds 30 fps with no `cpu` limit for 5 minutes and its temperature rise stays within a few degrees of
480p, else the start or top rung is revisited (a constant, not a redesign); the throttle is the iPhone's Network Link Conditioner
or a shaped hotspot for the Mi 9T, expecting a `video quality down` line within ~4 s and a climb of one rung per ~8 s once lifted.
