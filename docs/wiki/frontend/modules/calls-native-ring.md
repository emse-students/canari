# Calls: the native ring (PushKit, CallKit, the Android full-screen ring)

Part of the [calls module](calls.md). How a closed or locked phone rings. What happens AFTER the tap
on Answer is in [the answer from the ring](calls-answer-from-ring.md).

## The decision and its switches

The native ring ships since 1.5.2 (owner, 2026-10-30): a call rings a closed or locked phone full
screen. Five switches move in ONE commit and `callsCompiled.test.ts` asserts they agree:

| Switch | File | What it does when on |
| --- | --- | --- |
| `CALLS_NATIVE_RING_COMPILED` | `features.ts` | the fact the others mirror; the iPhone sends its PushKit token at `push/register` instead of an explicit `null` (`voipRegistrationField`) |
| `CALLS_ENABLED` | `CanariFirebaseMessagingService.kt` | a `call_ring` FCM data push raises the CallStyle ring on the `canari_calls_v3` channel instead of being dropped |
| `USE_FULL_SCREEN_INTENT` | `AndroidManifest.xml` | lets the ring open `IncomingCallActivity` over the lock screen; without it a heads-up banner only |
| `kCanariCallsEnabled` | `canari_push.mm` | installs the `PKPushRegistry` and the `CXProvider` at process start; `CanariReportIncomingCall` reports to CallKit |
| `voip` | `Info.plist` + `project.yml` `UIBackgroundModes` | the only way PushKit hands out a token; App Review checks it is used |

`audio` (background mode) and the microphone foreground service belong to `CALLS_COMPILED`, not to
this set. The 2.5.4 refusal of 2026-08-31 (a `voip` mode the reviewer could not locate) is answered by
a build that rings: review notes and video show a locked iPhone ringing on CallKit. CallKit is not
allowed on the China mainland storefront.

## The iPhone: PushKit and CallKit

- **One fact for "this phone takes VoIP pushes": a `voipToken` on its `push_token` row.** It reaches
  the server at `POST /api/mls/push/register` (`voipRegistrationField`, `mobile/voipRegistration.ts`)
  and at `POST /api/mls/push/refresh-token` from the native `PKPushRegistry` callback
  (`CanariPersistVoipToken`). The field has THREE meanings (`parseVoipTokenField`,
  `utils/voip-token.ts`): a token; an explicit `null`, sent by every iPhone binary WITHOUT the ring,
  which CLEARS the column (a phone back on a build without the ring is never sent a push it cannot
  honour); absent, which leaves it alone. APNs `410` clears it too (`ringIosVoip`).
- **Sent by APNs directly, not FCM** (FCM cannot carry `apns-push-type: voip`): `ApnsVoipService` in
  chat-delivery, HTTP/2, an ES256 provider JWT from a team-wide `.p8` auth key (no VoIP certificate),
  topic `fr.emse.canari.voip`, priority 10, `apns-expiration` = the ring's answer deadline. Five
  variables (`APNS_VOIP_KEY_P8`, `_KEY_ID`, `_TEAM_ID`, `_TOPIC`, `_SANDBOX`) are forwarded in BOTH
  compose files (`compose-wiring.test.sh` keeps them so; a variable rendered but not forwarded made
  dev log `APNS_VOIP_* is not configured` and ring nothing). `APNS_VOIP_SANDBOX` stays unset on dev
  too: a TestFlight build is signed `aps-environment production`; only an Xcode debug build needs the
  sandbox. No new entitlement: PushKit and CallKit need none.
- **Apple's hard rule: since iOS 13 EVERY VoIP push must report a CallKit call before its completion
  handler returns**, or the app is killed and repeated misses stop VoIP delivery. So the server never
  sends a push the phone would have to refuse, and the phone reports whatever arrives:

| Case | The server (never sends the push) | The phone (reports whatever arrives) |
| --- | --- | --- |
| `calls_mode` `off` (or video asked under `audio`) | `ring` refused before any fan-out (`assertCallsOpen`) | - |
| A block between caller and callee | `ring` refused (`refuseIfBlocked`) | - |
| The callee refused calls here, or the conversation is at `none` with no choice made | not in the fan-out (`membersWhoTakeCalls`, `callsAllowedFor`) | - |
| The ring ended (answered, cancelled, ended) | withheld: `ring-end` writes `call:room:<id>:ring_ended`, read before each device (`liveRingDeadline`) | a push that crossed it rings until `call_ring_end` or the deadline |
| The answer window closed | withheld (`answer_by` in the past) | a push held by APNs and delivered late: reported and ENDED at once (`ringUntil` past) |
| A binary without the ring | no token (cleared by its explicit `null`) | - |
| The APNs key missing | the device is NOT rung, ERROR once per fan-out, no FCM alert in its place | - |
| A malformed or unknown payload | - | reported and ended at once |

- **The phone's half is `CanariReportVoipCall`** (`canari_push.mm`): synchronous on the registry's
  main queue, before `completion()`. A call already rung by the FCM `call_ring` is reported again
  under the same UUID (CallKit refuses the duplicate, which still honours the contract). A call not to
  ring (deadline passed, app in the foreground) is ended inside the report's completion.
- **An open iPhone rings once.** A VoIP push reaching an app in the foreground whose page holds the
  gateway socket is reported to CallKit and ended at once (the in-app overlay already rings). An app in
  front at the PIN gate holds no socket and rings on CallKit
  ([PIN gate](calls-answer-from-ring.md#an-open-app-at-the-pin-gate-rings-on-callkit)).
- **The name is never in the push** (decision 6). The VoIP payload is `{type, groupId, callId,
  callerId, hasVideo, ringUntil}` (`voipRingPayload`, `call-ring-payload.ts`, key set pinned by a test):
  ids and the server's deadline. The phone writes the caller from ITS copy of names
  (`display_names.json`, `CanariCallerDisplayName`) and shows "Appel Canari" / "Canari call"
  (`notif.call.unknown_caller`) for a caller it never named. Android's `call_ring` data is ids only too,
  named the same way (`knownCallerName`). CallKit cannot show a third-party photo: name only.
- **Media kind.** `voipRingPayload` carries `hasVideo` as the string `'true'`/`'false'`;
  `CanariReportVoipCall` sets `CXCallUpdate.hasVideo` and the answer writes it into the pending accept,
  so a video call announced as video is answered with a camera. A build with the native ring also carries
  video (`callsCompiled.test.ts` asserts `CALLS_NATIVE_RING_COMPILED` implies `CALLS_VIDEO_ENABLED`).
  The server is a second guard: `assertCallsOpen` refuses a video ring unless `calls_mode =
  audio_video` BEFORE any push (code `CALLS_VIDEO_DISABLED`). An iPhone build predating the key reads
  only the keys it knew and rings as audio; no shim.
- **The silent switch.** The in-app incoming ring obeys the iPhone's silent switch deliberately (owner,
  2026-11-04): the page's audio session is `ambient` while a call rings in
  ([sounds](../sounds.md#the-silent-switch-and-the-ringer-who-owns-the-category-owner-2026-11-04)),
  exactly as CallKit's ring is; answering holds `play-and-record` before `getUserMedia` asks.
- **The ring ends** at the earliest of: the server's answer deadline (`ringUntil`, capped at the native
  60 s); `call_ring_end` (FCM, `content-available`, priority 5, `CanariHandleBackgroundFrame`); the MLS
  `call_hangup` once the app runs; the user's decline (local only). Apple throttles priority-5 pushes, so
  a cancelled call MAY ring on a closed iPhone until its deadline (read better than that on the bench:
  the cancel ended the ring within a second). If it is bad, the remedy is a `PushSecret`-authenticated
  ring-state read by the ringing call, never a VoIP push for the end (each one would have to report a
  new call).
- **The audio hand-off.** CallKit's answer cannot start audio (the MLS keys are behind the app PIN in
  the web view): it writes `pending_call_accept.json`, opens the conversation link (navigation only),
  and the user unlocks and opens Canari. On `didBecomeActive` the CallKit call is ended
  (`AnsweredElsewhere`), so WebKit owns the audio session from then on and the `audio` background mode
  keeps the call alive when the phone locks again. Accepted cost: the caller hears ringing until the
  callee has unlocked, inside the 60 s window.

## Android

- **The full-screen intent opens a SCREEN, never the answer.** Android launches it by itself on a
  locked or idle phone, so it is `IncomingCallActivity` (photo and name over the lock screen, Decline
  and Answer). Answer asks the keyguard to go first (`requestDismissKeyguard`), then sends the
  notification's own answer intent with a background-start mode (`ALLOW_IF_VISIBLE` on API 36+,
  `ALLOWED` on 34-35; without it Android 14+ may block the launch).
- **The screen never outlives its ring**: it closes with it (`cancelIncomingCallNotification` ->
  `finishFor`, `retireTakenOverNotifications` on resume); a launch landing after the ring ended asks
  `isRinging` and closes at once; it bounds itself by the ring window (`CALL_RING_TIMEOUT_MS`). A
  second call while it shows (`singleTop`) replaces it through `onNewIntent`, unless that call no
  longer rings. On Android 14+ the ring logs `canUseFullScreenIntent()`.
- **The ring is the server's `call_ring` alone.** The decrypted MLS `call_invite` branches (Android
  and iOS) are deleted and log the drop; so is the notification extension's ringing banner for an
  invite pushed as an alert (delivered blank, as a control event is).
- **The photo** is on the ring notification (the `Person` icon and large icon) only when ALREADY in the
  24 h file cache every message notification fills, and on the call screen for a NAMED caller. **THE
  RING IS POSTED ONCE** (`RingPhoto`): re-posting the same notification id to draw the photo made
  Android's `RingtonePlayer` stop the looping sound it had just started (a phone that rang under a
  second, silent for the other 59). A photo not yet on the phone is fetched after the post, for the NEXT
  call, never re-posted.
- **Play Console**: Android 14+ grants `USE_FULL_SCREEN_INTENT` by default only to calling and alarm
  apps; the App content declaration must say "calling", else the ring degrades to a heads-up banner (the
  log line says so).
- The ring's own look and sounds are in [the call screen](calls-screen-and-sounds.md).

## Open

- `didInvalidatePushToken` tells the server nothing (the next APNs `410` clears the token); a
  `refresh-token` accepting `null` would close it.
- The iPhone foreground ring flashes a CallKit banner over the in-app ring because the server still
  sends the VoIP push ([P3](../../backlog.d/group-calls-roster-resume-and-ios-ring.md#p3---ios-a-foreground-ring-flashes-the-callkit-banner-over-the-in-app-ring-because-the-server-still-sends-the-voip-push)).
- Keeping the CallKit call for the whole call (green pill, system in-call screen) means handing
  CallKit's `didActivateAudioSession` to WebKit, unmeasured: a later lot.
- The production APNs key had never signed a VoIP push when this was written: the first reading on
  production proves it.
- The Objective-C is verified by compiling and by the text test `nativeRingVoip.test.ts`; the Kotlin by
  `:app:compileArm64DebugKotlin` and the merged manifest.

## How to verify

Bench rows (calls-revival-plan K6/K7/K8): app KILLED and phone unlocked rings with name (and photo on
Android); phone LOCKED rings full screen and Answer asks the unlock before joining; the caller's cancel
removes the screen; a screen locked mid-call keeps the audio. Specs: `callsCompiled.test.ts`,
`nativeRingVoip.test.ts`, `nativeRingPostedOnce.test.ts`, `incomingCallScreen.test.ts`,
`calls.service.spec.ts`, `call-ring-payload` key-set test.
