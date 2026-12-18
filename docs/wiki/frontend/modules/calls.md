# Calls module

**Routes**: `src/routes/calls/` (if standalone)  
**Components**: `src/lib/components/calls/`, `src/lib/composables/useCallSession.svelte.ts`  
**Service**: `src/lib/services/CallService.ts`

> **STATE, 2026-10-31: IN-APP 1:1 AUDIO IS LIVE IN PRODUCTION; 1:1 VIDEO AND THE NATIVE RING RIDE
> 1.5.2 AND NO STABLE CARRIES THEM YET.**
>
> - **In-app audio, peer to peer: on.** `CALLS_COMPILED = true` (`frontend/src/lib/features.ts`)
>   since the flip PR (#2299, 2026-10-23); the first stable carrying it is `v1.5.0`. Production
>   runs `1.5.1` with the server's `calls_mode = audio` (owner, 2026-10-31) and has carried real
>   calls. [The flip](#turning-calls-on-in-production---audio-11-only-owner-2026-10-21).
> - **The server stays the kill switch.** `platform_config.calls_mode` is `off`, `audio` or
>   `audio_video`; clients hide every call control when it says `off`
>   ([B12](#the-servers-kill-switch-and-the-metered-turn-budget-b12-b7-2026-10-21)).
>   A dev build shows calls whatever the server says (`CALLS_ENABLED` also holds on `development`).
> - **Video: compiled, shut.** `CALLS_VIDEO_ENABLED = CALLS_ENABLED` since #2711 (first in
>   `v1.5.2-alpha.1`); production stays audio-only until `audio_video` is set, after its readings
>   pass - [turning video on](#turning-video-on-in-production---11-video-in-152-owner-2026-10-30).
> - **The native ring: compiled for 1.5.2, in no stable.** All five switches moved in ONE commit
>   (#2727, 2026-10-30; `CALLS_NATIVE_RING_COMPILED = true`; `callsCompiled.test.ts` asserts they
>   agree), so a closed or locked phone rings full screen once 1.5.2 ships -
>   [the native ring ships in 1.5.2](#the-native-ring-ships-in-152-owner-2026-10-30).
>
> **HISTORY - THE WHOLE SURFACE WAS HELD OFF FROM 0.14.15 TO 1.4.x** (`CALLS_ENABLED = false`). The
> code below the banner was kept, not deleted. The reason was that none of it had run: no CALL row
> of the campaign board had been executed, the SFU had never had a peer connection opened against
> it, and no iPhone had registered a PushKit token, so no CallKit ring was deliverable. App Review
> refused the `voip` background mode under guideline 2.5.4 on 2026-08-31 for a VoIP service it
> could not locate - correctly, on the build it tested. The plan that brought calls back is
> [calls-revival-plan](calls-revival-plan.md) (2026-10-15); the sections below hold each decision.
>
> **Three findings of that period still bind the code:**
>
> 1. **A silent push frame carries no `senderName` or `groupName` (2026-09-22).** Both are
>    unbounded user text, the payload is cleartext to FCM and to APNs, and nothing read them there.
>    A `call_invite` is a silent frame, so a call banner takes the name from the device's own
>    store or from an alert push - **never by restoring the fields**, which would put every
>    student's name back in front of Google on every read receipt.
>    ([push-payload](../../../../apps/chat-delivery-service/src/services/push-payload.ts),
>    [chat-delivery](../../services/chat-delivery.md#transport---single-gateway-fcm))
> 2. **A conversation at `none` sends every frame silent, a call invite included (2026-10-14).**
>    At `none` it arrives silent and will NOT ring; at `mentions` it still rings, because both
>    native handlers branch on `call_invite` BEFORE the level gate. **DECIDED 2026-10-18: a ring
>    obeys the conversation's own CALL PERMISSION, not the level** - see
>    [the call permission](#the-call-permission---its-own-setting-per-conversation-decided-2026-10-18).
>    ([chat-delivery](../../services/chat-delivery.md#a-conversations-notification-level---the-server-applies-none-and-counts-at-mentions-the-device-decides-the-banner))
> 3. **The network blocker was removed by DESIGN, not by an outbound rule (measured 2026-10-15).**
>    The School border drops the host's outbound UDP, and the SFU's TURN client (webrtc-rs 0.17)
>    speaks only UDP 3478 to Cloudflare TURN, so the SFU path can never connect from production
>    ([sections 1 and 8, row 1c](../../infrastructure/realtime-media-feasibility.md)). 1:1 calls
>    are peer to peer between the CLIENTS, the phones reach Cloudflare TURN from their own
>    networks, and the host only carries signalling on 443
>    ([Lot 1](#lot-1-2026-10-17---11-audio-peer-to-peer-dev-builds-only)). No outbound rule was
>    ever granted; the minimal ask (ONE outbound rule) stays unmet and only a future SFU call
>    (group calls) would need it.

## Turning calls on in production - audio 1:1 only (owner, 2026-10-21)

**The decision.** The first public build with calls enabled in production is **AUDIO 1:1 ONLY**,
with the call kept alive in the background on Android and on the iPhone; video follows later.
The flip PR (2026-10-22) compiled in-app audio calls in (an invite, the per-conversation permission control and the sibling-status request also honour `calls_mode` client-side through `callsAvailable(serverCallsMode())`) (`CALLS_COMPILED = true`); what keeps production shut is the server's `calls_mode` (`off` at deploy), and the flip is merged and shipped only when every blocker below is lifted. This section is
the only copy of the blocker list and of the order; [revival plan](calls-revival-plan.md) keeps the
2026-10-15 design and the test matrix (section 7). The readings still owed are the last column of
the table below. Investigated 2026-10-21 against `main` at `1.3.1-alpha.5`.

**The owner's answers, 2026-10-21** - not to be re-opened:

| # | Question | Answer |
| --- | --- | --- |
| Q1 | Does the first release ring an app that is closed or in the background (CallKit / PushKit on the iPhone, the full-screen `call_ring` on Android)? | **No.** The native ring comes later. A call rings an app that is OPEN; it is then KEPT in the background (B8, B9) |
| Q2 | A server-side kill switch (WP-C13, one data migration on `platform_config`) before the flip? | **Yes** - a hard pre-flip blocker (B12) |
| Q3 | `minClientVersion` raised to the first calls stable once both stores serve it? | **Yes** |
| Q4 | The iPhone `audio` mode is app-wide: may reels and voice messages keep playing with the screen locked? | **Accepted** |
| Q5 | The privacy-policy and register wording of #2013 | **Settled 2026-10-24: merged (#2183), no human review owed** |
| Q6 | An audio rate for `CALL_RELAY_KBPS_PER_DEVICE` on production as a stopgap? | **No.** B7 is fixed first; the production budget variable is left as it is |

### The blockers, each with its evidence

`built` = merged on `main` or in the PR named; `draft` = an open draft PR; `read` = observed on
hardware; `owed` = not done. A blocker closes only when its last column is true.

| # | Blocker | State (2026-10-21) | Closed by |
| --- | --- | --- | --- |
| B0 | **No video in production.** `CALLS_VIDEO_ENABLED` was `CALLS_ENABLED`, so the flip would have shipped it; and the flag only hid the buttons - an invite with `hasVideo: true` (a modified client, or a later build) made `acceptCall` open the camera with no control on screen to close it | **built in #2171**: `CALLS_VIDEO_ENABLED = deployEnvironment() === 'development'` (`features.test.ts`), and `CallService` holds it at every boundary - the invite rings as audio (`incomingHasVideo`), `startCall` and `acceptCall` never ask for video, `cameraOn` (every camera open) refuses, and a peer's video m-line is answered `recvonly`, decrypted (so the E2E path check still judges it) and never shown. `inactive` would be possible (either side may renegotiate after the first remote description) and would spare the peer's video bandwidth and CPU; it is not taken because the path check's treatment of a negotiated m-line carrying nothing is unmeasured on a phone, and until video ships only a modified client sends one - when video ships, the floor rises past the audio-only stable or `inactive` is built. Pinned by `CallService.p2p.test.ts` ("an audio-only build", and "judges the peer's HIDDEN video": frames -> conclusive, packets with no frame -> ended) | code done; **owed on a phone**: that a receiver transform whose track has NO SINK is still fed frames (unproven on WebKit) - CALL-L1 row 13, no false `CallE2eBypassedError` on the iPhone and the Mi 9T |
| B1 | The scope of the native ring | **decided** (Q1): not in the first release | B2' |
| B2 | The native ring: WP-C5 (Android: names from the phone's local copy, out of the `call_ring` payload; `canUseFullScreenIntent`; decision 7 natively) and WP-C6 (iOS: no PushKit token was ever registered; every VoIP push must report a CallKit call; the answer with MLS behind the PIN). **Also to gate in the SAME commit as the native-ring switches**: both rings still ANNOUNCE a video call for a `hasVideo` invite (Android `CanariFirebaseMessagingService.kt` `setIsVideo` / `notif_incoming_video_call`, iOS `canari_push.mm` CallKit `update.hasVideo`) - on an audio-only build they must announce audio (since 2026-11-02 both rings carry the media kind and the build rule is asserted: see "A VoIP ring carries the call's media kind" below) | **later - not the first release**; **Latent for this work package:** once `kCanariCallsEnabled` flips, tapping the generic FCM alert while the app is not in the foreground goes through `CanariHandleFcmData` (`canari_push.mm`, the `call_ring` branch) and raises a CallKit ring with EMPTY names - gate that branch then; the iPhone half (WP-C6) is designed and partly built behind the switch, [below](#the-native-ring-on-the-iphone---pushkit-and-callkit-wp-c6-owner-2026-10-22) | its own chantier, with video or after |
| B2' | **Two facts instead of one**: `CALLS_COMPILED` for in-app calls and background continuation (`audio`, the microphone foreground service, the microphone purpose strings), a second constant for the native ring (`voip`, `kCanariCallsEnabled`, Kotlin `CALLS_ENABLED`, `USE_FULL_SCREEN_INTENT`), each set asserted by `callsCompiled.test.ts`. **And the iOS FCM ALERT**: no iPhone has a `voipToken`, so `CallsService.ringViaFcm` would send EVERY iPhone callee a visible alert titled with the caller's name in clear (against decision 6), opening an app that may not answer in time - removed, or decided. That branch IS reachable in the first release (unlike the native ring), and its body says "Appel entrant" whatever `hasVideo` is - if kept, it must never announce video | **built in the flip PR (2026-10-22)**: the two facts exist (`CALLS_NATIVE_RING_COMPILED`); the iPhone FCM alert is GENERIC - title "Canari", body "Appel entrant" / "Incoming call" from `push_token.locale` (`incomingCallAlertBody`), and the caller and conversation names are removed from the iOS data and APNs keys too (FCM merges `data` into the payload); pinned in `calls.service.spec.ts`. The iPhone's notification extension has a `call_ring` case that KEEPS the server's wording and only files it (thread, deep link without `acceptCall`, `canariCallId`, time-sensitive) - without it the type fell to the MLS ladder and the alert was overwritten; the APNs request carries `apns-expiration` (+60 s, which only bounds APNs STORE-AND-FORWARD for a phone that was off - a delivered banner stays until removed) and `apns-collapse-id` (the callId); `call_ring_end` removes the delivered banner by `canariCallId` (best effort) and so does app activation (the banner's `deepLink` is a chat link, cleared with the message banners). Android keeps its names | a draft |
| B3 | **The review of #1997, crypto half**: one key per direction + AAD on every frame, the key-mismatch toast (F5) | **built (#2176)**: #2013 ported onto `main` (per-direction keys, AAD on every frame, the mismatch notice), adversarially reviewed | CALL-L1 rows 1-4 re-read on it |
| B4 | **The `fp=` log line printed 4 bytes of the call key** | **built (#2176)**: a SHA-256 fingerprint per direction (`send_fp`/`recv_fp`, `utils/callKeys.ts`), first in #2171 | done |
| B5 | **F4 - say who sees what**: each party learns the other's IP, only after the callee answers; Cloudflare sees every ANSWERED call (IPs, time) and its TURN relays some (IPs, time, volume, never audio). Into `compliance/register-of-processing.md` and `/legal/privacy`, together | register rows C21 + TURN processor in #2176; the `/legal/privacy` paragraphs merged in #2183 | **DONE: no human review of the wording is owed (owner, 2026-10-24)**; it is published with the next stable |
| B6 | **A call report** (`[CALL_REPORT]`, WP-C2): without it a failing production call is found by hand, and B7 cannot tell relayed from direct | **built (#2176)**: #2011 ported onto `main` | one reading from a phone's exported log |
| B7 | **The TURN budget counts every call as relayed at 3000 kbps per device** (`accumulateTurnUsage`): 950 GB is ~700 device-hours, ~350 call-hours a month, after which `ice-servers` answers 503 to EVERY call. Only `relayed=yes` costs in P2P, and CALL-PATH-LINE (P3) showed `relayed=` can be wrong | **being built** (another agent); the production variable stays alone (Q6) | relayed calls only, at what they cost |
| B8 | **Background, Android (WP-C-BG-A)** | **built** (#2162, in `1.3.1-alpha.5`); the declaration is in `src/main/AndroidManifest.xml` since the flip PR (2026-10-22); Play FGS declaration FILLED by the owner 2026-10-21; **twelve readings owed** on the Mi 9T ([below](#wp-c-bg-a---the-android-ongoing-call-service-2026-10-20)) | the readings |
| B9 | **Background, iPhone (WP-C-BG-I)**: the `audio` mode, in the committed plist since the flip PR (2026-10-22) | **built** (#2164, in `1.3.1-alpha.5`); the failure was read before the fix; **after-fix reading owed** (CALL-L1 row 12); the app-wide side effect ACCEPTED (Q4) | row 12 `PASS` |
| B10 | **The hardware readings of the audio path**: CALL-L1 rows 0-12 on the current build; the Tier B audio cells (K1, K9, K12 on Mi 9T / iPhone / desktop; K6 both phones) of [the matrix](calls-revival-plan.md#7-the-test-matrix) | **partly read**: audio clean both ways and both transforms fed on `1.3.1-alpha.4` (#2161); forced TURN relay over UDP, TCP and TLS 443 clean on all three engines (#2165, readings PR open on 2026-10-21); row 8 `PASS` on alpha.2. **Owed**: row 0, rows 9-12 on the build carrying their fixes, cellular and campus Wi-Fi (no SIM on the bench), CALL-WS-V6's fix (#2167) on an IPv6-broken Wi-Fi | the board rows `PASS`, never `PASS-DIRTY` |
| B11 | **Two P2 defects met on the bench**: CALL-PAIR-STALL and CALL-LATE-RING ([backlog](../../device-readings-1-10-1-mi9t-final.md)) | **owed**: the dev `call-service` log of that minute and the iPhone's exported log, before any cause is named | diagnosis, then a fix or a refutation |
| B12 | **A kill that is not two store releases** (WP-C13, `platform_config.calls_mode` = `off/testers/on`, enforced at `initiate`/`ring`/`room-token`) | **decided yes (Q2), a HARD PRE-FLIP BLOCKER; being built** (another agent) | merged and its `off` read refusing a ring, before the first alpha with the flip |
| B13 | **The production server preflight** (read-only, below) | **checklist written** (P1-P10, each with its command, 2026-10-21); **owed**: running it after #2180 deploys production, P7 and P8 (c) in the review window | every line of the preflight read |
| B15 | **An unanswered call was written as a call with a duration** (CALL-WEB-4..7, `1.4.1-alpha.6`, 2026-10-26): cancelled, declined, unreachable and busy calls all read "lasted less than a minute". Two writers disagreed about the same call (`recordCallMissed` and `recordCallEnded`) | **built (draft PR, 2026-10-27)**: ONE writer, `recordCallEnded(ctx, groupId, callId, outcome?, starterId?)` in `utils/chat/callSystemMessages.ts`; `recordCallMissed` is deleted. The outcome is TYPED (`CallEndReason`: `cancelled` / `declined` / `not-answered` / `busy`, absent = answered), sent on the hangup as proto `CallMsg.end_reason`, stored in the row as `callEvent.outcome`, never read from text. See [the call record](#the-call-record-one-writer-a-typed-reason-2026-10-27) | read on the web rows (CALL-WEB-4..7), then the blocker closes |
| B16 | **A busy callee left the second caller ringing for 60 s** (CALL-WEB-7) | **built (draft PR, 2026-10-27)**: a busy device answers the invite with a typed `CallMsg.busy` frame (never a hangup); the caller's device ends its ring at once, toasts `call_busy`, sends a hangup carrying reason `busy` (stops the callee's other devices and the server ring) and writes `busy`. See [the call record](#the-call-record-one-writer-a-typed-reason-2026-10-27) | read on CALL-WEB-7 |
| B14 | **The store answers** (below): Apple review notes + demo accounts + video, privacy labels; Play Data safety | **drafted** (the microphone string, the review notes, the privacy candidates, 2026-10-21); **owed**: the owner's answers to the privacy table, the demo pair, the video (Play FGS declaration: DONE 2026-10-21) | WP-C9 |

### The call record: one writer, a typed reason (2026-10-27)

B15 and B16, built together because the busy answer is one of the reasons.

- **The writer is `recordCallEnded`**, and nothing else writes a call's final row. It is idempotent
  per callId and final (`callEvent.endedAt`, never the text, guards a duplicate). `recordCallStarted`
  only makes the ringing row, and gives way to an end that won the race.
- **The reason is a type, sent by the side that knows.** Hangup carries `end_reason`: `cancelled`
  (the caller hung up a ring), `declined` (the callee refused it), `not-answered` (the ring window
  closed; also a call lost after its invite), `busy`, and since 2026-11-22 `not-connected` (a 1:1
  call answered whose media never connected, [below](#a-call-that-never-connected-is-said-and-written-so-2026-11-22)).
  No reason = a call whose media connected (duration) or a hangup of a build from before the field;
  a build older than `not-connected` reads that value as no reason, as it read the call before.
- **Two call sites, disjoint by origin.** A fact that arrives from ANOTHER party (an MLS hangup, an
  invite) is written by `handleCallSignalForChat`; a fact this device caused (it hung up, declined,
  its ring timer closed, a busy answer arrived) is written through `CallChatNotifier.onCallEnded`.
  `endCall(notify, reason, remoteOrigin, failed)` skips the notifier when the MLS hangup is the other
  party's - except on a device that was in the 1:1 call, which writes its own fact (below).
- **Answered means the callee reached the room; a call means its media connected.** A caller in
  `calling` whose `peerArrived` is set (`PeerReady`) has an ANSWERED call. If its media never
  connected (`connectedAt` null, 1:1 only), the call did not happen and is `not-connected` - never a
  duration (until 2026-11-22 it was written as answered, "lasted less than a minute"). A device that
  was IN the 1:1 call writes its record itself, from its own `connectedAt`, on every end path - the
  other party's MLS hangup included - so the relay's `PeerLeft` and that hangup give the same record
  in either order ([below](#a-call-that-never-connected-is-said-and-written-so-2026-11-22)). A failure after the invite left (`failCall`, a
  refused resume, a failed setup) is `not-answered` when nobody arrived, and ALWAYS sends the
  hangup now, so the other party's row is finalized.
- **Reading by side.** The caller reads its own sentence (`chat_system_call_cancelled`,
  `_not_answered`, `_declined`, `_busy`); the callee reads "missed call" for cancelled, not answered
  and busy, and "declined" for a ring it refused. A device with no started row for a call (it never
  rang: busy, offline during the ring) gets its missed call from the hangup, created when the
  sender is another account and the reason is not `declined`. A call that failed before its invite
  left (initiate refused, no ICE servers, no microphone) has no outcome, so no row is written for
  it. Rows are written with `soleWriter` so a bulk ingest never buffers them away from their end.
- **BUSY end to end.** Busy means "this device is in a call". It is answered ONLY for an admitted
  invite (permission, ring window, no block), after those checks, with `mkCallBusy` (proto
  `CallMsg.busy = 11`, ephemeral like every call frame). Never from the ended summary, never for the
  invite of the call it is already in. GLARE (both sides calling each other in one conversation):
  the LOWER callId wins and sends no busy; the higher one drops its own call (`cancelled`) and
  rings the winner. The caller acts on a busy answer only for its own callId, while `calling`, with
  nobody arrived, from another account. The native classifier lists the payload as control that ends
  nothing (`proto_fields.rs`, pinned).
- **An invite during the 1.5 s ended summary RINGS**: the summary and its timer are cleared first
  (the timer is a field, cleared by `cleanup`, so it cannot cut a later call's summary short). A
  `calling` call with no id yet (`startCall` sets the state before the server gives the id) has rung
  nobody and loses any glare in its conversation.
- **Glare noise, accepted**: the loser's `cancelled` hangup reaches the winner, whose writer files a
  missed call from the loser. **Compat, dev only**: a client built before `busy` reads a busy frame
  as an invite and logs a false "carries no ring window" WARN; calls are dev builds only, so no
  user sees it.
- **Not decided, recorded**: a callee with a second, idle device stops that device's ring too.
  The ended-summary overlay of a busy caller shows the generic ended screen (the toast and the
  record carry the message). The row text is baked per side at write time; rendering from
  `callEvent.outcome` / `starterId` instead is a P3 in the [backlog](../../backlog.md).
- Tests: `callSystemMessages.outcome.test.ts` (writer, sides, races, signal path),
  `codec.call.test.ts`, and the busy / reason describes of `CallService.p2p.test.ts`.

**A call row is drawn from its typed outcome (2026-12-13).** `MessageBubble` words a row that carries `callEvent.outcome` through `callRecordDisplayText` (`envelope.ts`) in the ACTIVE locale, so a language switch re-words it; a missed call names its starter through the same display-name resolver as a notice. The text baked at write time stays the fallback for an answered call (its duration is not stored), a row written before `outcome` existed, and a missed call whose starter's name is not known yet. Tests: `MessageBubble.callOutcome.svelte.test.ts`.

### The order

1. ~~The owner's answers~~ - taken 2026-10-21 (above), except the wording of Q5, which comes later.
2. **Code, every piece dev-only, none flips anything** - each its own draft PR: B3 + B5 (the port of
   #2013), B6 (the port of #2011), B7, B12, B2'. B0 and B4 are #2171.
3. **Pre-releases and readings**: each piece reaches the bench through an ordinary `vX.Y.Z-alpha.N`
   (dev + testers); B8, B9, B10, B11 are read there. **The App Review video and the Play video are
   recorded FROM these runs**, never staged afterwards (revival plan section 8).
4. **The production preflight** (B13), read-only, from a signed-in production session and the host.
5. **THE FLIP, ONE COMMIT, ONE PR** - BUILT (owner, 2026-10-22: calls reach production fast), as a draft pull request off `main`; the table below is what it moved. It merges only when the blockers above say so, and the server's `calls_mode` stays `off` at deploy. (Draft #2039 is the 2026-10-18 rehearsal of a flip WITH the
   ring: rebuild it on `main` after B2', do not rebase it). With Q1 = no, it moves:

   | Moves | File | Asserted by |
   | --- | --- | --- |
   | `CALLS_COMPILED = true` | `frontend/src/lib/features.ts` | `features.test.ts` |
   | `audio` in `UIBackgroundModes` | `canari_iOS/Info.plist` | `callsCompiled.test.ts` |
   | the microphone purpose string names calls | `Info.plist`, `fr.lproj` and `en.lproj` `InfoPlist.strings` | `callsCompiled.test.ts` |
   | the microphone foreground service moves from `src/calls/` into `src/main/AndroidManifest.xml`, and `build.gradle.kts` stops merging it on `VITE_DEPLOY_ENVIRONMENT` | Android | `androidCallServiceManifest.test.ts`, `android.yml`'s built-manifest step |
   | `ios.yml`'s pre-release `audio` patch is deleted with its two cases in `callsCompiled.test.ts` (dead code once the committed plist carries `audio`) | `.github/workflows/ios.yml` | `callsCompiled.test.ts` |
   | **does NOT move**: the native ring's four (`voip`, `kCanariCallsEnabled`, Kotlin `CALLS_ENABLED`, `USE_FULL_SCREEN_INTENT`) under their own constant (B2'), and `CALLS_VIDEO_ENABLED` | | `callsCompiled.test.ts`, `features.test.ts` |

6. **`vX.Y.Z-alpha.1` with the flip** -> dev and the store testers, `calls_mode` at `testers` (as
   #2180 builds it there is no `testers` value: pre-releases talk to dev, whose own row is open). Tier B
   audio cells re-read on it, the review build's notes and video checked. **Beta App Review**: an
   external TestFlight group reviews the declared modes; keep the flip to internal testers or have
   the notes ready ([mobile](../mobile.md#where-the-submission-stands-and-what-each-half-is-waiting-on)).
7. **The stable** `vX.Y.Z` (it ships the alpha above) -> production web, Play, the App Store; then
   `calls_mode` `on` (`audio` as #2180 builds it; a production change, so the owner's action at
   `/admin/platform`). **Opened as soon as production deploys, NOT after
   the stores publish**: the App Review build talks to PRODUCTION, so a reviewer who meets `off`
   finds a declared `audio` mode whose feature refuses - the 2.5.4 refusal of 2026-08-31 again
   ([B14](#the-store-answers-b14)). Production web deploys only once both store jobs are green, so
   by then the submission is in; before that moment no production client has calls compiled, which
   is why the mode may open then without exposing anything.
8. **After both stores serve it**: `minClientVersion` raised to it (Q3); the first week's `[ring]`,
   `session end` and TURN usage read on production.

### The production server preflight (B13) - what must be checked, read-only

Production HAS Cloudflare TURN and has never used it: the `canari-calls` key carried 0 bytes in the
30 days to 2026-10-16 ([revival plan](calls-revival-plan.md#14-probes-of-2026-10-16-clients), Q4).

- **The secrets reach the container**: the production deploy log of `chat-delivery-service` raises no
  "not set" warning for `CLOUDFLARE_CALLS_API_TOKEN` / `CLOUDFLARE_TURN_KEY_ID`
  (`env-manifest.tsv`: `warn`), and `CALL_ROOM_SECRET` is set (`required`).
- **The key answers**: from a signed-in production session, `GET /api/calls/ice-servers` answers 200
  with `turn:` URLs over udp, tcp and `turns:` 443 (the endpoint is not behind the client switch), and
  the key id it uses is the `canari-calls` key of the Cloudflare account.
- **The budget**: B7's meter in the deployed image and readable with the production token (P6
  below; the Redis estimate it replaces goes with #2180); the production budget variables are not
  touched (Q6).
- **The kill switch**: `calls_mode` reads `off` on production before the stable deploys (B12).
- **The relay**: `call-service` runs on production with the p2p mode (the image of the release), and
  `wss://canari.emse.fr/api/call` upgrades through the host nginx. **The production path differs
  from dev's**, so CALL-L1 row 0 (an idle call's keepalive Pong across the public path, no
  `held dead`) read on dev does not answer for production: it is read once on the production path,
  from a local build carrying the flip pointed at production, or as the first reading after the
  stable deploys and before `calls_mode` goes `on`.
- **Push**: Firebase is initialised on production (the `call_ring_end` and missed-call paths). The
  APNs VoIP key is NOT needed for the first release (Q1).
- **No UDP from the host is needed**: 1:1 is peer to peer, the host carries signalling only
  ([realtime-media-feasibility](../../infrastructure/realtime-media-feasibility.md#8-what-works-with-no-port-opened-by-the-dsi-measured-2026-10-16)).
  Nothing is asked of the DSI.

#### The checklist, with the command that reads each line (2026-10-21)

Every line below READS; none writes production. It is run once, after the release carrying B7 and
B12 (#2180, open on 2026-10-21) has deployed production and before the flip's stable is tagged; its
outcome is a row of the [readings](../../device-readings-2026-10.md) pages, each line `PASS` or the
defect it found. **The host's address, its SSH alias, the database and Redis credentials and the
Cloudflare account and token values are in the private operations notes**, never here: the commands
use `<prod-host>` and read every secret from the environment of the machine that runs them, never
from an argument. Host commands are Docker reads, free under the shared-host rule (CLAUDE.md).

**One thing #2180 changes for this list: with `calls_mode = off` (production's default),
`ice-servers` refuses (403 `CALLS_DISABLED`) and the `[TURN-METER]` report is silent.** So the two
Cloudflare lines (P5, P6) are read straight from Cloudflare while the switch is closed, and the
end-to-end `ice-servers` line (P7) is read in the review window, once the mode is opened (the order,
step 7).

| # | What must be true | How it is read (read-only) | `PASS` when |
| --- | --- | --- | --- |
| P1 | Migration 014 (core-service, `014_platform_config_calls_mode.sql`, #2180) is applied and the switch reads `off` | `PROD_PG=$(docker ps --filter label=com.docker.compose.project=canari-prod --filter label=com.docker.compose.service=postgres --format '{{.Names}}')`, then `docker exec "$PROD_PG" sh -c 'psql -At -U "$POSTGRES_USER" -d auth_db -c "SELECT filename, applied_at FROM schema_migrations WHERE filename LIKE '"'"'%014_platform_config_calls_mode.sql'"'"'; SELECT calls_mode, min_client_version FROM platform_config WHERE id = 1; SELECT conname FROM pg_constraint WHERE conname = '"'"'CHK_platform_config_calls_mode'"'"';"'` | one ledger row; `off`; the constraint present. A missing row 1 is a defect, not an `off` (`utils/calls-mode.ts` logs it at error) |
| P2 | The switch as clients see it, and the version floor | `curl -s https://canari.emse.fr/api/version` (public, no session) | `calls.mode` is `off`; `version` is the deployed stable; `minClientVersion` is the floor of today - raised only AFTER both stores serve the calls stable (Q3, step 8), so a raise before that is a finding |
| P3 | Every calls secret reached the containers | the production deploy job of that release: `gh run view <run-id> --log \| grep 'is not set'` (`render-env.sh` prints `::warning::<KEY> is not set - <note>` for a `warn` key, `env-manifest.tsv`) | no line for `CLOUDFLARE_CALLS_API_TOKEN`, `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_TURN_ANALYTICS_TOKEN`, `FIREBASE_SERVICE_ACCOUNT_JSON`. `CALL_ROOM_SECRET` and `JWT_SECRET` are `required`: a deploy without them fails, so a green deploy proves them. Names only, never `docker exec ... env` with values printed |
| P4 | `call-service` runs the release's image and is healthy | `docker ps --filter label=com.docker.compose.project=canari-prod --filter label=com.docker.compose.service=call-service --format '{{.Image}} {{.Status}}'` (the compose healthcheck is `curl -f localhost:3004/api/health`, not reachable from outside) | the image tag is the deployed stable; `Up ... (healthy)`; `docker logs --since 24h <that container> 2>&1 \| grep -c ERROR` explained line by line, never skipped |
| P5 | The TURN key mints credentials (Cloudflare Realtime) | from the workstation, `POST https://rtc.live.cloudflare.com/v1/turn/keys/$CLOUDFLARE_TURN_KEY_ID/credentials/generate-ice-servers` with `Authorization: Bearer $CLOUDFLARE_CALLS_API_TOKEN` and `{"ttl": 60}` - the call `calls.service.ts` makes. **The one line that is not a pure read**: it mints a 60 s credential nobody uses, which relays nothing and costs nothing | 201 with `turn:` URLs over UDP 3478, TCP and `turns:` 443; the key id is the `canari-calls` key named in the private notes |
| P6 | The meter B7 trips on is readable with the production token | from the workstation, the GraphQL `settings` query and one day of `callsTurnUsageAdaptiveGroups` (`sum { egressBytes }`) under `viewer.accounts(filter: { accountTag: $CLOUDFLARE_ACCOUNT_ID })`, at `https://api.cloudflare.com/client/v4/graphql` with `$CLOUDFLARE_TURN_ANALYTICS_TOKEN` - the queries are the ones #2180's `turn-usage-meter.service.ts` builds (B7) | `enabled: true`; the per-date query answers with no `errors` (the one query #2180 measured only on dev); the month's egress is the known baseline (0 bytes to 2026-10-16) or explained. **This also closes the "per-date query unexercised" line of B7 on production** |
| P7 | `ice-servers` answers end to end, through the switch and the meter | in the review window (mode `audio`), from a signed-in production session: `GET /api/calls/ice-servers` in the browser's DevTools (the access token stays in memory, so not `curl`) | 200 with the `turn:` URLs of P5 and no `turn.status: 'unavailable'`; the hour's `[TURN-METER]` line in the `chat-delivery-service` log reads `x/y GB` at `log` level |
| P8 | The routes: `/api/calls/` reaches chat-delivery, `/api/call` upgrades to call-service | (a) `curl -si https://canari.emse.fr/api/calls/ice-servers` with no session; (b) `curl -si -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' https://canari.emse.fr/api/call` with no session; (c) in the review window, the `101 Switching Protocols` of `wss://canari.emse.fr/api/call` in a signed-in session's DevTools | (a) and (b) answer the `auth_request` refusal (401), never the SPA's `index.html` or a 404 - which proves the host nginx, the edge and the container nginx all route the prefix (`Dockerfile.frontend`, `location /api/calls/` and `location /api/call`); (c) a `101`, and the socket held across an idle minute (CALL-L1 row 0 on the production path, above) |
| P9 | No call state is left over from before | `docker exec <prod redis> redis-cli --scan --pattern 'call:*' \| wc -l` and `--pattern 'turn:*'` (the Redis container name as P1 finds Postgres') | `call:*` 0 with calls off (a non-zero count is a room created while the switch was open - who opened it?); `turn:metered:*` only #2180's keys, and no `turn:usage:<this month>` (the removed estimator's key, written by no deployed code once #2180 ships) |
| P10 | Push for the call paths | the `chat-delivery-service` boot lines: `docker logs <container> 2>&1 \| grep -i firebase \| head` | Firebase initialised (it serves `call_ring` and `call_ring_end`); the APNs VoIP key is NOT checked - the first release has no native ring (Q1) |

**What this list does not read, and where it is**: the privacy wording (B5), the store forms (B14,
below), and every hardware reading (B8-B10) - each is its own blocker.

### minClientVersion

- **No wire compatibility is owed to an older production client**: every stable so far has
  `CALLS_ENABLED = false`, so none ever placed or answered a call. The wire changes of B3 matter
  between dev builds only.
- **The first calls stable must ignore `hasVideo`** (B0): a later build with video will send video
  invites to it, and it answers them as audio. That later build is 1.5.2, and what an audio-only
  stable does against it is [below](#a-15x-audio-only-client-against-a-152-client-with-video).
- **A callee on an older stable cannot answer, and sees this**: the in-app invite is dropped and
  logged (`calls disabled - ignoring signal`); an older Android logs `calls disabled` and rings
  nothing; an older iPhone gets the FCM ALERT of B2' - generic since the flip, but a build before the flip has NO `call_ring` case in its notification extension, so there the alert goes down the MESSAGE ladder (the encrypted-message fallback and message buttons replace "Appel entrant") until `minClientVersion` rises past it. The caller sees the call
  go unanswered, then the missed-call line. The push token row carries no app version, so the server
  cannot ring "only the devices that can answer".
- **Decided (Q3)**: `minClientVersion` is raised to the first calls stable once BOTH stores serve it.

### The store answers (B14)

**Apple, for the stable** (the pre-release half is on [mobile](../mobile.md#where-the-submission-stands-and-what-each-half-is-waiting-on)):

- **Superseded 2026-10-31:** the committed `Info.plist` now carries `voip` AND `audio` (`CALLS_NATIVE_RING_COMPILED = true` since 2026-10-30), so the review notes below must show the CallKit ring. The earlier line read: `audio`, NOT `voip` (Q1); the pre-release patch is gone (the flip PR deleted it from `ios.yml`).
  `audio` is the mode Apple names for a call's audio in the background; 2.5.4 asks that the reviewer
  can SEE it used - the refusal of 2026-08-31 was a `voip` mode it could not locate.
- `NSMicrophoneUsageDescription` names calls (base, `fr`, `en`), asserted by `callsCompiled.test.ts`.
  `NSCameraUsageDescription` did not change for the audio stable; it names video calls since 1.5.2
  ([turning video on](#turning-video-on-in-production---11-video-in-152-owner-2026-10-30)).
- **Review notes and demo accounts**: two PRODUCTION accounts sharing a direct conversation, call
  permission allowed, no block. A reviewer has one device: a team member answers the second account
  in a stated window, and the notes say how to reach the call screen. They say what `audio` is for:
  "an ongoing call keeps its microphone when the screen locks".
- **The video**: recorded on the iPhone during the Tier B runs - a call placed from a DM, the
  microphone prompt naming calls, both parties heard, the screen locked mid-call and the voice still
  carried, hang-up.
- **Privacy nutrition labels** (App Store Connect, not in this repository): the call audio is E2E
  and never stored or readable by the server - whether that is "not collected" under Apple's
  definition is **(unverified)**; the call METADATA (who called whom, when, how long - server logs)
  and the IP seen by the peer and by Cloudflare are new. Read the current labels first, then decide.

**Google Play**:

- **Foreground service declaration** (`FOREGROUND_SERVICE_MICROPHONE`): FILLED by the owner
  2026-10-21.
- **`USE_FULL_SCREEN_INTENT`**: not declared in the first release (Q1).
- **Data safety form**: the same facts as Apple's labels - audio E2E, never stored; call metadata;
  IPs to the peer and to Cloudflare as a relay. Whether E2E audio must be declared as collected under
  Play's definition is **(unverified)**; update the form in the same week as the stable.

#### The drafts still owed (2026-10-21)

Everything above says WHAT each store needs; these are the texts and the gaps, read against the
repository on 2026-10-21. **Convention, as on [store-ugc-answers](../../store-ugc-answers.md): a
store's definition restated here is _(unverified against today's text)_** - re-read the form itself
before filling it. The forms are the owner's one-off clicks (App Store Connect, Play Console).

**1. The microphone purpose string - the plist names calls since the flip PR (2026-10-22), as
`callsCompiled.test.ts` requires once `CALLS_COMPILED` is true.** The base `Info.plist` and both
`InfoPlist.strings` hold the text below (written before the flip as the proposal), and the test's
whole-word match (`appels?` / `calls?`) is what holds it:

| Where | Proposed text |
| --- | --- |
| `Info.plist` (base, French) and `fr.lproj` | `Canari utilise le microphone pour vos appels audio, pour enregistrer des messages vocaux et le son des vidéos que vous filmez pour vos publications et vos CanaReels.` |
| `en.lproj` | `Canari uses the microphone for your audio calls, to record voice messages and the sound of the videos you film for your posts and CanaReels.` |

(Since 1.5.2 both read "audio and video calls" / "appels audio et vidéo", and the camera string names
video calls too: [turning video on](#turning-video-on-in-production---11-video-in-152-owner-2026-10-30).)

No other key moved for the audio stable: `NSCameraUsageDescription` kept its text (no video), and the app declares no
`NSLocalNetworkUsageDescription` in a store build (the local-bench patch of `ios.yml` is
pre-release only). Android has no purpose string for `RECORD_AUDIO`; its runtime prompt is the
system's own. **A gap on the PRE-release side**: a pre-release build calls (and, on dev, offers
video) with the stable's microphone string, so an EXTERNAL TestFlight group would put a calling
build before Beta App Review with a purpose string that never mentions calls - one more reason the
flip's alpha stays with internal testers ([mobile](../mobile.md#where-the-submission-stands-and-what-each-half-is-waiting-on)).

**2. The review notes, draft (English; App Store Connect > App Review Information > Notes).** The
bracketed parts are filled at submission; credentials go in the Sign-In Information fields, never in
this repository.

> Canari is the messaging app of the Mines Saint-Etienne student community. This version offers
> one-to-one AUDIO and VIDEO calls between two members who share a direct conversation. Calls are
> end-to-end encrypted: the sound and the picture go directly between the two devices, relayed
> through Cloudflare's TURN service only when no direct path exists, and our servers never receive
> them. Nothing is recorded.
>
> To test: (1) on the sign-in screen, choose "Connexion externe (service-account)" and sign in with
> the account given in Sign-In Information; (2) open the direct conversation with [second account];
> (3) tap the call button in the conversation header [confirm the control's label on the review
> build] - iOS asks for the microphone, and the request names calls; (4) a member of our team answers
> on a second device [window, Europe/Paris, and a contact to arrange another time]; (5) during the
> call, lock the screen: the call continues. That is what the `audio` background mode is used for -
> an ongoing call keeps its microphone while the screen is locked.
>
> For a VIDEO call, tap the video-call button in the conversation header [confirm the control's
> label on the review build]: iOS asks for the camera, and
> the request names video calls. The camera runs only during the call; the member can turn it off
> or switch between the front and back cameras from the call screen, and it is turned off while the
> app is in the background (the audio continues) and back on when the app returns.
>
> SUPERSEDED 2026-10-31, DO NOT SUBMIT AS WRITTEN: the two sentences that used to stand here ("declares no
> `voip` background mode, uses neither CallKit nor PushKit, a call rings only while the app is open")
> are FALSE since the owner's decision of 2026-10-30. The committed `Info.plist` declares `voip`
> and `canari_push.mm` registers PushKit and reports every VoIP push to CallKit
> (`CanariReportVoipCall`). Rewrite them to show the reviewer where `voip` is used (a call to a
> locked iPhone rings on the CallKit screen; see
> [the native ring](#the-native-ring-on-the-iphone---pushkit-and-callkit-wp-c6-owner-2026-10-22)),
> because 2.5.4 refused a `voip` mode it could not locate. From the conversation, a member can
> report and block the other; a blocked member cannot call.

**When these notes apply (1.5.2).** The review build talks to PRODUCTION, so the video paragraph is
true only while `calls_mode` is `audio_video`. If production is still at `audio` when 1.5.2 is
submitted, the video paragraph is replaced by "Video calls are built in this version and are being
opened in stages: the camera string names them, and the video-call button appears once the server
enables them" - never left claiming a button the reviewer cannot find (2.5.4 refused a declared
feature it could not locate on 2026-08-31).

**3. The demo pair - owed, and one fact is not known.** The reviewers' way in is the existing
"Connexion externe (service-account)" sign-in ([ecosystem-convergence](../../ecosystem-convergence.md),
item 12) with the store-review service account, which feeds exclude by design
([moderation-and-blocking](../../moderation-and-blocking.md)). A call needs a SECOND production
account, a direct conversation between the two, the call permission allowed on both sides and no
block - the owner's one-off. **Unverified: whether a service account can be rung at all.** Nothing
read here excludes one from `initiate` or `ring` (the exclusion found is a FEED filter), but it has
never been tried; it is read by one call between the two accounts on production in the review window
(preflight P7, P8), before the submission is sent.

**4. The privacy deltas, as candidates for the owner** - the facts are register row C21 and the
Cloudflare processor row ([register](../../compliance/register-of-processing.md)), the only copy;
this table maps them onto the two forms. **Read the CURRENT label and Data safety answers first** -
neither form is in this repository - and decide together with B5's wording, so the forms and
`/legal/privacy` say the same thing.

| Fact (C21) | App Store privacy label (candidate) | Play Data safety (candidate) |
| --- | --- | --- |
| Call audio, end-to-end encrypted, never stored or readable by the server | not collected, if Apple's "collect" (data you or a partner can access beyond servicing the request in real time) reads E2E media as outside it | not collected, if Play's exemption for end-to-end encrypted data still reads as it is remembered |
| Call metadata in clear on the server (room binding, presence, ring fan-out; logs per C13) | Usage Data > Product Interaction, linked to the user, App Functionality - only if the current label does not already cover messaging metadata | App activity > Other actions, collected, App functionality - same proviso |
| The peer and Cloudflare see each device's public IP, on every ANSWERED call (an unanswered call sends it to neither) | Apple counts an IP as an identifier only for tracking or as derived location; neither applies, so probably no new row | no new data type if no location is derived from it; Cloudflare is a service provider (the form's sharing exemption) |
| The `[CALL_REPORT]` lines in the in-app log | not collected: the log leaves the device only when the member exports it | same |
| The ring push carries ids only - conversation, call and caller ids, `hasVideo`, and on VoIP `ringUntil` - never a name (decision 6; C7, C21) | already covered by the messaging rows, if they name push content | same |

**What remains after these drafts**: the owner's answers to the table, the demo pair, the video
(recorded during the Tier B runs, never staged), and the listing texts
([store-listings](../../store-listings.md#2-the-current-play-texts-and-what-is-stale-2026-10-09)).

## Turning video on in production - 1:1 video in 1.5.2 (owner, 2026-10-30)

**The decision.** 1:1 VIDEO calls ship in 1.5.2, and production is opened to them
(`calls_mode = audio_video`, the owner's action at `/admin/platform`) only after the Tier A video
readings below pass on the Mi 9T AND the iPhone 12. Until then production stays at `audio`
(or `off`), and every 1.5.2 binary carries video that nothing on screen offers.

**Where it stands (read 2026-11-02, read-only `GET /api/version`).** Production answers
`calls: { mode: "audio_video" }` with `minClientVersion` `1.5.1`, and dev answers `audio_video`
too: video is OPEN in production (the owner reports it in use and working), so the switch was
flipped before the VID readings below were taken. Neither of the two conditions decided below is
on record either (the floor is `1.5.1`, not `1.5.2`; VID-6 has no reading). The readings stay
owed, now as a check of what is live rather than a gate; they are folded into the bench campaign
on `1.6.3-alpha.2`.

**What moved, in one commit** (draft PR on `feat/calls-video-production`):

| Moves | File | Asserted by |
| --- | --- | --- |
| `CALLS_VIDEO_ENABLED = CALLS_ENABLED` (it was `deployEnvironment() === 'development'`): a production build carries video exactly when it can call | `frontend/src/lib/features.ts` | `features.test.ts` (the expression, and the value on a dev AND a production build) |
| the camera purpose string names video calls ("pour vos appels vidéo" / "for your video calls"), the microphone one "audio and video calls" | `Info.plist`, `fr.lproj` and `en.lproj` `InfoPlist.strings`, `project.yml` | `callsCompiled.test.ts`: the camera string names calls exactly when a STORE binary carries video, and `project.yml` repeats it |
| **no** Android change: `CAMERA` is already declared (reels, lives); no `camera` foreground-service type, because `installBackgroundHandler` turns the camera OFF when the app leaves the screen (capture stopped) and on again on return, so the microphone service never holds the camera. **Fixed in this PR for Android**: the handler read only `visibilitychange`, which the Android WebView never fires; it now reads `canari:foreground` too ([video](#video-lot-2-2026-10-20---vp8-behind-a-clear-header-held-by-every-transceiver)) | `AndroidManifest.xml` | `androidCallServiceManifest.test.ts` (no `FOREGROUND_SERVICE_CAMERA`, no `camera` type) |
| **no** server change: `ring` already refuses a ring declaring video under `audio` (403 `CALLS_VIDEO_DISABLED`) and allows it under `audio_video` | `calls.service.ts` | `calls.service.spec.ts` ("audio refuses a ring asking for video", "audio_video rings a video call") |

**The client's two locks are unchanged**: the video button and the in-call camera-on control need
`callVideoAvailable(serverCallsMode())`, i.e. the build AND `audio_video`. Under `audio`, a 1.5.2
client places and answers audio calls only. The limit recorded under
[the kill switch](#the-kill-switch---platform_configcalls_mode) still holds: the server judges only
the ring's DECLARED `hasVideo`; an invite carrying `hasVideo` from a modified client is answered with
the camera by a 1.5.2 callee whatever the mode (the camera-off control stays on screen while it
runs).

### A 1.5.x audio-only client against a 1.5.2 client with video

Every stable up to 1.5.1 has `CALLS_VIDEO_ENABLED = false` (B0, #2171). Against a 1.5.2 peer, once
`audio_video` is open:

- **1.5.2 calls 1.5.1 with video**: the ring is allowed; 1.5.1 rings it as AUDIO (`invite ... asks for
  video - this build is audio only, it rings as audio`), answers without a camera, and answers the
  video m-line `recvonly`. The 1.5.2 caller sends its camera and sees the peer's avatar.
- **1.5.1 calls 1.5.2, or the 1.5.2 side turns its camera on mid-call**: the renegotiated video
  m-line is answered `recvonly` by 1.5.1, its frames are DECRYPTED under the receiver transform and
  never shown (`the peer sends video - this build is audio only, it is received and not shown`).
- **The audio is unchanged in both cases - IF the engine feeds a receiver transform whose track has
  no sink.** If it does not, 1.5.1's E2E path check reads video packets with no frame as media AROUND
  the transform and ENDS the call (`CallE2eBypassedError`). Pinned in the unit suite ("judges the
  peer's HIDDEN video"), **unproven on WebKit and on Android System WebView**: that is CALL-L1 row 13
  (readings V2), and it decides the order below. 1.5.1 cannot be changed; only a reading or the floor
  answers for it.
- **What the 1.5.2 user is not told**: the peer does not see them. Their camera is on, their self view
  shows, and nothing says the peer is audio only (no capability is exchanged). Accepted until the
  floor rises; recorded here so it is not reported as a defect.

**DECIDED (2026-10-30): `audio_video` opens only when ONE of these holds** - `minClientVersion` has
been raised to 1.5.2, once BOTH stores serve it (as Q3 did for audio); or VID-6 (CALL-L1 row 13)
reads `PASS` against a 1.5.1 STORE build as the audio-only side, on the iPhone AND on the Mi 9T.
Either way, the readings VID-1..VID-5, VID-7 and VID-8 below pass first. Not to be re-opened.

### The readings owed before `audio_video` opens

On a 1.5.2 pre-release (dev + testers; `CALLS_VIDEO_ENABLED` is true on both ends), each read on
BOTH phones, logs of both ends read, bar `PASS`, never `PASS-DIRTY`:

| # | Reading | Expected |
| --- | --- | --- |
| VID-1 | **K2, Tier A for video**: a 1:1 video call E4<->E1, E6<->E1 and E6<->E4 (Mi 9T app, desktop Chrome, iPhone app), each side dialling once | `video ... VP8`, ~30 fps, freezes 0, `not-vp8=0`, `decrypt-failed=0` both ways, `E2E proven`; the iPhone lists VP8 and has `setCodecPreferences` (else the camera stays off, said) - the "Owed on the phones" table of [video](#video-lot-2-2026-10-20---vp8-behind-a-clear-header-held-by-every-transceiver), readings V3 |
| VID-2 | **K3**: an audio call, then the camera on (renegotiation), each phone being the side that turns it on | the picture appears on the peer, audio uninterrupted, the new m-line's path check conclusive |
| VID-3 | **Camera switch** front/back during a call, on each phone | `replaceTrack` on the same sender; the back camera is not mirrored; a switch that fails turns the camera OFF, said - never a frozen picture |
| VID-4 | **Mute video** (camera off, then on) on each phone | the peer sees the avatar (`remote track muted`), then the picture again; the camera light goes out while off |
| VID-5 | **Background / foreground** mid video call (home, lock), on each phone | `backgrounded - camera off until the app returns (audio continues)`, the voice still carried (B8/B9), `foregrounded - camera on again`, the picture back |
| VID-6 | **Mixed versions** (CALL-L1 row 13, V2): a 1.5.2 build with its camera on against a 1.5.1 STORE build, once with each phone on the 1.5.1 side | 1.5.1 shows no video and the call goes past 30 s; no `CallE2eBypassedError` - or `minClientVersion` raised to 1.5.2 instead (above) |
| VID-7 | **The quality ladder** (VQ, [measuring it](#measuring-it-on-the-phones-owed-device-verification-vq)) | the climb to 720p and the drop under throttle; the phone cost per rung recorded |
| VID-8 | **The camera prompt** on a fresh iPhone install | the system prompt shows the new `NSCameraUsageDescription` naming video calls |

#### The reading of `1.6.3-alpha.2` (2026-11-02, dev, `calls_mode = audio_video`)

Phone A = the Mi 9T (release APK, console over CDP), phone B = the iPhone 12 (TestFlight, device
syslog; its web console is not readable). ONE call, A dialling a video call to B, B backgrounded
and locked, answered on the native ring, held 3 min, hung up by B. Evidence:
`<harness-dir>/a1-bench/r1102-163a2/`.

| Row | Verdict | What was read |
| --- | --- | --- |
| Native ring, B locked | **PASS, with a finding** | CallKit rang ~9 s after the dial (`[CanariCallKit] voip push`, `ringing call=... (voip, 58702 ms left)`), the caller's name shown. **Finding: it is announced as AUDIO** ("Canari audio..."), and the answer joins with B's camera OFF: `CanariReportVoipCall` (`canari_push.mm`) still sets `hasVideo = NO` - its own comment, "audio only until the video lot decides how the native ring announces video". The 1.5.2 video lot shipped without deciding it |
| Answer from the lock screen | **PASS** (as designed) | A first answer left unattended on the locked phone did NOT join: `[CanariCallKit] call ... ended before its answer was handed over - its record dropped` when A's 60 s ring window closed (`ring window (60000 ms) closed unanswered`), CallKit having shown "00:38" connected meanwhile - the accepted behaviour of [this section](#the-iphones-answer-never-joined-and-its-decline-never-left-152-alpha2-2026-10-31) (the join waits on unlock and the app). The second answer, followed by the unlock and the app within 8 s, joined: `iceConnectionState=connected`, `E2E proven ... (connect_ms=2129)`, "Appel chiffre de bout en bout" on both |
| VID-1, video both ways | **PASS on A's logs; B's side read on screen** | A sends VP8 (`first frame video mime=video/VP8`), the ladder climbs 480p30 -> 360p15 -> 360p30 -> 480p30 -> 720p30; B's camera, turned on in the call, reaches A after a renegotiation: `remote video keyframe received`, `video recv=video/VP8 1280x720 fps=30 decoded=2177 keyframes=7 freezes=1 (0 s)`; at the end `decrypted ... video=4000 | decrypt-failed=0`. B drew A's picture (its "lecteur flottant" control present while A's camera is on, gone while off); B's own counters (`not-vp8`, fps) are not readable on TestFlight |
| VID-2, camera turned on mid-call (B) | **PASS** | B answered audio-only (finding above) and turned the camera on: A logged `peer -> Offer`, `remote track kind=video`, the first VP8 frame 0.3 s later; audio uninterrupted |
| VID-3, camera switch | **PASS** | A: `camera switched to environment (replaceTrack: same sender, same transform)` and back to `user`; B: the switch control changed its preview, A kept decoding |
| VID-4, camera off/on (A) | **PASS, one observation** | A: `camera off (turned off) - sender emptied, recvonly (renegotiating)`, then `camera on again (replaceTrack on its sender, sendrecv)`; B's remote picture went and came back. While A's camera was off, B filled the stage with its OWN preview rather than A's avatar, which the row expects |
| Hang-up (B) | **PASS** | A: `ending call ... state=incall outcome=answered ... remote=true`, both tracks ended, "a demarre un appel qui a dure 3 minutes" in the DM |

Not run: VID-5 (background mid-call), VID-6, VID-7's throttle, VID-8, and B dialling A.

**The texts, written 2026-10-30** (the owner delegated the legal texts: written against the code,
claiming nothing it does not do): `/legal/privacy` ("Appels audio et vidéo", `updated` 30/10/2026)
and register row C21 changed together - the picture E2E like the sound, the camera only inside a
call and off in the background, nothing recorded, `hasVideo` read at the ring and passed in the push
but never stored, the video figures of `[CALL_REPORT]`. The review notes above cover video, with
the rule for a submission made while production is still at `audio`.

**Still owed to the store consoles (the owner's clicks; nothing changed there)** - re-read against
the forms as published that day:

- **App Store Connect > App Privacy**: "Photos or Videos" (is call video, E2E and never stored,
  "collected" under Apple's definition? - the same question as the audio row of the table above,
  now for the picture); "Audio Data" (the same, for call sound); "Other User Content" if the current
  label lists camera content only for posts and reels; "Product Interaction" (call metadata,
  unchanged by video).
- **Play Console > Data safety**: "Photos and videos" (call video, E2E: the encrypted-in-transit and
  E2E exemption read as it stands); "Audio > Voice or sound recordings" (call sound, the same);
  "App activity > Other actions" (call metadata, unchanged). No new permission: `CAMERA` is already
  declared, so no Play permission declaration moves.

## The native ring on the iPhone - PushKit and CallKit (WP-C6, owner 2026-10-22)

**The decision.** The iPhone gets a NATIVE ring like Messenger: a call rings a closed or locked
iPhone on the full-screen CallKit screen, through an APNs VoIP push. It is built behind its own
switch, `CALLS_NATIVE_RING_COMPILED` (`features.ts`, off), in parallel with the audio enablement
(draft #2299 flips `CALLS_COMPILED` and makes the iPhone's FCM ring alert generic meanwhile). The
design-first pull request built everything below that a text test or a unit test can hold, and
flipped nothing. **The flip was made on 2026-10-30** for 1.5.2 - [the native ring
ships](#the-native-ring-ships-in-152-owner-2026-10-30).

**One fact for "this phone takes VoIP pushes": a `voipToken` on its `push_token` row.** The column
exists since WP-XP-5 (migration `010_push_token_voip.sql`), so **no migration and no number is
taken** (chat-delivery's next free one stays where the open pull requests leave it). The token
reaches the server two ways: at `POST /api/mls/push/register` from the TS bridge
(`voipRegistrationField`, `mobile/voipRegistration.ts`), and at `POST /api/mls/push/refresh-token`
from the native `PKPushRegistry` callback (`CanariPersistVoipToken`) when PushKit rotates it. The
field has THREE meanings (`parseVoipTokenField`, `utils/voip-token.ts`): a token; an explicit `null`,
sent by every iPhone binary WITHOUT the ring, which CLEARS the column - so a phone back on a build
without the ring is never sent a push it cannot honour; and absent (an old client, or a ring build
whose PushKit has not answered yet), which leaves it alone. APNs `410` clears it too
(`ringIosVoip`). Not covered: PushKit's `didInvalidatePushToken` deletes the local file but tells
the server nothing - the stale token is cleared by the next `410`; a `refresh-token` that accepts
`null` would close it (owed with the flip).

**How the server sends it: APNs directly, not FCM.** FCM cannot carry `apns-push-type: voip`, so
`ApnsVoipService` (chat-delivery) is the one direct-APNs sender: HTTP/2, an ES256 provider JWT from
an APNs AUTH KEY (`.p8`), topic `fr.emse.canari.voip`, priority 10, `apns-expiration` = the ring's
answer deadline. **What exists**: the sender, its five variables (`APNS_VOIP_KEY_P8`, `_KEY_ID`,
`_TEAM_ID`, `_TOPIC`, `_SANDBOX`) in `docker-compose.prod.yml` AND `docker-compose.dev.yml` (dev's was
missing until 2026-10-30: the secrets were rendered but never forwarded, so the service logged
`APNS_VOIP_* is not configured` and a locked iPhone on dev was not rung; `compose-wiring.test.sh` no
longer allowlists it) and both serve workflows, and the
three production secrets (repository secrets, set 2026-07-23 - names read, never values). **What is
missing**: the three `DEV_APNS_VOIP_*` secrets `serve-dev.yml` reads exist as repository secrets since 2026-10-23 (a missing one makes dev warn and not ring), and any proof that the production key still signs (no VoIP push was ever
sent). A key is team-wide: no VoIP certificate is needed with token auth. **`APNS_VOIP_SANDBOX`
stays unset on dev too**: a TestFlight build is signed `aps-environment production` and its tokens
belong to the production gateway; only an Xcode debug build needs the sandbox.

**Apple's hard rule, and what it decides.** Since iOS 13 EVERY VoIP push must report a CallKit call
before its completion handler returns; an app that does not is killed, and repeated misses stop
VoIP delivery to it. So the rule is split in two:

| Case | The server (never sends the push) | The phone (reports whatever arrives) |
| --- | --- | --- |
| `calls_mode` `off` (or video asked under `audio`) | `ring` refused before any fan-out (`assertCallsOpen`) | - |
| A block between caller and callee | `ring` refused (`refuseIfBlocked`) | - |
| The callee refused calls here, or the conversation is at `none` with no choice made | not in the fan-out (`membersWhoTakeCalls`, `callsAllowedFor`) | - |
| The ring ended (`ring-end`: answered, cancelled, ended) | withheld: `ring-end` writes `call:room:<id>:ring_ended` for a room of ITS group, read before each device (`liveRingDeadline`) | a push that crossed it rings until `call_ring_end` or the deadline |
| The answer window closed | withheld (`answer_by` in the past) | a push held by APNs and delivered late: reported and ENDED at once (`ringUntil` past) |
| A binary without the ring | no token (cleared by its explicit `null`) | - |
| The APNs key missing | the device is NOT rung, ERROR once per fan-out - no FCM alert in its place | - |
| A malformed or unknown payload | - | reported and ended at once |

The phone's half is `CanariReportVoipCall` (`canari_push.mm`): synchronous on the registry's main
queue, before `completion()`; a call already rung by the FCM `call_ring` is reported again under the
same UUID (CallKit refuses the duplicate, which still honours the contract, and nothing new rings). A
call not to ring (deadline passed, app in the foreground) is ended inside the report's completion.

**The name: never in the push.** The VoIP payload is `{type, groupId, callId, callerId, hasVideo,
ringUntil}` (`voipRingPayload`, `call-ring-payload.ts`, its key set pinned by a test) - ids and the
server's deadline, never `callerName`/`groupName` (decision 6). The phone writes the caller on the
CallKit screen from ITS copy of names (`display_names.json`, under the owner rule a mention uses -
`CanariCallerDisplayName`), and "Appel Canari" / "Canari call" (`notif.call.unknown_caller`) for a
caller it never named. APNs still sees the two ids and the timing: pseudonymous metadata, the same
level as every message push. The Android `call_ring` data carries ids only too since 2026-10-30
(`{type, groupId, callId, callerId, hasVideo}`), named the same way on the phone.

**Ring timeout and ring-end.** The ring ends at the earliest of: the server's answer deadline
(`ringUntil`, capped at the native 60 s) - so the phone never rings past the window `room-token`
enforces; `call_ring_end` (FCM, `content-available`, priority 5, `CanariHandleBackgroundFrame`);
the MLS `call_hangup` once the app runs; the user's decline (local only, as on Android). **Named
limitation**: Apple throttles priority-5 background pushes, so a CANCELLED call may ring on a closed
iPhone until its deadline. To measure on the bench (K7) before anything is built; if it is bad, the
remedy is a `PushSecret`-authenticated ring-state read by the ringing call, never a VoIP push for
the end (each one would have to report a new call).

**The in-app incoming ring obeys the iPhone's silent switch - deliberately (owner, 2026-11-04).**
While a call rings IN, the page's audio session is `ambient` ([sounds](../sounds.md#the-silent-switch-and-the-ringer-who-owns-the-category-owner-2026-11-04)),
so the ring of an open app is silent with the switch on, exactly as CallKit's ring is; answering
holds the microphone (`play-and-record`) before `getUserMedia` asks.

**Answering from the lock screen, and the audio hand-off.** CallKit's answer cannot start audio:
the MLS keys are behind the app's PIN in the web view. The answer writes `pending_call_accept.json`
and opens the conversation's plain link (navigation only); from the lock screen the user unlocks
(Face ID), opens Canari from CallKit's button, enters the PIN; the web view drains the accept and
joins once the session has caught up, with no invite awaited
([below](#an-answer-from-the-ring-joins-on-the-rings-facts-2026-10-30)). On `didBecomeActive` the CallKit call is ended (`AnsweredElsewhere`), so
WebKit owns the audio session from then on (its category stated by the page, `play-and-record` while the call is placed or answered - [sounds](../sounds.md#the-silent-switch-and-the-ringer-who-owns-the-category-owner-2026-11-04)), and the `audio` background mode (`CALLS_COMPILED`)
keeps the call alive when the phone locks again (WP-C-BG-I). Cost, accepted by this design: the
caller hears it ring until the callee has unlocked, inside the 60 s window; Messenger connects at
once because its keys are not behind a PIN. Keeping the CallKit call for the whole call (the green
pill, the system in-call screen) means handing CallKit's `didActivateAudioSession` to WebKit, which
nothing here has measured - a later lot.

**Declarations.** `voip` in `UIBackgroundModes` (the flip; `audio` comes with `CALLS_COMPILED`,
`remote-notification` is there). **No new entitlement**: PushKit and CallKit need none; the App ID
keeps its Push Notifications capability (`aps-environment production`). App Review: the 2.5.4
refusal of 2026-08-31 is answered by a build that rings - the review notes and video show a locked
iPhone ringing. CallKit is not allowed on the China mainland storefront.

**The flip, ONE commit: MADE on 2026-10-30** - the next section.

**Uncompiled**: the Objective-C of this lot was written on Windows and is held only by
`nativeRingVoip.test.ts` (text) until the iOS CI job compiles it and K6/K7/K8 run it.

## The native ring ships in 1.5.2 (owner, 2026-10-30)

**The decision.** After the first production call (an open app only), the owner decided that the
native incoming-call screen ships in 1.5.2: a call rings a closed or locked phone full screen, as
WhatsApp does. The five switches moved in ONE commit; `callsCompiled.test.ts` asserts they agree.

| Switch | File | What it does when on |
| --- | --- | --- |
| `CALLS_NATIVE_RING_COMPILED` | `features.ts` | the fact the others mirror; the iPhone sends its PushKit token at `push/register` instead of an explicit `null` (`voipRegistrationField`) |
| `CALLS_ENABLED` | `CanariFirebaseMessagingService.kt` | a `call_ring` FCM data push raises the CallStyle ring on the `canari_calls_v3` channel (`canari_calls` until Canari's own ring, 2026-11-01) instead of being dropped (a decrypted MLS `call_invite` never rings, switch or not) |
| `USE_FULL_SCREEN_INTENT` | `AndroidManifest.xml` | lets that ring open `IncomingCallActivity` over the lock screen; without it Android shows a heads-up banner only |
| `kCanariCallsEnabled` | `canari_push.mm` | installs the `PKPushRegistry` and the `CXProvider` at process start; `CanariReportIncomingCall` reports to CallKit instead of returning |
| `voip` | `Info.plist` + `project.yml` `UIBackgroundModes` | the only way PushKit hands out a token; App Review checks it is used |

**Owner, 2026-11-01:** the incoming-call screen is in-app plus Android full screen, with the same
design; the live end keeps its red X, since a confirmation modal exists.

**What moved with them.**
- **Android's full-screen intent opens a SCREEN, never the answer.** Android launches a full-screen
  intent BY ITSELF on a locked or idle phone, and it used to be the answer deep link - every call to
  a locked phone would have been answered with nobody touching it. It is now `IncomingCallActivity`:
  the caller's photo and name over the lock screen, Decline and Answer. Answer asks the keyguard to
  go first (`requestDismissKeyguard`), then sends the notification's own answer intent. **The screen
  never outlives its ring**: it closes with it (`cancelIncomingCallNotification` -> `finishFor`, and
  `retireTakenOverNotifications` on the app's resume); a launch that lands after the ring ended
  (between `notify` and `onCreate`) asks `isRinging` and closes at once; and the screen bounds
  itself by the ring window (`CALL_RING_TIMEOUT_MS`). A second call while it shows (`singleTop`)
  replaces it through `onNewIntent` - unless that call no longer rings, in which case the first
  call's screen stays while its call still rings. Answer sends its intent with a background-start
  mode (`ALLOW_IF_VISIBLE` on API 36+, `ALLOWED` on 34-35), without which Android 14+ may block the
  app's launch. On Android 14+ the ring logs `canUseFullScreenIntent()`, the permission the user (or
  Play) may have withheld.
- **The ring is the server's `call_ring` alone.** The decrypted MLS `call_invite` branches (Android
  and iOS) rang past `calls_mode`, the conversation's permission, the video rule and blocks; they
  are deleted and log the drop. So is the notification extension's ringing banner for an invite
  pushed as an alert (only an old or crafted client sends one; current callers send it silent): it
  is delivered blank, as a control event is.
- **An open iPhone rings once.** A VoIP push that reaches an app in the foreground whose page holds
  the gateway socket (the overlay already rings) is reported to CallKit and ended at once - Apple
  requires the report, and a second ring on top of the overlay is what it would otherwise be. An app
  in front at the PIN gate holds no socket and rings on CallKit
  ([below](#an-open-app-at-the-pin-gate-rang-nothing-153-2026-10-31)).
- **Names come from the phone, never the payload** (decision 6), on both platforms: the server's
  `call_ring` data is ids only; Android names the caller from `display_names.json`
  (`knownCallerName`), iOS from the same file (`CanariCallerDisplayName`) on both CallKit paths -
  the VoIP push and the FCM ring of an iPhone with no VoIP token. A caller the phone never named is
  "Appel Canari" / "Canari call", and shows no photo either.
- **The caller's photo** is on the ring notification (the `Person` icon and the large icon) only
  when it is ALREADY in the 24 h file cache every message notification fills (and its remembered "no
  photo"), and on the call screen, for a NAMED caller only. **THE RING IS POSTED ONCE** (`RingPhoto`,
  2026-12-18): the photo used to be drawn by posting the same notification id again, and that re-post
  made Android's `RingtonePlayer` stop the looping sound it had just started (`About to release
  MediaPlayer ... due to notif cancelled`, 20 ms after the first post when the photo was cached - the
  usual caller): a phone that rang for under a second, silent for the other 59, call screen and vibration
  intact (owner, 2026-12-18, Pixel; reproduced on the Mi 9T, Android 16, 1.11.1, screen on in the
  background and screen off). A photo not yet on the phone is fetched after the post, for the NEXT
  call, and never re-posted. CallKit cannot show a third-party photo; the iPhone shows the name only.

**Verified by compiling, never by running:** the Android Kotlin (`:app:compileArm64DebugKotlin`) and
the merged manifest (`:app:processArm64DebugMainManifest`); the server spec (70 tests). **The
Objective-C was not compiled at all** (written on Windows; the iOS CI job is its first compiler).

**Readings owed before the stable** (calls-revival-plan K6/K7/K8):

| Row | Mi 9T | iPhone 12 |
| --- | --- | --- |
| K7 - app KILLED, phone unlocked: it rings, with name and photo | the CallStyle ring + call screen | the CallKit screen, name only |
| K8 - phone LOCKED: it rings full screen; Answer asks the unlock, then joins | `IncomingCallActivity` over the keyguard, nothing answered until a tap | CallKit, Face ID, the app PIN, then the join |
| K8b - the caller cancels: the screen goes away | within seconds (`call_ring_end`) | the named limitation: may ring to the deadline |
| K6 - screen locked mid-call keeps the audio | the call service | the `audio` mode |
| Logs | `IncomingCallActivity` and `canUseFullScreenIntent` lines | `[CanariCallKit] voip credentials updated`, `ringing call=` |

**iPhone 12 column READ on 2026-11-15** (TestFlight `1.6.12-alpha.2`, dev, a web seat calling):
- **K7**: the CallKit banner named the caller. Answer, then the app PIN, joined in about 12 s
  (`an answer waits - the page was told`), and the caller received live audio.
- **K6**: the phone was locked 25 s mid-call. The caller's inbound track stayed live and unmuted.
- **K8**: full-screen CallKit on the lock screen. Slide to answer, then "More > Open in Canari", then
  the PIN, joined. The bench phone has no device passcode, so no Face ID step showed. An answer
  opened 42 s late lost the call (fixed 2026-12-05: the answer reaches the server at the tap,
  its reading).
- **K8b**: the caller's cancel ended the CallKit ring within a second (`ended (reason=2)`), better
  than the named limitation.
- **The foreground ring** flashed a CallKit banner over the in-app ring
  ([P3](../../backlog.d/group-calls-roster-resume-and-ios-ring.md#p3---ios-a-foreground-ring-flashes-the-callkit-banner-over-the-in-app-ring-because-the-server-still-sends-the-voip-push)).

**Operator actions (the owner's):**
- **Play Console**: Android 14+ grants `USE_FULL_SCREEN_INTENT` by default only to calling and alarm
  apps; the App content -> Full-screen intent declaration must say "calling". Without it the ring
  degrades to a heads-up banner (the log line says so).
- **App Review**: the 1.5.2 notes answer the 2.5.4 refusal of 2026-08-31 - Canari places audio calls,
  and a VoIP push rings a locked iPhone on CallKit; attach a video of it.
- **Dev secrets**: the three `DEV_APNS_VOIP_*` repository secrets - DONE, set 2026-10-23 (this line said "absent" until 2026-11-14); a pre-release on dev rings a VoIP device.
- **No new Apple entitlement and no VoIP certificate**: PushKit and CallKit need none, and the `.p8`
  auth key is team-wide. The production key has never sent a VoIP push: the first K7 proves it signs.

**Still open:** `didInvalidatePushToken` tells the server nothing (the next APNs `410` clears it).

**A VOIP RING CARRIES THE CALL'S MEDIA KIND (2026-11-02, the `1.6.3-alpha.2` bench: a video call rang as audio and the answer joined with the camera off).** `voipRingPayload` takes `hasVideo` from the ring request (`CallsService.ringGroup`, which already holds it for the FCM payload) and emits it as the string `'true'`/`'false'`; `CanariReportVoipCall` reads it like the FCM path (`CanariReportIncomingCall`), sets `CXCallUpdate.hasVideo` and the ringing record, and the answer writes it into the pending accept, which the webview already turns into `incomingHasVideo` and a camera on join (`CallService`, gated by `CALLS_VIDEO_ENABLED`). **B2 is about the BUILD**: a build with the native ring also carries video (`callsCompiled.test.ts` asserts `CALLS_NATIVE_RING_COMPILED` implies `CALLS_VIDEO_ENABLED`), so a ring it announces as video is one it answers with a camera. **The server rule is a second guard**: `assertCallsOpen` refuses a video ring unless `calls_mode = audio_video` BEFORE any push (`calls.service.spec.ts`, code `CALLS_VIDEO_DISABLED`). **Old clients**: an iPhone build predating this reads only the keys it knew (`type`, `groupId`, `callId`, `callerId`, `ringUntil`), so the new value is ignored and it rings as audio, as before; a new build reading a push from an older server finds no `hasVideo` and reads audio. No shim, so no entry in legacy-compatibility. Owed: the iPhone 12 reading in [device-verification](../../device-verification.md#the-voip-ring-announces-a-video-call-as-video---owed).

### An answer from the ring joins on the ring's facts (2026-10-30)

**The defect (1.5.2-alpha.1, Mi 9T, K7 killed and K8 locked).** The ring rang, Answer opened the
app, and the call never connected: both sides ended on "Appel sans réponse". The caller's MLS
`call_invite` is a TRANSPORT frame, and chat-delivery hands a transport frame only to a device online
when it is sent (`TRANSPORT_SKIPPED_OFFLINE`: no row, no push). A phone the native ring reached was
closed by construction, so the invite never reached it - and the answer waited for that invite
(`consumePendingCallAccept`, read only on the invite path) until its 2 min expiry. The iPhone's
CallKit answer took the same path.

**The design: the answer is the whole answer.** Nothing the invite carries is needed to join:
- the conversation, the call, video and the caller came with the server's `call_ring`, and ride the
  answer;
- every rule the invite's admission applies in the app (`calls_mode`, the conversation's permission,
  blocks) the server applied before it rang;
- the room token `acceptCall` asks for first applies them AGAIN and is the authority on lateness: a
  closed window, or a ring the server already recorded as ended (`cancelled`, `answered`, `ended`:
  `call:room:<id>:ring_ended`), is its `410`; a block set since is its refusal - an answer from the
  server, not a guess.

**The native answer is carried by a private intent, never a public URL.** The answer's facts are
the RING'S, recorded natively when it rang, and reach the web view through ONE door,
`pending_call_accept.json`, drained by `read_and_clear_pending_call_accept` (the same command on both
platforms, at mount, on a signed-in resume, on a visible resume still at the PIN gate, and on iOS
when the native handover says an answer waits, `canari:call-accept` -
[below](#the-iphones-answer-never-joined-and-its-decline-never-left-152-alpha2-2026-10-31)):
- **Android** (`CallRingAnswer.kt`): the ring records its facts (group, call, caller, video, the
  instant it rang) under a per-ring nonce in app-private preferences; the Answer intent carries only
  the call id and that nonce as extras, its data the plain conversation link. `MainActivity`
  (`onCreate` on a fresh launch, `onNewIntent`) checks the nonce, forgets the record and writes the
  file from the RECORDED facts with the instant of the tap, atomically. A dismissed or ended ring
  forgets its record (`cancelIncomingCallNotification`, `retireTakenOverNotifications`).
- **iOS**: CallKit's answer writes the file natively; the link it opens is navigation only.
- **A link navigates and never answers**: `hooks.client.ts` reads no answer from a URL, whoever
  opened it (a parameter that looks like one is logged and ignored).

`pendingCallAccept.ts` then hands the intent to the session AT ONCE - as soon as it is held and
`CallService` has registered, whichever comes second - and the call screen shows, connecting. Until
1.8.4 it held the intent until the session's WHOLE catch-up (`ConnectionDeps.onCaughtUp`); the join
now waits only for the call's own group to be proven current
([below](#the-answer-joins-on-its-own-group-184-2026-11-28)). The file carries the native instant
of the tap (`acceptedAt`); an entry without one is no answer, so a replayed intent is never stamped
fresh on drain.

`CallService.answerFromSystemSurface` takes the intent and joins: the same call already past
`incoming` (a duplicate answer) - nothing, logged at debug; already ringing the same call (the invite
did arrive) - accept it; the ENDED summary - cleared first; in another call - dropped, logged WARN
(only the user may drop a live call); otherwise the call's facts are set, the state is `incoming`,
and `acceptCall` runs. An invite that does arrive afterwards meets the call it already is
(`yieldToOrAnswerBusy`: same callId, ignored).

**One clock exists, and it decides nothing the server decides.** `MAX_PENDING_AGE_MS` (2 min from
the native tap) bounds how long a drained tap may wait for a session to register; whether the call
can still be joined is the room token's answer alone. A sibling device answering after this one
gets the `410`: the answering device asks for its token BEFORE it ends the ring as `answered`.

**Two shapes rejected.**
- *The answering device asks the still-ringing caller to resend the invite.* A new proto frame, a
  round trip before the join, and callers on any earlier build never answer it - for an invite whose
  content the callee already holds.
- *The server keeps the invite for exactly the devices it rang.* The server would have to classify a
  ciphertext as an invite (it cannot read it) or take a new per-device durability flag, and a stored
  invite outlives its call unless something else expires it - a second ledger for what the ring
  already said.

**Covered by** `CallService.p2p.test.ts` ("an answer on the native ring, no invite ever delivered":
the real gate and the real `acceptCall` - the screen at once, then the room token once the group is
current, then the answered frame and the socket; a `410` toasts and starts nothing; a duplicate
starts nothing; a hang-up during the wait asks nothing), `CallService.answerFromRing.test.ts`,
`pendingCallAccept.test.ts` (handed over at once; no instant, no answer; a link never answers - only
the native drain records one), `initializeConnection.test.ts` (the catch-up signal fires after the
settle and the fetch), `calls.service.spec.ts` (the `410` once the ring ended, the sibling case) and
the text pins in `incomingCallScreen.test.ts` (the nonce, the private file, no answer in a link).

### The answer joins on its own group (1.8.4, 2026-11-28)

**The reading (owner's Android, 1.8.2, 2026-11-27).** Answer tapped on the ring of a phone resumed
from the background: the answer reached the page about 0.8 s after the tap, then waited **10.7 s**
for `onCaughtUp` - a pull of 180 frames of other conversations and a 7.8 s drain, then a second,
empty pull owed behind it (the first had been listed on a link the reconnect replaced) - before the
setup's own 2.3 s. The call screen appeared only then, after the conversation the link opened.

**What the join needs.** The media keys are the call conversation's `exportSecret` at its current
epoch, and the "answered" notice is sent in that group. No frame of another conversation changes
either. So:

- **The screen at once (A1).** `pendingCallAccept.ts` hands the intent over as soon as the session
  registered its handler; `answerFromSystemSurface` sets the ring's facts (caller from the push,
  name and avatar from the local cache, `resolveCallPeers`) and `acceptCall(..., { awaitCallGroup:
  true })` goes to `incall` - the full screen, `connecting` - before anything is awaited. A hang-up
  from that screen ends the wait.
- **The join on its own group (B1).** `services/callGroupCurrent.ts` waits for ONE proof: once MLS
  is up (`whenMlsReady`), the delivery service's `activeEpoch` for the group is read
  (`getGroupServerStatus`), and the proof is `epoch-reached` - this device HOLDS the group
  (`getLocalGroups()`) at exactly that epoch. Nothing else proves it:
  - **A caught-up session is no proof.** In a steady state the session is already caught up while
    the call group can still be behind (a commit the push woke the app for, not yet pulled).
  - **Drained is not current.** "Applied everything listed on this link" says nothing of a commit
    the listing did not carry. The one exception is a server that answers WITHOUT an epoch (a build
    predating the field): a held group drained on this link is accepted as `drained-no-server-epoch`.
  - **A commit of OURS is "something coming"** (`IMlsService.ownCommitState`). One `in-flight` (the
    scheduler's `isCommittingIn(group)`: staged, sent, being merged - alone, or as one member of a
    batch of Adds, in which case it reads in-flight until the WHOLE batch's hold ends, not only its
    own merge) settles by itself and wakes the wait. One `unresolved` (kept, its outcome unknown) is settled by nothing before the next send or
    reconnect, so the wait ASKS its settlement (`settleUnresolvedCommits([group])`) once per state of
    the facts; still unresolved after it, the wait ends (`CallGroupCommitUnresolvedError`). While one
    stands, no pull and no verdict. Our own staged commit leaves the local epoch BELOW the server's
    once the server accepted it, until `mergeAccepted`; a local epoch ABOVE the server's is an
    external join of ours in flight (openmls merges it as it builds it, so the group is held at
    `base + 1` before the gate answers: `ownCommitState` reads it `in-flight` since 1.8.7), or a
    server epoch read before the frames moved the group, read again at once
    ([1.8.7](#the-status-read-carries-the-servers-epoch-187-2026-12-04)).
  - **The epoch line is logged only when the pair `local/server` changes**, not at every frame.
- **Arm, then check.** Each round REGISTERS its waiters first - a frame of the group applied, or a
  commit of it settled (merged or cleared: `runCommitUnderMlsLock` wakes the same waiters, since our
  own accepted commit is merged outside the queue, `whenGroupFrameApplied`); a pull's end
  (`whenGroupDrained`, armed only on a group not drained now, read silently through
  `groupDrainedNow`); a connection's catch-up (`whenNextCatchUp`) - THEN reads the facts, every one
  after the round's last await. A frame applied while the commit state is read is the round's first
  event, never lost, and no verdict stands on a fact read before an await. None is a clock.
- **Offline is a wait, never a failure.** While the gateway socket is down (`isWsOpen`) the wait
  asks nothing - no pull, no settlement - says `network` to the screen, and waits for the reconnect's
  catch-up, which reads the server's epoch again. A step the link dropped under - a pull, a
  settlement, a commit-log read - is no answer either: it is asked again once the reconnect's event
  comes, whatever that listing changed.
- **When the facts disagree and nothing is coming, the wait ASKS.** The server's epoch unreadable
  (`error`, `absent`), or the group at another epoch than the server's (or not held) with nothing
  more coming from the mailbox: drained on this link, or never listed on it with no pull running or
  owed (`IMlsService.mailboxListing() === 'unlisted'`: the boot pull refused a page, a 502). That is
  carried as a fact, never inferred from "not drained", which a failed pull also leaves. The wait
  asks a pull for the group (`IMlsService.pullForGroup`, which says whether it LISTED the mailbox on
  this link or was `incomplete`) and reads everything again at its end. One ask per state of the
  facts (`local/server`). A pull that ended before the listing while another is running or owed
  was SUPERSEDED, not failed: nothing is counted, and the ask waits for that pull's end. One that
  could not list the mailbox with the link up and nothing pending FAILED: said at WARN, asked again
  at once, and a second such one in a row ends the wait (`CallGroupUnlistedError`). One that came
  back incomplete because the link went down counts for nothing.
- **A known limit: the pull is the session's.** `pullForGroup` goes through the single-flight pull,
  which lists only once a pull in flight or a drain has ended (`owePull`) - the pull and the drain
  overlapping is the defect that rule deletes, so it is not relaxed here. What the wait no longer
  does is wait for the drain AFTER the listing ([below](#the-pull-the-wait-asks-ends-at-its-listing-186-2026-12-03)).
- **A group drained BELOW the server after a complete pull is caught up from the commit log
  first** (`IMlsService.catchUpFromCommitLog`): rung 1, under the MLS lock, the same first step a
  refused commit takes (`replayAndRecord`, held behind a refused backlog), its own books marking the
  epoch gap and un-marking it on a heal. The post-commit fan-out to this device is best effort, and
  `GET /groups/:id` can read N+1 before the fan-out row exists: the log has the commit the mailbox
  lacks. Healed, the facts are read again; held, the wait asks a pull of its own and replays once
  more; only a replay the log ANSWERED and could not heal (holed, pruned below its floor, a commit
  that will not apply) is `behind`, and only that one keeps the mark. The failure is classified AT THE THROW, by type: a
  request that got no answer (`isTransportFailure`), or an answer that is no verdict - a 5xx, 408,
  429 or a page the edge wrote (`isTransientAnswer`, the session's one rule, shared with the token
  refresh's `TransientAnswerError`) - is `unreachable`, which takes the mark back - a mark left on a failed fetch would
  have the sync watchdog forget the group 45 s later - and is a wait offline,
  `CallGroupLogUnreachableError` online. The gateway's refusal of the log (a 403, 404, 410) or a local fault (a
  commit that would not settle, merge or persist, a log that would not parse) is an answer:
  `still-behind`, said at ERROR, the mark kept for rung 2
  (`BaseMlsService.commitLogCatchUp.test.ts`).
  more; only a replay that cannot heal is `behind`.
- **A state that held across a complete pull, with nothing of ours coming, is an ANSWER**, typed
  (`CallGroupUnprovenError`, carrying both epochs), and the call fails visibly - the toast, the
  server's ring-end, the call ended with no MLS frame:
  - **behind** (`CallGroupStuckError`: numeric epochs, local < server, held, and the commit log
    could not close the gap) - ERROR, toast `call_group_not_current`. The gap stays where rung 1's
    books put it, for the sync watchdog's ladder. **The call path never marks a gap by hand and never
    repairs destructively**: nothing is forgotten, re-added or rejoined from here, so no rekey can
    happen in the middle of a call because of it.
  - **ahead** (`CallGroupAheadError`) and **not held** (`CallGroupNotHeldError`, a numeric epoch or
    none) - ERROR, toast `call_group_not_current`.
  - **the server's epoch unknown** (`CallGroupEpochUnknownError`), **unlisted**, **a commit of
    ours still unresolved** (`CallGroupCommitUnresolvedError`) and **the commit log unreadable with
    the link up** (`CallGroupLogUnreachableError`) - WARN, toast `call_group_unreachable`.
    ours still unresolved** (`CallGroupCommitUnresolvedError`) - WARN, toast `call_group_unreachable`.
    An unreadable epoch is never "stuck" and never reaches any repair.
- **The ways out, and only these:** the proof; an answer above; the user's hang-up; the caller's
  hangup frame ending the call (`handleCallSignal`); the session ending (sign-out, account switch,
  client destroyed, or not the one MLS came up on). No timer, and no room-token `410`: the token is
  asked once, at MLS ready, and its refusal ends the call through the setup's ordinary failure.
- **What the screen says while it waits.** The connecting line names the wait
  (`CallService.connectingWaitsFor`, `callStatusText`), from the LINK's state:
  `call_connecting_waiting_network` while the socket is down, `call_connecting_waiting_conversation`
  while the group catches up - never a bare "connecting" over a silent wait.
- **The invite carries no epoch**, nor does the ring's push. So the callee cannot know which epoch
  the caller derived its keys at; the server's `activeEpoch` is the only statement of "current" there
  is, and a commit landing between the caller's derivation and the callee's read is the race every
  join had before, unchanged (the keys are re-derived at the next epoch by both sides).
- **A group behind is served first.** Once MLS is up the group LEADS the drain
  (`MlsPerGroupScheduler.leadGroup`): its frames, in their own order and tier order, are picked
  before any other bucket's. A frame a commit holds back stays held back. The round-robin index
  FOLLOWS ITS BUCKET: `pruneEmptyKeys` shifts it down for each emptied bucket below it. The lead ends
  with the wait, or earlier (below).
- **The answer joins on the session's CURRENT client, and only its own account's.** `CallService`
  reads its client at each use from the session's holder (`new CallService(() => ensureMls(), () =>
  userId || null)`), and the wait reads it only once MLS is up, checked against the one
  `setMlsReady` recorded (`mlsReadyClient`). An answer given at the PIN gate whose login is retried
  on a new client joins on the live one. The client is returned ONLY while the session holds the
  account the service was built for, and until the service is retired: otherwise the read throws
  `CallServiceRetiredError`, so a hangup or a key derivation of account A's call never leaves as
  account B. `initServices` RETIRES the replaced service (`CallService.retire`): its call ends
  locally - no notice, no record, no presence - and its held hangup notices are dropped.
  **THE SERVICE IS ENSURED WHEN A LOGIN GOES LIVE, NOT ONLY ON THE SHELL'S MOUNT** (defect D1, found by
  the group-call readings of 2026-12-14): a sign-out then a sign-in as ANOTHER account in the same
  process left the session holding account A's service - the shell rebuilds it on a mount, or on a
  user id appearing off the login routes, and a login run from `/login` does neither - so answering
  a call threw `CallServiceRetiredError` ("the session holds another account"). `ensureCallService`
  (`useChatSession`) is keyed on the (client, account) pair and runs from `initServices` AND from
  `setIsLoggedIn(true)`; a service not yet bound to an account (built before the login) is kept, since it
  may hold a ring. The native-answer handler reads the session's CURRENT service when it acts, so
  nothing captures the old one. 1:1 and group calls share this path, hence one fix
  (`callServiceAccountSwitch.test.ts`).
- **The native ring is the leader's.** Only the leader tab drains the native answer file
  (`drainNativePendingCallAccept`; an undecided election is waited for): a follower leaves it for the
  leader, which reads it on its next drain, on the native event, or when it takes the lead
  (`onLeaderTabChanged`). A follower that holds an answer anyway drops it at ERROR, toasts
  `call_answer_not_joinable_here` and ends the call's ring. The pending gate holds ONE answer: one of
  another call is refused while the first is fresh, and a sign-out drops it
  (`clearPendingCallAccept` in `forgetAccount`).
- **Only the keys and the "answered" notice wait for the proof.** The room token, the ICE servers
  and the microphone start once MLS is up (`wait.mlsReady`), in parallel with the group wait. The
  notice leaves once the token is in hand AND the group is current.
- **A hang-up during the wait.** The screen and the record are immediate. The MLS hangup notice is
  HELD behind the same proof (`held until its group is proven current`), and the group gives up its
  LEAD on the drain at once (`CallGroupWait.releaseLead`). The notice leaves at the proof, or is
  DROPPED (`dropHeldHangupOnEnd`) when a hangup frame that ENDED the call for everyone reaches this
  page - the 1:1 caller's, or in a group call the caller's that ends the ring for all
  (`groupHangupEndsRecord`); another member leaving ends nothing and our notice stays. A notice whose
  proof failed is said `not sent` at ERROR (WARN for a session end). The server's `call_ring_end` is
  a native push that never reaches a page, so it is not a drop signal.
- **No ghost ring.** Every call this service ended is remembered for the session (`endedCallIds`):
  the invite of such a call, still queued behind the answer, is refused.
- **Nothing outlives the wait.** Every waiter it registers is removable through an `AbortSignal`, one
  controller per round (never `AbortSignal.any`, absent from the WKWebView of iOS before 17.4). Its
  `proof` and `mlsReady` carry a handler from birth: a wait stopped before MLS is up leaves no
  unhandled rejection. A sign-out rejects the parked catch-up and MLS-ready waiters.
- **A session that ends under the wait is no call failure**: `CallGroupSessionEndedError`, the call
  set aside with no toast and nothing sent through a client that is gone.

**Why the epoch is a proof.** Every accepted commit advances the server's `activeEpoch` under its
lock (`baseEpoch == activeEpoch`), so a local epoch equal to it has no commit left to apply, and
`exportSecret` there is what every member at that epoch derives.

**Measured where.** The `[CallAccept] timing:` lines, each in ms after the native tap: the intent
recorded, handed to the session, the call screen asked for, the call screen shown - once per shape,
`full screen` or `banner` (the PIN lock) - the setup started (MLS ready), the keys allowed, the room
joined; `[Call] timing: group ... current (<proof>) after N ms`; and the `E2E proven` line carries
the same suffix. `connect_ms` now includes the wait.

**Covered by** `callGroupCurrent.test.ts` (the proof; a caught-up session no proof; a pull asked when
drained below, ahead, unread or not held; the commit log replayed before any `behind` - healed it
proves, held it pulls and replays once more, unhealed it is the answer; each answer typed - ahead,
not held with or without a server epoch, epoch unknown, two incomplete pulls with the link up; a
commit of ours in flight waits, one unresolved is settled once and ends the wait if it stays; arm
then check - a frame applied during the commit-state read; offline waits and says `network`, the
socket back proves, a pull cut by the link counts for nothing and is asked again after the reconnect
even when it changed nothing, a settlement or a commit-log read cut by the link waits and is asked
again, a log unreadable online is never `behind`; a failed listing with nothing pending asks a pull; stops, unhandled rejections, the
current client read once MLS is up), `mlsPerGroupScheduler.leadGroup.test.ts` (the lead; the frame
and commit-settle events; removal; the round-robin index), `BaseMlsService.groupDrained.test.ts`,
`mlsReadiness.test.ts`, `pendingCallAccept*.test.ts` (one pending answer, never overwritten by
another call, dropped at sign-out; a follower leaves the native file, the tab taking the lead reads
it) and `CallService.p2p.test.ts` (the setup before the proof and the keys after; held, dropped and
kept hangup notices; no ghost ring; the stuck failure after the commit log, no frame sent; the
PIN-gate answer joining on the retried login's client; a follower dropping its answer and ending the
ring; a service retired mid-call, or under another account, sending nothing as it; a session end
with no toast; the screen timed per shape). **Owed:** the reading in
backlog (entry deleted 2026-12-12).

### The pull the wait asks ends at its listing (1.8.6, 2026-12-03)

**The chain.** The 1.8.4 answer shows the screen at once and joins on the call group's proof, but
when that proof needs a pull, `IMlsService.pullForGroup` awaited `fetchPendingMessages`, which
settles on `runPull`'s LAST line: `settleMailbox()`, the drain of EVERY conversation's frames (and,
when the ask was owed, the owed pull's `done` as well). So a group behind the server still joined
after the whole catch-up (`BaseMlsService.ts`, `pullForGroup` / `runPull`), though `runPull` already
wakes `whenGroupDrained` waiters at the listing ('mailbox listed') and the call's own group leads
the drain.

**The cut.** `fetchPendingMessages` is now `askPull(...).done`; `askPull` returns the pull's two
ends, `listed` (the listing landed or failed: `runPull`'s `onFetched`, or the owed record's
`fetched`) and `done`; at a cold start the boot pull the seeding hold owes has its own `listed`, settled from the pull the release issues (an ask during the hold used to wait for the whole drain). `pullForGroup` awaits `listed` only, then answers `listed` / `incomplete`
from `mailboxListedOnThisLink()` as before; the group's own idleness is the wait's next event
(`whenGroupDrained`). No clock, no new state: the two promises already existed for the group
barrier (`waitForGroupQueueIdle`).

**Measured** (vitest, `BaseMlsService.groupDrained.test.ts`, both cases FAIL on the old code and pass now): with another conversation's frame queued and never applied, `pullForGroup` answers `listed` at once (before: it never answered); asked behind a running pull it answers at the owed pull's listing. **Read on a device (Mi 9T, `1.8.7-alpha.2`, 2026-12-04): PASS** ([device verification](../../device-verification.md#the-mi-9t-and-web-readings-of-2026-12-04-187-alpha2-the-call-wait-reads-the-server-epoch-the-back-link-after-a-share)): with the call group behind the server the wait logs `the server's is N`, `a pull is asked for it`, then `current (epoch-reached)`; with other conversations' frames in the mailbox it ends BEFORE `[QUEUE] Drain complete`, and with the call group's frames alone about 0.45 s AFTER it, at `no longer leads the drain` (the wait's next event is the group's own release, not the mailbox's end).

### The status read carries the server's epoch (1.8.7, 2026-12-04)

**The reading** (Mi 9T, `1.8.7-alpha.1`, [device verification](../../device-verification.md#the-mi-9t-readings-of-2026-12-04-187-alpha1-the-share-round-trip-the-back-link-the-notifications-filter-an-unnamed-group-and-a-call-answered-from-the-ring)):
every answer on the ring logged `the server sends no epoch - a drain on this link decides` and
resolved `current (drained-no-server-epoch)`, on a server that sends `activeEpoch`. The 1.8.4
design's own proof (`epoch-reached`), the wait's own pull and the AHEAD check had never run on a
real server: `MlsDeliveryApi.getGroupServerStatus` built its `GroupMeta` without the epochs while
`getGroupMeta`, reading the SAME answer (`readGroupRow`), carried them - two mappings of one row,
drifted. `callGroupCurrent.test.ts` mocks the status WITH an epoch, so nothing met the mapper.

**The cut.** ONE mapping, `groupMetaOfRow` (`mlsDeliveryApi.ts`), for both readers. Its return type
is `GroupMeta` with every field REQUIRED (each said, a value or `undefined`), so a field added to
`GroupMeta` does not compile until it is mapped. The epochs are numbers or `undefined`, never 0 for
"not sent"; `baseEpoch: null` is the server's "no base published". Pinned on the delivery API itself
(`mlsDeliveryApi.groupStatus.test.ts`), with a row shaped as `groups.controller.ts` `getGroup` sends
it, for both readers.

**What going live changed, consumer by consumer** (`getGroupServerStatus` now also carries
`activeEpoch`, `baseEpoch`, `kind`):

- **The discovery sweep** (`actions.ts`), **the absent-group reconcile** (`groupLifecycle.ts`), **the
  re-add seam** (`recovery.ts`) and **the rename sweep's server clock** (`serverGroupConversation.ts`)
  read `deletedAt`, the distribution ids and `serverNow` only: unchanged.
- **The call wait** (`callGroupCurrent.ts`) now proves by `epoch-reached`; `drained-no-server-epoch`
  is left to a server predating the field, as designed. Local and server epochs are the same count of
  the same group (the commit gate's `baseEpoch == activeEpoch`, +1 per accepted commit; `get_epoch`
  is an `f64`, never a `BigInt`). Two states would have been judged wrong once live, fixed at the
  cause:
  - **An external join of ours in flight** is held at `base + 1` before the gate answers (openmls
    merges it while building it), ABOVE the server, and it ran outside the commit lock, so
    `ownCommitState` read `none` and a complete pull would have ended the wait `CallGroupAheadError`.
    It is now `in-flight` while its verdict window is open (`externalCommitVerdict.ts`, the fact the
    Welcome handler already reads) and, for a group NOT held, while its flight runs (between two
    attempts the refused state is dropped and the next build is coming; a held group's flight builds
    nothing). The window's close and the flight's end wake the group's `whenGroupFrameApplied`
    waiters (`MlsPerGroupScheduler.noteGroupCommitSettled`). The wait reads it whether or not the
    group is held, so a join between attempts is not judged `not-held`.
  - **No proof while a commit of ours stands** (review of #4436). `epoch-reached` was returned before
    the commit state was consulted: a commit staged at the server's epoch moves the group a moment
    later, and a join built on base N, held at N+1 unanswered, matches a server another member's
    commit moved to N+1 - the gate then refuses the join and the keys came from a fork. The proof
    (and `drained-no-server-epoch`) now needs `ownCommitState === 'none'`. An `unresolved` commit blocks it
    too, at equal epochs: its outcome is unknown and it may still land. The cost, named: a
    settlement that throws (not a session end) with the link up, or leaves the commit unresolved,
    now ends the call `CallGroupCommitUnresolvedError` where the wait used to prove - deliberately,
    since keys taken at an epoch an unresolved commit of ours may move are not proven.
  - **A server epoch read before the frames moved the group** (two commits applied in one wake carry
    it past the epoch read) read as AHEAD: a WARN and a needless pull before the next read healed
    it. A state above the server with nothing of ours coming is now read again at once, once per
    state; only one that holds across that fresh read is said and judged.
  - **No group the strict gate cannot replay** (production, read only, 2026-12-04): of the 500 live
    `dm_groups` rows, every one with an epoch above 0 has its commit log's top row at
    `activeEpoch - 1` (424 conversations, 28 key groups, 26 "Mes notes"; the other 22 are at epoch 0
    with no log). No live group carries a counter the pre-strict-gate bypass fast-forwarded
    (`messaging.service.ts`, `validateCommit`), so a device one commit behind always finds the row
    rung 1 replays. The 34 tombstones are at epoch 0 or have no log rows; no call reaches them.
  - The wait's own pull and the commit-log rung 1 run as designed: a pull only when the mailbox is
    quiet (no race with the drain), rung 1 only for a group drained BELOW the server after a listed
    pull, and only a log that answered and could not heal keeps the gap's mark for the watchdog.

**Read on a device (Mi 9T, `1.8.7-alpha.2`, 2026-12-04): PASS** ([device verification](../../device-verification.md#the-mi-9t-and-web-readings-of-2026-12-04-187-alpha2-the-call-wait-reads-the-server-epoch-the-back-link-after-a-share)): with the call group behind the server the wait logs `the server's is N`, `a pull is asked for it`, then `current (epoch-reached)`; with other conversations' frames in the mailbox it ends BEFORE `[QUEUE] Drain complete`, and with the call group's frames alone about 0.45 s AFTER it, at `no longer leads the drain` (the wait's next event is the group's own release, not the mailbox's end).

### A decline on the ring reaches the caller (2026-10-30)

The native Decline (`CanariNotificationActionReceiver.handleCallDecline`, which `IncomingCallActivity`
fires too, and CallKit's `performEndCallAction`) only stopped the local ring: the caller rang its whole
minute. It now sends the frame the in-app Decline sends - `CallMsg { hangup, end_reason = DECLINED }`
(`build_call_hangup_app_message`, `proto_fields.rs`), encrypted by the background MLS path and posted
ONCE (`sendTransportFrameNow` / `CanariSendCallDecline`): silent, not durable, never through the
outbox mirror, because a hangup replayed after its call ended means nothing. A failure is logged and
the caller rings out, as before. Calls are 1:1 (lot 1), so declining and ending the caller's ring are
one act.

**On iOS an End after Answer ends the call for real.** CallKit's End on a call already answered
removes `pending_call_accept.json` if it names that call (`CanariCancelPendingCallAccept`), so the web
view joins nothing later, and sends the same hangup. No in-memory intent can exist to cancel: the
page is told of the file only at the handover, queued behind the `AnsweredElsewhere` ends that
activation makes (`CanariTellPageOfPendingCallAccept`), so no End can follow a drain.

**The background MLS model the decline inherits.** It is the quick-reply send path, unchanged:
`encryptQueuedMessages` -> `send_messages_background_with_key` under the MLS state lock, the state
saved BEFORE any ciphertext leaves, a group whose staged commit is unsettled held (`commit-pending`).
Two consequences, both a DROP and never a queue: a held group, or a save refused because the
foreground guard is live (`background_write_mls_bin_compare_and_swap` refuses while the foreground
heartbeat is fresh, the whole batch discarded), sends no decline - logged, and the caller rings out
its window. A queued hangup could outlive its call, which is why none is queued.

**Not covered:** the callee's OTHER devices still ringing natively keep ringing to the window
(`ring-end` needs a session token a receiver does not hold); an in-app sibling stops on the hangup,
and a sibling's later answer is refused by the room token (`410`).

**Owed on hardware:** K7/K8 Answer joins on the Mi 9T (including a process death between the ring
and the tap) and on the iPhone (CallKit); an Answer from a warm app still at the PIN gate; CallKit
End after Answer joins nothing and ends the caller's call; Decline from the Android ring and from
CallKit ends the caller's ring at once and files "declined". The Objective-C and the JNI/FFI are
uncompiled here (the iOS CI job is the Objective-C's first compiler).

### The iPhone's answer never joined, and its decline never left (1.5.2-alpha.2, 2026-10-31)

**The readings** (iPhone 12 on TestFlight `1.5.2-alpha.2`, dev, the Mi 9T calling on alpha.1).
K7 (app killed, Answer on CallKit, then the PIN) and K8 (locked, slide to answer, Face ID, the PIN)
both landed on the feed: the server saw the device come online and no call-service socket nor room
token for the call, which rang out `cancelled`. The CallKit Decline of a killed app, and the End
right after an Answer, logged `encryptQueuedMessages: ok=false` and the caller rang its minute.

**One fact behind both: PushKit launches a killed app in the background, and WKWebView loads its
page `visible` and keeps it so.** The syslog shows it every time: `view visibility state changed
0 -> 1` at the launch, `setIsInBackground: 1` 50 ms later with no change back, and the next
visibility change only when the app, having been active, left (`1 -> 0` at 02:55:03 in K7). So:
- **No drain after the Answer.** The page mounted 1.5 s after the PushKit launch, before the ring;
  the Answer wrote the file 30 s later and the app came to the front, and no `visibilitychange`
  fired - the two resume drains never ran. The file sat on disk until the NEXT process's mount
  drained it, minutes stale (FSEvents: written 02:53:15, read 03:02:02). In `1.5.2-alpha.1` the
  Answer's deep link carried `acceptCall`, and `onOpenUrl` fires whatever the visibility: #2765 made
  the link navigation-only, which removed the one trigger that did not depend on a transition. Not
  a regression from 1.5.1, where CallKit was compiled out.
- **The decline's write refused.** At the PIN gate the page's 10 s foreground heartbeat ran (it is
  paused only by `hidden`), so the guard was always fresh, and `background_write_mls_bin_if_unchanged`
  refused the hangup's ratchet save; a batch whose save is refused hands out no ciphertext. The MLS
  state is NOT sealed behind the PIN: the background copy of the device key is in the Keychain
  (`AfterFirstUnlockThisDeviceOnly`), exactly what the extension and the quick reply use. Rust's
  reason does not reach the syslog, so this is read from the timings (the guard lives 30 s; the
  decline came 12 s and the End 10 s after the launch's mount) and the absence of every other cause's
  line; the native line now carries Rust's reason.

**The fix, at each cause.**
- **The native side tells the page at the handover.** The `didBecomeActive` observer that ends every
  CallKit call `AnsweredElsewhere` then queues, on the same main queue, `CanariTellPageOfPendingCallAccept`:
  if the file exists (a stat), the page gets `canari:call-accept` and drains it
  (`listenForNativeCallAccept`, `pendingCallAccept.ts`; a repeated event reads an emptied file); a
  page not loaded yet drains it at mount. NOT at the Answer: until the app is active a CallKit End
  may still cancel the answer, and the page must not hold it then. "The page was told" is logged in
  the completion handler, once the page ran the dispatch. Android tells a live page the same way
  when `MainActivity.onNewIntent` takes an answer (`pushCallAccept`): a warm activity already
  visible at the PIN gate sees no visibility change either.
- **The heartbeat holds the guard only over a loaded manager** (`heartbeat_foreground_guard`,
  `concurrency.rs`). The guard protects the state a foreground manager holds in memory; before a
  login there is none, and the login's read marks the guard itself first. Whether a manager is
  loaded is a fact this process holds (`live_manager_flag`), where `visibilityState` is the
  WebView's opinion. No change for a signed-in page.

**A server-side typed decline was weighed and not taken.** The hangup CAN be sealed without the PIN
(the background key above), so a second, cleartext path for the same act would be a fallback beside
a primary path that works, and one more fact handed to the server in clear.

**CallKit shows the answered call as connected ("Canari audio - 00:03") while the caller still
rings: accepted.** `CXAnswerCallAction` is fulfilled at once. The join waits on Face ID, the open
and the PIN - an unbounded human step - and an action left unfulfilled is failed by CallKit on its
own deadline, which would end the call under the user; the screen is the callee's own, the caller's
ring is true, and the handover ends the CallKit call the moment the app is in front.

**Named limitations.**
- A page that MOUNTS between the Answer and the activation (a launch slower than the ring) drains
  the file at mount, so an End in that window removes the file but not the held answer. Not
  observed: the page mounted 1.5 s after each launch.
- **A launch that signs in by itself still refuses the Decline.** Biometrics with no prompt due, or
  "stay signed in" on a hardware-held key, load a manager in the background; that page holds the
  guard, correctly, and the hangup's write is refused (`ok=false (... foreground active ...)`). The
  fix is to send the decline through the loaded manager
  ([backlog](../../backlog.d/group-calls-roster-resume-and-ios-ring.md#p2---a-callkit-decline-is-still-refused-for-a-user-whose-launch-signs-in-by-itself-review-of-2782-2026-10-31)).
  And with the guard released at the PIN gate, an old-PIN recovery's blind install can erase a
  background write made during its PIN check
  ([backlog](../../backlog.d/mls-state-ownership-native-checkpoint-and-resume.md#p2---an-old-pin-recovery-installs-bytes-it-read-before-the-pin-check-with-no-compare-under-the-lock-review-of-2782)).

**Owed on the iPhone** (TestFlight with this change, against dev, **the app unlocked by its PIN -
neither biometrics nor "stay signed in"**, which sign in in the background and are the limitation
above; one more Decline reading with each of those names it): K7 and K8 join after the PIN -
`[CanariCallKit] an answer waits - the page was told`, then a room token for the call and the
call-service socket on the server; the Decline of a killed app ends the caller's ring at once -
`decline call=... sent=1` and the caller's record `declined`; the End right after an Answer joins
nothing AND ends the caller's ring the same way. Any `ok=false` now names its reason.

### An open app at the PIN gate rang nothing (1.5.3, 2026-10-31)

**The reading** (Mi 9T, a local debug build of `1.5.2-alpha.3`, dev). Canari open in front, on the
PIN keypad: the server's `call_ring` arrived and was dropped by the foreground guard of
`onMessageReceived` (`App in foreground -> MLS handled by the foreground (WS), skip background
processing`, which exempted only `form_reminder` and `social`), and `showIncomingCallNotification`
had a second `isInForeground` return behind it. The page logged `[CallView] held under the PIN lock`
and nothing else: the callee saw the keypad while the caller rang out. In production since 1.5.1.

**The cause: "the app is in front" was read as "the page rings".** The page rings from the caller's
MLS `call_invite`, a transport frame the server hands only to a device whose gateway socket is open
when it is sent (`TRANSPORT_SKIPPED_OFFLINE`). The socket opens after the unlock (`[WS] Opening
connection` follows `Salt asked while the keypad was up`), so a page at the PIN gate is offline to
the server: no invite, no in-app ring - and the native ring stood back for it anyway. The iPhone had
the same two standbys (`CanariReportVoipCall` ended a VoIP push at once, the FCM `call_ring` branch
returned, both on `canari_ios_is_in_foreground()`).

**The fact carried instead: whether the page holds the gateway socket** (`page_ring.rs`). The page
states it at the one seam that holds its socket - the setter of `TauriMlsService.ws`, which every
open, close, pause, zombie kill and `pagehide` release already goes through - with the synchronous
command `set_page_gateway_socket`; a change is reported, a repeat is not. Each `TauriMlsService`
instance states it under its own holder id, and the page rings while ANY holder holds a socket: two
instances that overlap (an account switch) cannot erase each other's statement. A document that
starts loading voids every statement (`on_page_load`, `PageLoadEvent::Started`): a new page holds no
socket, whatever the last one said or failed to say; on iOS a dead web content process clears them
too, before the reload its handler asks for (`on_web_content_process_terminate`). The native ring
reads it next to the platform's own fact:
`foregroundPageRings()` (Kotlin, `isInForeground && nativePageRingsInApp()`) and
`CanariForegroundPageRings()` (Objective-C, through `canari_ios_page_rings_in_app`). The foreground
guard of `onMessageReceived` lets `call_ring` through - a ring touches no `mls.bin` - and the ring
itself is the one place that decides. So:
- **a signed-in page in front** holds the socket: the native ring stands back and the overlay rings
  from the invite - one ring, as before;
- **a page at the PIN gate** holds none: Android posts the CallStyle ring (a heads-up on a phone in
  use), the iPhone reports to CallKit and leaves it ringing. Answer goes through the private answer
  of [the ring's facts](#an-answer-from-the-ring-joins-on-the-rings-facts-2026-10-30): on Android
  `MainActivity.onNewIntent` takes it and tells the live page (`canari:call-accept`), which holds it
  until the unlock's catch-up; Decline sends the hangup through the background MLS path;
- **an app in the background** rings natively, unchanged.

**Two facts weighed and not taken.**
- *A loaded MLS manager* (`live_manager_in_process`, what the heartbeat guard of #2782 reads). It
  answers whether there is foreground memory to protect, and it outlives its page: the same logcat
  shows a full document load over a warm manager (09:53:23, a navigation to `/chat`) drawing the PIN
  gate at 09:53:25 with the manager still loaded. That page holds no socket and would have rung
  nothing.
- *An in-app ring at the gate with the answer held until the unlock.* The page has nothing to ring
  from - the invite never reached it - so it would need the push handed up to it, and a second ring
  surface for a case the native ring already covers with its answer, decline and caller name.

**The iPhone answers from an active app.** CallKit answered while Canari is already active is
followed by no `didBecomeActive`, so the handover (`CanariHandOverCallsToPage`: end the ANSWERED
CallKit calls `AnsweredElsewhere`, then tell the page) runs from `performAnswerCallAction` itself
when the app is active, after the file is written. Not observed on hardware: whether iOS resigns the
app while its CallKit UI is up. If it does, the activation runs the handover a second time, and that
run finds the answered call already ended and the file drained.

**The handover never ends an unanswered ring the page cannot ring** (review of #2785). It used to
end every CallKit call on `didBecomeActive`. With CallKit now ringing an app in front at the PIN
gate, that ended the call's only ring whenever the app re-activated without an answer: a pull of
Control Center or Notification Center, an expanded banner swiped back, or Canari opened from its
icon while a backgrounded app rang. An unanswered call is ended there only when the page holds the
gateway socket (the overlay owns it); otherwise it rings on, to its answer, decline, `call_ring_end`
or timeout.

**An End between the handover's end and the tell cancels the answer.** The handover ends an
answered call asynchronously, which removes its ringing entry, and tells the page after. A user's End
landing in between used to find no entry, cancel no file, and let the tell hand the answer over. The
answer's facts are now kept past the ringing entry until the tell has run
(`CanariAnsweredUntilTold`), and the End reads them there.

**Named limitations.**
- **A socket counted as held that rings nothing.** The statement is "the page holds an open socket",
  not "the invite will ring". A connection that died without a `Close` counts as held until the
  heartbeat kills it (three missed pings, up to ~30 s), and the server, which considers the device
  offline, skips the invite. An invite at an epoch the page cannot decrypt yet (a commit still to be
  absorbed) reaches the page and rings nothing. In both cases the native ring stood back and the call
  rings nowhere: the gap this fix closes, narrowed to those two states.
- **The narrow double-ring windows.** Two windows: a socket that opens between the push and the
  invite (the unlock below), and an invite that reaches a page whose socket is released just after the
  push stood back. In either, one call may show two ring surfaces, or none, for the length of the
  overlap. The answer covers the double: either surface's answer joins the same call, and its ring-end
  stops the other.
- **The unlock that races the ring.** A PIN entered between the `call_ring` push and the caller's
  invite (sent right after the ring is accepted) opens the socket in time for the invite: the overlay
  rings over a native ring still showing. Both are the same call: the first answer joins it
  (`answerFromSystemSurface` accepts a call already ringing in the page), and the answer's ring-end
  stops the other. Not observed; the window is the invite's latency after the ring. On the iPhone the
  CallKit ring is now ended as the page starts ringing
  ([below](#the-handover-ends-an-unanswered-ring-only-when-the-page-rings-that-call-2026-10-31));
  Android keeps both until the answer.
- **A page at the gate over a warm manager still refuses the native Decline**: the heartbeat holds
  the guard for a loaded manager, as on the iPhone's self-signing launch
  ([above](#the-iphones-answer-never-joined-and-its-decline-never-left-152-alpha2-2026-10-31)); the
  caller rings out its window.

**Covered by** `page_ring.rs` (the statement, the page load that voids it),
`pageGatewaySocket.test.ts` (the command, a refused report logged, the setter reporting changes
only) and the text pins of `incomingCallScreen.test.ts` (the guard lets `call_ring` through, both
platforms stand back on the page's fact alone, the iPhone's active-app handover). **The Kotlin is
not compiled by any gate here and the Objective-C not at all** (the iOS CI job is its first
compiler).

**Owed on hardware.** Mi 9T, Canari in front on the PIN keypad: the call rings (heads-up) -
`app in front with no socket (PIN gate) -> the native ring is the only one`; Answer, then the PIN:
`call answer waits - the page was told`, then a room token and the call; Decline: `decline call=...
sent=1` and the caller's record `declined`. Mi 9T signed in and in front: ONE ring, the overlay -
`the page in front holds the socket -> it rings in-app, skip`, and no CallStyle notification. The
iPhone, in front at the gate: CallKit rings - `voip push with the app in front and no socket`; Answer
logs `handover to the page (answered with the app already active)`.

### The handover ends an unanswered ring only when the page rings that call (2026-10-31)

The second review of #2785 left four P3s, and the review of #2794 five more; all are closed here.

**"The page holds a socket" is not "the page rings this call".** The handover judged an unanswered
CallKit ring by the socket fact, which answers a different question: *will the page ring a call that
arrives now*. A call rung by CallKit at the PIN gate had its invite skipped; the PIN unlock then opens
the socket, and that page rings nothing. A re-activation in that state (Control Center, a banner)
ended the call's only ring. The page now states a second fact, from where it is known: the call its
`CallService` is `incoming` on (`set_page_ringing_call`). It is re-judged on every move of
`callState` AND every write of `currentCallId` (a setter), so it holds whatever order the two are
written in; a change is reported, a repeat is not. The handover ends an unanswered ring only when
`canari_ios_page_rings_call(callId)` says the page rings THAT call; the socket fact still decides
whether the native ring stands back when a push arrives, before any invite exists. Each
`CallService` instance states under its own holder, like each `TauriMlsService`, and one replaced at
an account switch withdraws its call and stops reporting (`retireFromPageRing`, run by
`CallService.retire`, which `useChatSession.initServices` calls).

**A ring the active page takes over ends its CallKit twin.** The handover runs on an activation, and
an app already active sees none: a call rung by CallKit while the page had no socket, then by the
page (the unlock came in time for the invite), rang twice. When `set_page_ringing_call` records a
call the page STARTS ringing, Rust calls the listener `CanariPageStartedRinging`, which copies the id
and, on the main queue, with the app active, ends that call's UNANSWERED CallKit ring
`AnsweredElsewhere` - as the handover would. An answered call is the handover's; an inactive app is
judged at its activation. The listener is REGISTERED by `CanariCallKitSetup`
(`canari_ios_set_page_ringing_listener`), never linked: the Rust library is linked into the
notification extension too, where `canari_push.mm` is not.

**A statement from a previous document is ignored.** A `set_page_gateway_socket(.., true)` sent by
the old document and still in flight across a navigation commit used to land after the facts were
cleared and leave a holder nobody would ever withdraw - a page at the PIN gate counted as ringing,
#2785's no-ring again. **The page MINTS its generation** (round 9 of the review of #2919): its first
native call, as its module loads (`page_ring_document`, in Tauri), moves the generation on, clears
every statement and returns the new value - a dead web content process moves it on too. The
page-load event used to move it, and on Android `onPageStarted` can run after the new page's first
JavaBridge call, so the page could read a stale generation for its whole life. The cost, accepted: a
document that never claims (not the app's page) leaves the last page's facts standing until the next
app page claims. Owed: a reload reading on the Mi 9T, no stale-statement line for the new page.
Asked lazily instead, an old page's first ask could cross a reload and steal the new generation. Every statement names it and waits behind the ones before, so the order
holds while the ask is pending; a statement naming another generation is logged and ignored. A
failed ask is said and asked again at the next statement: the module dies with its document, so any
answer is this document's own.

**A record no longer outlives its call.** `CanariAnsweredUntilTold` kept an answered call's facts
until the tell; a call answered in the background and then ended by `call_ring_end`, by an MLS
hangup or at its deadline, before the app became active, left its record behind. Only the
handover's own end keeps it now (`CanariEndCallKitCallFor(.., YES)`); every other end drops it, since
CallKit sends no End for a call it already ended.

**An answered call is never ended `Unanswered`.** The ring's deadline ended a call answered on
CallKit as `Unanswered` when the app had not been made active in time. By reading, not by
observation: `Unanswered` names a call nobody took, and the phone's Recents likely files it as
missed. The deadline is the server's `ringUntil` on the VoIP ring, and a LOCAL 60 s from the report
on the FCM ring (`kCallRingTimeoutSec`), which only approximates the server's. Such a call is ended
`Failed` now (`CanariEndCallKitCallAtRingDeadline`): past the server's deadline its join is refused
(`room-token` 410), and a session left open would hold a green bar for a call nobody can join. Its
pending accept is kept, so the page, once opened, joins if the server still lets it and otherwise
says the call is over.

**Covered by** `page_ring.rs` (the holder sets, the ringing call, a stale document ignored, the
generation's wrap, the listener told once per call the page starts ringing), `pageGatewaySocket.test.ts`
(the generation asked at load in Tauri and not in a browser, named in every statement, the order kept
while it is asked, a failed ask asked again), `CallService.pageRing.test.ts` (the call named on
entering `incoming` and withdrawn on leaving, the id followed whichever is written last, an outgoing
call never, two services two holders, a retired service withdrawing and silent, nothing in a
browser) and the text pins of `incomingCallScreen.test.ts` for the Objective-C, which no gate here
compiles. **Owed on hardware** (iPhone):
- at the gate with CallKit ringing, PIN entered, then Control Center pulled -
  `still rings unanswered and the page does not ring it - kept`;
- at the gate with CallKit ringing, PIN entered fast enough for the invite to ring the page -
  `now rings in the active page - its unanswered CallKit ring is ended`, one ring left;
- answer on CallKit and do not open the app for more than 60 s: what CallKit's UI and the Phone
  app's Recents show (`answered but not taken over by the page by the ring's deadline`).

## Answering without the app lock (owner decision, 2026-12-05)

**The question** (owner, 2026-12-05): *"est-il possible que l'empreinte digitale ne soit plus
demandée pour répondre à un appel ? Même si l'app est fermée depuis longtemps."* Today an answer on
the native ring of a killed app (Android's full-screen screen or CallStyle notification, the
iPhone's CallKit) reaches the page as `pending_call_accept.json` and waits behind the app lock - the
fingerprint sheet, Face ID or the PIN keypad - before the session, the socket and the join start
([the ring's facts](#an-answer-from-the-ring-joins-on-the-rings-facts-2026-10-30)). **Status:
decided by the owner (option B), built behind a switch that is `off` until its readings pass** - see
[how B is built](#how-b-is-built-2026-12-05). Principle 1 (*vos messages sont à vous*) governs it.

**Who meets the lock at all.** Not every phone does. With "Rester connecté" ticked (the app's default
since 2026-11-16, [sessions](../../sessions.md#stay-signed-in-on-the-pin-gate-ticked-by-default-in-the-app-unticked-on-the-web-owner-2026-11-16))
and no biometrics, a cold start already opens with no prompt: the hardware-held key is read
unattended. Enabling biometrics turns that off, and its sheet comes back at every launch or after
12 h ([the cadence](auth.md#how-often-the-sheet-comes-back---the-biometric-cadence-2026-09-28)) - so
"closed for a long time" with a fingerprint is exactly the case past the 12 h window. A PIN-only
phone with "Rester connecté" unticked meets the keypad at every cold start.

### What the answer needs, and where each secret lives

| Secret | Where it lives | Needs the user present? |
|---|---|---|
| Access token | memory only, minted from the refresh credential | no |
| Refresh credential | the Chromium cookie file (Android), a plugin-store file on `tauri://localhost` (iOS): inside the sandbox, not a keystore ([sessions](../../sessions.md#the-native-refresh-credential-could-live-in-the-platform-keychain-on-both-platforms-2026-08-27)) | no |
| At-rest key (seals `mls.bin`, the messages, seeds, outbox) | the hardware keystore, random since 2026-10-22, with an UNATTENDED copy: Android the same alias with `setUserAuthenticationRequired(false)`; iOS the background item `mls_bg_key_<alias>`, `AfterFirstUnlockThisDeviceOnly`, no access control ([auth](auth.md#where-the-key-lives)) | **no** - the push extension, the quick reply and the native Decline already read it on a locked phone |
| The prompted copy (iOS only) | the `.userPresence` item, enforced by the Secure Enclave | yes - but it holds the same key as the unattended copy |
| Media keys | the call conversation's MLS `exportSecret` at its CURRENT epoch (1:1: per direction; group: per sender, [one key per sender](#one-key-per-sender-wp-gc1-2026-11-13)). Frames are keyed FROM MLS; there is no separate SFrame key exchange | needs the MLS state, so the at-rest key |
| Signalling | the room token from call-service (access token), the `call_answered` frame sealed in the call's MLS group, the gateway socket | the access token and the MLS state |

**So on a phone the lock is not cryptographic.** Nothing the answer needs requires the user: on
Android the biometric sheet was always a UX gate (the key was never bound to user authentication); on
iOS the unattended item opens the same key, which the 12 h window and "Rester connecté" already use.
The PIN itself opens nothing locally - the server's `pin-check` accepts it, then the key is read. The
lock protects the messages as a SCREEN in front of a key the app can read. That is the product
decision of 2026-10-22 ("notifications stay complete on a locked phone"), not a defect, and it frames
every option below: none of them puts within reach a key that is out of reach today.

**What already exists for "a call under the lock".** The call screen steps back to the top bar while
`PinModal` is up, and the conversation behind stays sealed
([which layer](#which-layer-the-call-is-on-and-what-it-may-never-cover)): a call can already live
under the keypad. And the phone's OWN lock is passed before the app is reached, on both platforms:
Android's Answer dismisses the keyguard before the call screen, and an iPhone answered on the lock
screen must be opened ("Ouvrir dans Canari"), which asks for Face ID or the passcode.

### What WhatsApp and Signal do

- **WhatsApp**: its fingerprint / Face ID lock (2019) lets a call ring and be answered while the app
  is locked; the vendor said so at launch. The defect this invites is public: a 2019 report showed a
  call path leading INTO the chats past the lock - the call became a bypass of the app lock.
- **Signal**: its screen lock leaves calls ringing and answerable; the content stays behind the lock.
  Whether a call is answerable from the OS lock screen depends on the platform's call surface
  (CallKit on iOS; on Android, reports show it varying by version).

Both treat the app lock as a privacy screen over content, and the call as something the caller
started and the person holding the phone may answer.

### The options

| | What it does | What a person holding the phone gains | Cost |
|---|---|---|---|
| **A. Status quo** | the answer waits for the app lock | nothing new | the friction the owner reports; and the answer can be lost past the ring's deadline (backlog) |
| **B. Call-only session after the phone's unlock** (recommended) | an answer drained from the native ring (`pending_call_accept.json`, written ONLY by the ring's private intent, never by a link) opens the session with the unattended key read (`unattendedKeyRead`, the path "Rester connecté" and the 12 h window take) and joins, while `PinModal` STAYS UP: the call is the top bar above the keypad; the feed and every conversation stay behind it until the PIN or the fingerprint; the call's end leaves the keypad, never the app | someone who already passed the PHONE's lock (its owner, or someone handed the phone unlocked) can answer a Canari call ringing at that moment and talk to the caller. Not the messages: they stay behind the keypad. A stolen LOCKED phone gains nothing: the phone's lock comes first, unchanged | the decrypted session sits in memory behind the keypad during the call, as it does today whenever the app re-locks over a live session; a defect in the gate (the WhatsApp class above) would show messages - so the gate is tested as a SECURITY boundary: back, a tap on the bar, the call's end, a deep link, a notification tap all land on the keypad |
| **B'. Answer from the phone's lock screen** | B, plus joining with the phone still locked: iOS keeps CallKit's audio with the page joining unseen; Android shows the call over the keyguard (`showWhenLocked`) | anyone holding a LOCKED phone can answer a ringing Canari call, as with an ordinary phone call | much larger native work (a background join on iOS, a lock-screen activity on Android) and a wider trade-off |
| **C. A narrower key for calls** | the call key reaches the phone in a form a narrower key opens (a per-device call key the caller seals to, or the exporter secret cached under its own unattended key) | same as B | REJECTED: no narrower key protects anything, since the key it would narrow is already unattended-readable by decision; the exporter secret must be read at the group's current epoch at join time ([its own group](#the-answer-joins-on-its-own-group-184-2026-11-28)), so a cached one is stale after any commit; a caller-sealed call key is a new protocol every earlier client ignores. It would only shield against code already running in the page, which B's gate does not claim to stop either |

On the web and the desktop the at-rest key is derived from the PIN, so nothing opens the state before
it is typed - but no native ring reaches them; the question is the phones'.

### Recommendation

**B, on both phones, behind a server switch** (the `platform_config` pattern of `calls_mode`, `off`
by default, flipped by the lead once its readings pass), **with the phone's own unlock still
required**. It keeps principle 1 as the app lock keeps it today - the messages stay behind the PIN or
the fingerprint, only the call connects - and it changes no key's reach. It is the WhatsApp and Signal
behaviour without the further step of B' onto the phone's lock screen, which is a separate and wider trade-off. It
needs the owner's yes because it changes what the app lock means: today "nothing of Canari without
the lock", after it "nothing of Canari without the lock, except answering the call that is ringing".
The late-answer fix (its reading)
(the answer reaches the server at the tap) is independent and useful under every option.

**The owner's answer (2026-12-05, [decision 12](../../decisions/owner-decisions-of-2026-12-05.md)):**
question 1 *"Oui, toujours"* - an answer on Canari's call screen connects the call without the
fingerprint or the PIN, the messages staying locked until they are entered; question 2 *"Téléphone
déverrouillé"* - the phone's own unlock is still required. **B is built, B' is not.**

### How B is built (2026-12-05)

**The switch.** `platform_config.call_answer_unlock_mode` (`off` | `on`, `off` by default, migration
`041`), published by `/api/version` as `callAnswerUnlock: { mode }` and set from the admin platform
page; the four copies of the mode list are asserted equal (`callAnswerUnlockModesAgree.test.ts`). The
device keeps the mode it last heard from a live answer as a HINT (`callAnswerUnlockHint`, local
storage): a hint of `off`, or none, refuses at once - no request, so a cold start with the switch off
costs nothing. Only a hint of `on` is confirmed, by ONE `/api/version` request made at that moment
(`confirmCallAnswerUnlockLive`, one rung, never the retry ladder): opening needs that live `on`, so an
emergency `off` holds at the next answer. Every refresh resets the process's live mode to `off`
first, so a failed probe never leaves an earlier `on` readable. The lead flips it once the readings
below pass.

**Who may open the call-only session** - `decideCallAnswerUnlock` (`stores/callAnswerUnlock.svelte.ts`),
each refusal named in the log (`[CALL_UNLOCK]`): a FRESH answer from the native ring is held
(`hasFreshNativeCallAnswer`: `pending_call_accept.json`, written only by the ring's private intent -
Android's nonce-checked extras, iOS's CallKit action - never by a link); the app runs on a phone; the
switch is `on`; **the PHONE is unlocked and the app active, read natively at that moment** (the
owner's "téléphone déverrouillé", `mobile/deviceLock.ts`: Android `!KeyguardManager.isDeviceLocked`
with the activity resumed, `MainActivity.DeviceLockBridge`; iOS `applicationState == Active` and
`isProtectedDataAvailable`, the `canariDeviceLock` reply handler - a PushKit background launch or a
CallKit answer still on the lock screen is neither, and a missing or failing read is "locked"; it is
read TWICE, before the switch's probe and again as the last await before the hold, so a phone locked
during the probe's seconds opens nothing); the
account's at-rest key is hardware-held (its unattended copy exists); and no other unlock is under way
(`sessionIdle`: no PIN submit in flight, no login the flow does not own, not logged in - read last,
synchronously before the hold, so a PIN typed during the probe wins). Anything else is the ordinary
gate, exactly as before.

**The order** (`composables/session/callAnswerUnlockFlow.ts`, the security of it): the facts are read,
the answer re-read after the switch's await, then the lock is HELD (`holdAppLockForCall`) BEFORE the
login starts, so no frame of a page can paint between the session coming up and the hold; the login
is `callAnswerLoginImpl` - `loginImpl({ unattendedKeyRead: true })`, which writes NO biometric proof
and marks nothing unattended, so a call never renews the 12 h window; a failed or throwing login
releases the hold and the ordinary gate takes over (on the cold path the `isLoginInProgress` flag the
cold start raised is raised again for it; at the keypad the flow never lowers a flag it did not
raise, and the keypad stays busy while the call-only login runs). The keypad is raised BEFORE any
await once the session is up. `startLoginFlow` drains the native answer first
(single-flight; an undecided tab election in the one webview of a phone counts as leader), and an
answer recorded while the keypad is already up runs the same flow.

**The iPhone drains the answer only once the app is active on an unlocked phone** (`drainOnce` in
`stores/pendingCallAccept.ts`). A page PushKit launched in the background, or a CallKit answer still
on the lock screen, leaves `pending_call_accept.json` where it is: drained then, the answer would be
spent on a `phone-locked` refusal, and held in a memory a CallKit End can no longer cancel (the End
removes the FILE, `CanariCancelPendingCallAccept`). The handover at `didBecomeActive` tells the page
(`canari:call-accept`); that drain records the answer, and the recorded-answer listener decides again.
A drain asked while another runs is never absorbed by it (that pass may have read the app as not
yet active): it is noted, and one more pass runs when the current one ends. The file stays
single-use (the drain that reads it clears it, so a repeated handover reads nothing)
and its 2-minute bound runs from the native tap. Android drains at once: its answer intent IS the
activation, and no handover follows to tell the page again.

**The boundary** - the root layout reads `appLockHeldForCall()` alone, no path: while it holds, no page
renders (`{@render children}` is behind `!heldForCall` in every branch), and no sidebar, top bar, web
tab bar, native tab bar, announcement or guided tour is mounted. A deep link or a notification tap only
navigates, so it lands on nothing but the keypad. `PinModal` is not dismissible, so Back does not take
it down; `callView.setLocked(showPinModal)` keeps the call a bar under the keypad, so a tap on the bar
never brings the full screen over it; nothing of the call reads or moves the hold, so the call's end
leaves the keypad. The login's own `dismissAuthPrompts` keeps the keypad while held, and the keypad
offers no "forgot PIN" reset, no "stay signed in", no PIN recovery, no device restart and no way out
(no `onClose`, so no "delete my account" link) over a live session.

The surfaces mounted OUTSIDE the page render are each classified by a test (S5 of the security
review): the publish-queue rows and the admin maintenance banner are not mounted while held (the
banner column sits above the keypad during a call); the share host opens no picker and publishes no
conversation name to the OS share sheet while held, the share staying pending; the fingerprint
enrolment offer never runs on a held session (whoever holds the phone could enrol a finger and lift
the hold with it), and the fingerprint passes the held lock only for an account whose lock is the
fingerprint. Every other surface there shows nothing of the account (the call, the gates, the
connection state) and is named with its reason.

**Route `load` functions still run on a navigation while held, and that is harmless**: the ones this
app has only redirect (`/` to `/posts`, the old post URLs, the feed audience check) or read a route
parameter; none writes anything or marks anything read, and their result reaches only a page the
layout does not mount while held.

**The release** - only a passed lock (`passHeldLock`): a PIN the SERVER accepted
(`verifyPinForHeldLockImpl`: the `pin-check` request, a revoked device wiped as at any PIN entry), or
a fingerprint proven (`BiometricService.provePresence`, which then records the prompted unlock as any
biometric unlock does); a refusal keeps the hold and reaches the keypad. A sign-out releases it, and
so does the session's end (`endSessionImpl`), whichever path ended it.

**The late answer** (seen on the iPhone 12 on 2026-11-15: an answer on the locked CallKit screen, the app opened 42 s later, the caller had filed it missed; its reading):
the answer now reaches the server AT THE TAP. Android's `CallRingAnswer.takeAnswer` and iOS's
`performAnswerCallAction` post `POST /api/mls/push/call-answered` (PushSecret, off the main thread)
once the pending accept is written, for the user the PushSecret PROVED (the guard's user, never the
body's). The server (`CallsService.noteAnswerOnRing`) records it in
`call:room:<id>:answered_on_ring` (`userId -> joinBy`, `HSETNX` and `PEXPIRE` in ONE transaction: the
first tap stands, and the hash dies with the room's binding), refused like `room-token` by the SAME function (`refuseJoinOf`: the blocks, the review cohort, and
for a group call the device's group-call protocol, read from the answering device's registered
`push_tokens.groupCallVersion` since the native POST carries none - so the caller never waits out the
join window for a join that would be refused), plus the caller itself and a tap after the window or an ended ring (410). `room-token` then honours that user past the ring window until `joinBy`
(`CALL_ANSWER_JOIN_SEC` = 90 s after the tap, never longer); and the CALLER, when its window closes
with nobody in the room, asks `GET /api/calls/answered-on-ring` and re-arms its ring for exactly the
`waitMs` the server answers, asking again when it runs out - the server's bound ends it. A failed
read is no answer: the call ends missed, said as a warning.

**Tests.** `callAnswerUnlockFlow.test.ts` (the decision matrix; every refusal holds nothing; the hold
is in place during the login; a failed or throwing login releases it; only a passed lock releases),
`callAnswerUnlock.boundary.test.ts` (the layout gates, who may hold and release, the shell's routing,
the call bar under the keypad), `pendingCallAccept.nativeEvent.test.ts` (the drain), the server's
`calls.service.spec.ts` ("an answer given on the native ring"), `CallService.p2p.test.ts` (the
caller's hold and its end), `incomingCallScreen.test.ts` (the two native posts).

**Readings owed** (Mi 9T and iPhone 12, switch `on` on dev,
backlog): a killed app past the
12 h window, Answer, the call joins with the keypad up; a hang-up, Back, a tap on the bar and a
notification tap each land on the keypad; the feed never paints before the unlock; an answer on the
locked iPhone opened 40 s later still joins.

## Lot 1 (2026-10-17) - 1:1 audio, peer to peer, dev builds only

**What it is.** The user's 2026-10-16 decision made concrete: a 1:1 call goes DIRECT between the
two clients, with Cloudflare TURN as the last resort, and the host carries only signalling over the
443 it already serves. The host cannot send UDP out (the School border), so the SFU path can never
connect from production ([realtime-media-feasibility](../../infrastructure/realtime-media-feasibility.md#8-what-works-with-no-port-opened-by-the-dsi-measured-2026-10-16)).
Nothing in this lot needs the DSI.

**The call keys and the group's epoch (2026-10-22).** Each end derives the media keys from the
conversation's CURRENT MLS epoch (`setupEncryption`), the caller before the ring and the callee after
the answer, so an epoch move in between gives the two ends different keys. `CallService` holds the
periodic leaf refresh of its call's group from leaving `idle` until the call is over
([mls-protocol](../../protocols/mls-protocol.md#the-periodic-leaf-refresh)). It holds only THIS
device: another device or another member can still move the epoch while a call is being set up - the
class `onUndecryptable` reports. Calls are dev builds only, and that is accepted for now.

**The switches** (`frontend/src/lib/features.ts`, pinned by `features.test.ts`):

| Constant | Value | Holds |
|---|---|---|
| `CALLS_COMPILED` | `true` (since the flip PR, 2026-10-22) | the store binaries' calling WITHOUT the native ring (since 2026-10-21, B2'): in-app calls, `audio` (since 2026-10-20), the microphone purpose strings, the Android microphone foreground service. The committed plist carries `audio` since the flip and `ios.yml`'s pre-release patch is deleted. `callsCompiled.test.ts` asserts its switches agree with it ([below](#the-switches-agree-and-a-silent-frame-stays-unread)) |
| `CALLS_NATIVE_RING_COMPILED` | `true` | the NATIVE RING of an app closed or in the background (since 2026-10-21, B2'): `voip`, `USE_FULL_SCREEN_INTENT`, the Kotlin `CALLS_ENABLED`, the ObjC `kCanariCallsEnabled`. The first production calls (2026-10-22) shipped WITHOUT it; ON since 2026-10-30 for 1.5.2 ([the native ring ships](#the-native-ring-ships-in-152-owner-2026-10-30)), K6/K7/K8 owed, never on while `CALLS_COMPILED` is off (asserted) |
| `CALLS_ENABLED` | `CALLS_COMPILED \|\| deployEnvironment() === 'development'` | the in-app call buttons, `startCall`, `handleCallSignal`, the sibling check |
| `CALLS_VIDEO_ENABLED` | `CALLS_ENABLED` (since 1.5.2, owner 2026-10-30; `deployEnvironment() === 'development'` from 2026-10-21 to 1.5.1, `CALLS_ENABLED` from 2026-10-20) | the video-call button and the camera controls; in production behind `calls_mode = audio_video` ([turning video on](#turning-video-on-in-production---11-video-in-152-owner-2026-10-30), [video](#video-lot-2-2026-10-20---vp8-behind-a-clear-header-held-by-every-transceiver)) |

`VITE_DEPLOY_ENVIRONMENT=development` is written by `build.yml` for the dev web estate and by
`android.yml` / `ios.yml` for every pre-release - and those pipelines refuse a pre-release whose
backend is not `dev.canari-emse.fr`. A production build never sets it. So: **dev web + alpha apps
call; production web and stable apps do not.** A local workstation build sets nothing either; set
`VITE_DEPLOY_ENVIRONMENT=development` in `frontend/.env` to call locally (it also raises the banner).

**The flow.** Ring and hangup are unchanged (MLS `call_invite` / `call_answered` / `call_hangup`,
silent, over the chat socket - so an OPEN app rings; a killed one does not, that is `CALLS_NATIVE_RING_COMPILED`).
Then, on each side:

0. `POST /api/calls/initiate` binds the new room id to its group in Redis (`call:room:<id>`, TTL =
   ring window + 4 h call horizon) and returns `ringTimeoutMs`, THE ring window
   (`CALL_RING_TIMEOUT_SEC = 60`, chat-delivery `calls.service.ts`, the single source). The caller
   relays it in the invite (`CallMsg.ring_timeout_ms`, a duration, so no device compares clocks).
   `GET /calls/room-token` refuses a room bound to another group (403), an unknown or expired one
   (410) and a request outside the window (410) - the deadline is enforced there, on one clock.
   **The window OPENS at the caller's `POST /calls/ring`** (G1, 2026-10-17), sent and awaited
   BEFORE the invite: no callee can learn of the call before the server would issue it a token, so
   an early answer (a quick tap, an auto-accept) can never meet a 410 whose hangup would end a sound
   call. Nothing the caller does first (ICE servers, a first-time microphone prompt, key
   derivation, the join) eats into the callee's 60 s. Only the room's caller may open it, once: the
   deadline is its own key, `call:room:<id>:answer_by`, written with ONE `SET NX` that expires with
   the binding (never restarting its TTL), so concurrent rings cannot both open it. A refused ring
   rings nobody (the server opens the window before it fans out): no invite, no missed call, and the
   caller reads `call_setup_failed`. A call hung up while its ring was in flight is not invited,
   armed or published, and a second ring-end follows the completed fan-out. What is left: the
   server's clock starts a little BEFORE the callee's timer (armed on the invite's arrival), by the
   invite's delivery time - an answer in that last stretch is told `call_over` ("this call is
   over", a 410 from `room-token` mapped by `describeCallFailure` on the typed step), never a
   failure. A binding written by the lot 1 build (no `callerId`) is refused as expired, with a
   warning: a one-deploy gap, dev only.
1. `GET /api/calls/ice-servers` BEFORE ringing (caller) or joining (callee): a server without TURN
   credentials answers 503 and the call fails there, not after the callee has answered. A call that
   fails before its invite (initiate refused, no ICE servers, no microphone) writes NO missed-call
   message: nobody was rung.
2. `wss://<origin>/api/call` -> `{ type: 'Join', room_id, room_token, mode: 'p2p' }` -> `Joined`.
3. When both are in the room the relay sends `PeerReady { initiator }`: the caller (first in) is the
   initiator and offers; the callee is the POLITE side of perfect negotiation and never opens - it
   answers. `negotiationneeded` drives every offer, so a later camera-on renegotiates the same way.
4. `Offer` / `Answer` / `IceCandidate` cross the relay verbatim. `iceTransportPolicy: 'all'`
   (`CALL_ICE_TRANSPORT_POLICY`): host, then server-reflexive, then the Cloudflare relay. The trade:
   each party can learn the other's public IP.
5. On `connected` the client logs `[Call] selected path pair=<local>/<proto>-><remote>/<proto>
   relayed=yes|no [relay_proto=] [rtt_ms=]` (`utils/callStats.ts`, no address) - the client's own
   reading of its path, a DIAGNOSTIC (written AGAIN whenever the selected pair changes, at the
   path checks that read the stats too, so a move to another pair after `connected` shows, though a move between two
   checks is only seen at the next one: the pair at the end is what `[CALL_REPORT]` carries;
   `selectedPathToLog`). The TURN budget never reads it: it reads what Cloudflare
   metered ([the kill switch and the metered budget](#the-servers-kill-switch-and-the-metered-turn-budget-b12-b7-2026-10-21)).
   From then on a `[CALL_REPORT]` line every 10 s and one at the end carries the same pair plus
   rates, loss, audio levels and the E2E worker's frame counts
   ([calls-revival-plan section 6](calls-revival-plan.md#6-observability---a-call-report-that-carries-evidence)).
6. `PeerLeft` (the other party hung up, its away seat expired, or this device was replaced by a
   sibling) ends the call; a second `PeerReady` (the other party's device was replaced) rebuilds the
   peer connection, while `PeerReady { resumed: true }` keeps it - see
   [a network blip](#a-network-blip-does-not-end-the-call-call-wifi-2026-10-19).
7. **The ring window.** Both sides arm a timer of `ringTimeoutMs`. The caller's, if no `PeerReady`
   came, ends the call as MISSED (hangup + ring-end `cancelled` + the missed-call line). The callee's
   only covers a caller that vanished silently: the ring stops and nothing is written. A timer is a
   timer here by nature; what is DETERMINISTIC is that both read the server's one value, and that a
   late answer is refused by the server's own deadline, whatever either timer did. An invite with no
   window (an older dev build) does not ring and is logged.

Calls are offered in **direct** conversations only: the room seats two users, a third is `Refused
{ reason: 'room-full' }`, and a valid token for the same room id signed for ANOTHER group is
`Refused { reason: 'group-mismatch' }` before it is seated, so it never sees a candidate. Groups wait
for the group design (WP-C4/WP-C11).

**E2E is mandatory, never degraded.** No `RTCRtpScriptTransform` -> `CallE2eUnsupportedError`
before any request, with its own toast (`call_e2e_unsupported`). The legacy `createEncodedStreams`
path, the `encodedInsertableStreams` flag, `VITE_CALL_E2E_ENCRYPTION` and the "not encrypted" badge
are gone. **`android.yml` and `ios.yml` used to bake `VITE_CALL_E2E_ENCRYPTION=false` into EVERY app
build**, so an alpha app would have sent cleartext to a web peer that decrypts - removed. A transform
that fails to attach ends the call.

**Measured in Chrome 155 (2026-10-17), and it changed the code:** a RECEIVER transform attached in
`ontrack` to a receiver that was ALREADY running never saw a frame - the call connects, packets
arrive, every sample is concealed silence. Attached to the receiver of the transceiver `addTrack`
created, before negotiation, every frame decrypts. (Narrowed 2026-10-19: attached in `ontrack` for
a transceiver a RENEGOTIATION created, it decrypts every frame - [measured below](#audio-quality-measured-2026-10-19).) `initPeerConnection` now does that; `ontrack` attaching late logs a WARN. The same
session found the worker counting a failed decrypt as `decryptOk` (fixed: `decryptError` only).

**Server half:** [call-service p2p mode](../../services/call-service.md#peer-to-peer-mode-2026-10-17).

**What was verified, and how** (no device, no local estate):

| Claim | Evidence |
|---|---|
| The relay pairs, assigns roles, forwards verbatim, refuses a third user, a token for another group and a mode mismatch, announces a leave and a sibling replacement, and closes a socket on a frame over 64 KiB | `apps/call-service/tests/p2p_signalling.rs` (the real binary over real WebSockets) + `src/p2p.rs` unit tests (incl. the relay never waiting on a full partner queue) |
| A room is bound to its group; a token for it is refused for another group, an unknown room and after the ring window | `apps/chat-delivery-service/src/services/calls.service.spec.ts` |
| The client speaks that protocol (Join p2p, roles, offers only as initiator, answers as polite, refuses without the transform, rebuilds on replacement), honours the ring window on both sides, and writes no missed call for a call that never rang | `CallService.p2p.test.ts` (fakes of WebSocket, RTCPeerConnection, worker) |
| Two Chrome 155 contexts connect DIRECT (`host/udp->host/udp`) through the real relay, the REAL `encryption.worker.ts` encrypts and decrypts Opus, and the callee hears the caller's 440 Hz tone (RMS 0.71, peak 445 Hz) | a scratch page mirroring `CallService`'s negotiation, by hand, chrome-devtools MCP; a wrong key yields only `decryptError` and no decoded sample |
| The signalling socket survives an idle call | the same run: one socket held 3.6 h with only the keepalive pings, then every 25 s - every 10 s, and answered, since 2026-10-19 (local, no proxy in front) |

**NOT verified - owed:** the real app end to end (no local estate was up); a TURN-relayed call
(read since, forced from outside the app on desktops and both phones, 2026-10-20 - see the TURN
paragraph below);
anything on the Mi 9T or the iPhone (Android System WebView's and
WKWebView's `RTCRtpScriptTransform`, the late-receiver behaviour on WebKit, microphone permission in
the Tauri WebViews, audio routing); cellular and campus networks; the host nginx's 60 s timeout and
the Cloudflare tunnel in front of dev (the keepalive is there for them, unmeasured through them).

**The dev TURN secrets EXIST since 2026-10-17** (`DEV_CLOUDFLARE_CALLS_API_TOKEN`,
`DEV_CLOUDFLARE_TURN_KEY_ID`, GitHub secrets). `serve-dev.yml` and `env-manifest.tsv` read them, and
`docker-compose.dev.yml` hands them to chat-delivery-service since lot 1 (it did not before - the
secrets alone would have changed nothing). **They have reached dev since `v1.3.0-alpha.2`**: the
`v1.3.0-alpha.4` dev deploy (2026-10-19) passed both and raised no "not set" warning for them, and
dev serves lot 1, the ring window (#2010) and the call permission (#2048). Unset, dev would answer
503 on `/api/calls/ice-servers` and every call would fail at step 1 - by design, not a fallback to
STUN only. The phone procedure is
[check CALL-L1](../../device-verification.md#call-l1-a-11-dev-call-between-the-two-bench-phones---owed-on-both).

**The TURN budget estimator is gone (B7, 2026-10-21):** it counted EVERY call as relayed at
3000 kbps; the budget now reads Cloudflare's own meter
([below](#the-servers-kill-switch-and-the-metered-turn-budget-b12-b7-2026-10-21)). (A conversation at
`none` ringing an OPEN app was closed on 2026-10-18 by the call permission below.)

## The server's kill switch and the metered TURN budget (B12, B7, 2026-10-21)

Two server-side controls the owner asked for before calls reach production (2026-10-21: a server
kill switch, YES; the TURN budget fixed before its production value is touched). Neither flips
anything: production's switch defaults to `off`, and `CALLS_COMPILED` is untouched.

### The kill switch - `platform_config.calls_mode`

| Value | What the server allows |
|---|---|
| `off` (the default, migration 014) | nothing starts: `initiate`, `ring`, `room-token` and `ice-servers` answer 403 `CALLS_DISABLED` |
| `audio` | every call, except a ring that asks for video: 403 `CALLS_VIDEO_DISABLED` - see the limit below |
| `audio_video` | everything |

- **Where it lives.** One column on core-service's singleton row (`014_platform_config_calls_mode.sql`,
  a CHECK constraint holds the three values), set by a global admin at `/admin/platform` through the
  existing `PATCH /api/users/admin/platform` (`callsMode`). A change is logged at `warn` with its
  actor (`callsMode off -> audio by=<first 8 of the admin's id>`, from `x-user-id` like the
  announcement routes). The page sends ONLY the fields changed since it loaded (or since its last
  save's answer): a form left open while another admin closed calls used to PATCH every field back
  as loaded and silently re-open them. With no snapshot (the load failed) the save is REFUSED
  (`admin_platform_save_needs_load`): sent whole, it would write the form's placeholders, calls
  `off` and a floor of `0.0.0`, over the server. The three values are spelled in five places (the CHECK,
  core's entity, chat-delivery's reader, `utils/appVersion.ts` `CALLS_MODES`, the admin page through
  it), and `utils/callsModesAgree.test.ts` fails the day one drifts. The plan's `testers` value was not built: pre-release builds talk to
  the dev estate, whose OWN row is its own switch.
- **Who enforces it.** chat-delivery-service reads the row with plain SQL on EVERY call request that
  starts or joins a call (`utils/calls-mode.ts`, `CallsService.assertCallsOpen`), never cached, so a
  kill holds from the next request. A missing row reads as `off` AND logs at error (`platform_config row 1 is MISSING`), so a
  lost row is not mistaken for an admin's `off`; a value outside the three THROWS
  (a switch that cannot be read is not read as open). `ring-end` and `presence` are never gated: they
  stop or record a call.
- **How far `audio` is enforced.** On the server, ONLY by the ring's DECLARED `hasVideo`: `ring`
  refuses a ring that says it carries video. `initiate`, `room-token` and `ice-servers` take no
  media kind and check only `off`, so a callee joining an audio call, or a client that declares
  audio and then sends video, is not refused by anything server-side. The client hides the video
  button and the camera-on control; the server cannot see the media, which is peer to peer.
- **What it cannot do.** A call already connected is peer to peer and never touches the server
  again: it runs to its end. The switch stops every new call, every callee still to answer, and
  every new TURN credential. A modified client could still turn its camera on inside an `audio`
  call (renegotiation goes through the relay, which reads no mode); it costs the server nothing, and
  relayed bytes are on the meter below.
- **What the client does.** `GET /api/version` publishes `calls: { mode }`; `serverCallsMode()`
  (`stores/appVersionCheck.svelte.ts`) reads it, `off` until an answer came - absent or unknown
  reads as `off`, the closed direction. `utils/callsAvailability.ts` joins it to the build switches:
  the audio button needs `CALLS_ENABLED` and a mode other than `off`; the video button and the
  in-call camera control need `CALLS_VIDEO_ENABLED` and `audio_video` - to turn the camera ON: the
  control stays while the camera runs, so a mode dropped to `audio` mid-call never leaves a camera
  nothing on screen can stop. **The minimised bar (`CallBanner`) carries the same camera control in BOTH states** (owner, 2026-11-08; it vanished once the camera was off), the same gate, and the same `toggleVideo` as the full screen - one path for the camera back on, `callBanner` test `CallBanner.svelte.test.ts`. **Three more readers act on it once an answer exists** (`callsAvailableAnswered()`: when no answer came yet it awaits `refreshAppVersionCheck`, so an invite that beats `/api/version` is judged on the answer, never on the default `off`): the incoming-invite gate in `CallService.handleCallSignal` (an ANSWERED `off` does not ring, logged), `handleCallSignalForChat` (the same predicate writes a MISSED call instead of "call started"), and the session-start `/api/calls/sibling-status` check. The per-conversation 'calls allowed' control in `ChatGroupPanel` uses `callsAvailable(serverCallsMode())` and is simply hidden while off. The session cache of `/api/version` stores the WIRE shape
  (`serverVersionInfoToWire`), the one it parses back; it stored the parsed shape and read every
  cached mode back as `off`. A refusal at any setup step
  carries its code (`CallInitiateError`, now also for `ring` and `ice-servers`) and
  `describeCallFailure` words it (`call_calls_disabled`, `call_video_disabled`) - the call ends as a
  refused setup, with no missed-call line when it failed before the invite.
- **Dev** seeds `audio_video` (`tools/dev-seed/seed.ts`). An EXISTING dev database gets the
  migration's `off` and must be opened once at `/admin/platform` after the deploy that carries
  migration 014 ([backlog](../../backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks)).

### The TURN budget reads Cloudflare's meter (B7)

**What was wrong.** `getIceServers` refused credentials once a Redis counter reached
`CLOUDFLARE_TURN_MONTHLY_BUDGET_GB` (950), and the counter was an ESTIMATE: call duration x
`CALL_RELAY_KBPS_PER_DEVICE` (3000), added when a device cleared its presence. Every call counted
as relayed, at a video rate - in P2P only a call whose selected pair is a relay candidate costs, and
an audio call is tens of kbps. 950 GB read as ~350 call-hours a month, after which every call of
the month would have been refused.

**Why not the client's path.** Counting `relayed=yes` calls from the client's final path (B6) is a
claim the server cannot verify, and CALL-PATH-LINE showed the client's line can be wrong without
any malice; a client that lies under-counts with no bound.

**The budget itself** (`readTurnBudget`, `CLOUDFLARE_TURN_MONTHLY_BUDGET_GB`, an optional GitHub
secret on each estate, `silent` in `env-manifest.tsv`): UNSET or empty is the default, 950 GB. An
explicit `0` is the owner's decision of 2026-10-21 - **calls stay open but are STUN only, never
relayed**: `ice-servers` answers STUN only with its own code, `TURN_DISABLED` - never
`TURN_BUDGET_REACHED`, which would read as a spent month - without asking the meter, and BEFORE the
TURN secrets are checked, so an estate at 0 needs none and never answers 503. Logged per call at
`log` (a decision, not a fault); the client logs it at info and a call that cannot connect says
`call_relay_disabled` ("this server does not use a call relay"), not the "unavailable right now" of
an outage. Anything but a whole number (digits AND a safe integer: 400 digits are refused) is read
as 0 with the same code, the closed direction, and logged at ERROR per call and per report - and
`render-env.sh` refuses to deploy it at all (`whole_number`). What 0 cannot do: credentials issued
before the switch keep relaying until `CLOUDFLARE_TURN_TTL_SECONDS` (2 h) runs out. Dev and
production are ONE Cloudflare account and one free allowance; each estate's budget is its own value
(`DEV_CLOUDFLARE_TURN_MONTHLY_BUDGET_GB` on dev), and the meter each reads is the account's. It used to answer 950 for every value that was not a positive integer, `0`
included, so "never relay" could not be written at all.

**What it reads instead** (`services/turn-usage-meter.service.ts`): Cloudflare's GraphQL analytics,
dataset `callsTurnUsageAdaptiveGroups`, `sum { egressBytes }` for the WHOLE ACCOUNT from the first of
the UTC month to today. **The budget's period is the UTC CALENDAR month**, which is not guaranteed
to be Cloudflare's billing cycle: the cap is ours, and a cycle that straddles two calendar months
can see up to two budgets' worth. Egress is what Cloudflare bills and its free allowance is per account, so
another key on the account spends the same allowance. Direct calls put nothing on the meter by
construction; no client says anything. Configuration: `CLOUDFLARE_ACCOUNT_ID` (32 hex) and
`CLOUDFLARE_TURN_ANALYTICS_TOKEN` (a token with Account Analytics read), `env-manifest.tsv` `warn`
on both estates. One reading is reused for 60 s (`turn:metered:<YYYY-MM>`): a member hammering
`ice-servers` must not spend the GraphQL quota, and concurrent setups share ONE meter reading in
flight (single flight). The TURN CREDENTIALS are never shared: one request to Cloudflare per
`ice-servers`, since a credential is a member's for its TTL. Every request to Cloudflare - the meter's and the credentials' - carries
`AbortSignal.timeout(5000)`: past it the meter is unavailable (typed) and the credentials call a
logged 503, so a Cloudflare that never answers cannot hold call setups open.

**The query, and the documents it is read from.** The filter is `date_geq` / `date_leq` (whole UTC
days, `YYYY-MM-DD`), not `datetimeMinute`: the month is whole days and the dataset's own example
filters on `date` ([TURN analytics](https://developers.cloudflare.com/realtime/turn/analytics/)).
The window a query may span is NOT assumed: the meter first asks
`settings { callsTurnUsageAdaptiveGroups { enabled maxDuration notOlderThan } }`
([settings node](https://developers.cloudflare.com/analytics/graphql-api/features/discovery/settings/)),
cached an hour (`turn:metered:settings`, logged when read), and `dateChunks` splits the days it
must ask into whole-day ranges no wider than `maxDuration`, asked as aliased sub-queries (`c0`,
`c1`, ...) in ONE request, each grouped by `dimensions { date }`.

**Every readable day is re-asked; only days past retention come from storage.** Each reading asks
Cloudflare for EVERY day of the month still inside `notOlderThan`, and writes what it got to the
Redis hash `turn:metered:days:<YYYY-MM>`, overwriting: nothing is frozen while Cloudflare can still
correct it (a late ingestion, a session booked at a day's close - a first version froze a day an
hour after it ended, and would have under-counted those for the rest of the month). Only a day
Cloudflare RETURNED a group for is stored; a day with no group is never stored as 0, and a field
`covered_from` records how far back readings reached. A day that has LEFT the retention is summed
from its stored total, or counted as no relay if it was covered and had no group, and a day never
read at all makes the meter unavailable. The hourly report below re-reads the meter while calls are
open, so a day is read until its last readable hour. A `maxDuration` under a day is refused too -
an under-count is a budget that never trips.

**A meter that cannot be read withholds TURN, never the call** - a typed degradation, not a
fallback. Unconfigured, unreachable, an HTTP or GraphQL error, no visible account, a dataset not
enabled, a non-number: `ice-servers` answers 200 with STUN only (`stun:stun.cloudflare.com:3478`) and
`turn: { status: 'unavailable', code: 'TURN_METER_UNAVAILABLE' }`; a spent budget answers the same
with `TURN_BUDGET_REACHED`. Both log at ERROR (`[ICE] call=<id> TURN withheld (<CODE>)`), and the
client logs `[Call] ERROR: TURN relay withheld by the server (<CODE>) - direct path only`. WHY THIS
SHAPE: a 503 failed EVERY call, including the ones between two reachable peers that cost nothing,
because a third-party analytics API had a bad minute; minting credentials without a reading would
spend the money the budget exists to cap. STUN only does neither, and a call it cannot connect (both
peers behind NAT) fails at ICE with the error line above explaining it, and the toast says it in
its own sentence (`CallRelayWithheldError` -> `call_relay_withheld`), not "connection lost". A failure is remembered 30 s
(`turn:metered:unavailable`): an outage costs one API call and one error line per 30 s, not one per
call setup. TURN NOT CONFIGURED AT ALL (`CLOUDFLARE_CALLS_API_TOKEN` / key id unset) is still a 503:
that is a deployment defect, not a transient reading.

**The meter has a report** (`CallsService.reportTurnMeter`, hourly and once a minute after boot, in
the service's family of hourly reports): `[TURN-METER] <YYYY-MM> (UTC calendar month): x/y GB
metered egress (z%)` at `log`, at ERROR when the budget is reached or the meter is unavailable while
calls are open, and NOTHING while `calls_mode` is `off` (nobody's concern then, so an hourly error
would be noise). WHY A REPORT AND NOT A FAILED DEPLOY: a missing token is one case of three - a
revoked or mis-scoped token is invisible to a deploy, and a `required` key would block every
production deploy while calls are off there. The report sees all three, once an hour, while it
matters.

The limits, named: credentials already issued stay valid for `CLOUDFLARE_TURN_TTL_SECONDS` (2 h), so
the overshoot past the budget is what the credentials outstanding at that moment relay, plus the
meter's lag (minutes).

**Measured against the live API (2026-10-21, the production token):** the endpoint is
`https://api.cloudflare.com/client/v4/graphql` (the bare `/graphql` answers 10404 "No route"), and
the `settings` query answers `enabled=true`, `maxDuration=2764800`, `notOlderThan=2764800` (32 days).
So a whole calendar month (31 days at most) is one chunk and never leaves the retention: on this
account every reading asks the whole month, and the stored totals are never used. **Still unexercised:** the
per-date usage query itself (`dimensions { date }`, `orderBy: [date_ASC]`); the first dev deploy
carrying this answers it, and a refusal names itself in the `[ICE]` error line.

## A network blip does not end the call (CALL-WIFI, 2026-10-19)

**Measured** on the bench ([readings](../../device-readings-2026-10.md)): a 6 s and a 14 s Wi-Fi
outage on the Mi 9T each ended a connected call on the FIRST signalling close -
`[Call] terminal failure: signalling WebSocket closed code=1006 - ending call` - with no reconnect
and no ICE restart. A transport failure is not an answer, so it no longer ends anything.

**The design** - every end is an answer or a spent budget, never a clock:

| Event | Client (`CallService.ts`) | Server ([call-service](../../services/call-service.md#peer-to-peer-mode-2026-10-17)) |
|---|---|---|
| this device's signalling socket drops after `Joined` | `onSignallingLost`: re-open on the shared ladder CAPPED at 4 s (`cappedReconnectDelayMs` in `utils/reconnectBackoff.ts`: 1, 2, 4, 4, 4... s), `Join` with the seat's `resume_token`; each attempt has ONE deadline for open AND `Joined` (`CALL_SIGNALLING_RESUME_TIMEOUT_MS`, 5 s - a resource bound: a socket stuck CONNECTING on a black-holed network costs one attempt, not the ladder) | the seat stays ABSENT for `CALL_P2P_SEAT_GRACE_SEC` (60 s) from when the server HOLDS the socket dead - a write error, or two keepalive pings unanswered (`keepalive-lost`, at most 30 s); the partner gets `PeerAway` |
| resume joined | `signalling resumed on attempt N`; the next `Joined` brings a fresh token | the seat is taken back IN PLACE (same roles); both get `PeerReady { resumed: true }` |
| `PeerReady { resumed: true }` | keep the peer connection; `restartIfMediaDidNotSurvive` reads EVIDENCE: either state machine down, no inbound audio packet since the break (`getStats`), or - on the initiator - an offer still pending (its answer died with a socket; the polite side rolls its own pending offer back, whatever the evidence). Any of them -> the initiator sends an explicit restart offer, the polite side a request | - |
| ICE `disconnected` (first restart of a loss), or ICE OR `connectionState` `failed`, after it had connected, signalling up | initiator: `createOffer({ iceRestart: true })`, sent at once, after rolling back any pending offer; the POLITE side sends `IceRestartRequest` (it cannot offer), on its OWN 3-per-loss budget, and the initiator restarts even if its own path looks connected. ONE offer (or request) per pairing is in flight: its answer comes over a live relay, or the pair breaks and a new pairing starts | relays `IceRestartRequest` verbatim |
| `PeerAway` | the call goes on, `reconnecting = true`; a new pairing (an offer sent before is never waited on again); ICE restart deferred until `PeerReady { resumed }` | - |
| **ends the call** | `PeerLeft`; a resume `Refused` (`call-over`: seat expired or partner hung up); the MLS `call_hangup`; **15 resume attempts** (`CALL_SIGNALLING_RESUME_ATTEMPTS`, the last starting at +55 s) or **3 ICE restarts or restart requests** since the path last connected (`CALL_ICE_RESTART_ATTEMPTS`) spent | Close frame = hangup -> `PeerLeft` at once; grace spent -> `PeerLeft` |
| ICE `failed` on a path that NEVER connected | ends the call, as before: there is nothing to restore | - |

A relay without the resume protocol (no `resume_token` in `Joined`) still ends the call on a drop,
saying so: `... and the relay gave no resume token`.

**The two clocks are not one.** On a network that refuses at once, the 15th attempt starts 55 s
after the CLIENT's loss; the seat grace is 60 s from when the SERVER holds the socket dead (up to
30 s later). On a black-holed network each attempt runs its 5 s deadline, and a session refresh
before an attempt is not bounded here, so the server MAY give up first; the late resume is then
answered `call-over` and the call ends, the outcome the budget would have reached anyway. **The
partner of a device that never comes back ends at most ~90 s after the loss** (keepalive detection
<= 30 s, then the 60 s grace, then `PeerLeft`) - bounded by the server's answer, never by a client
timer, and its own socket dropping hands it to its own attempt budget.

### What the `1.3.1-alpha.2` bench reading found (2026-10-19), and the fix

[Readings](../../device-readings-2026-10.md): 6 s outage `PASS`; 14 s `FAIL` (resumed only at
attempt 5, +32 s, a restart request went out, then nothing - both phones on "Reconnexion..." with no
audio); 90 s `FAIL` (the Mi 9T ended itself at +30 s, the iPhone sat on "Reconnexion..." for 100+ s).
Read from the Mi 9T's exported log and the code, three causes, one chain:

1. **The server never saw the Mi 9T's socket die.** Wi-Fi off leaves a HALF-OPEN socket: the 25 s
   ping write landed in the kernel buffer and "succeeded", so no `PeerAway`, no grace, no `PeerLeft`
   - the 90 s ghost. **Fix (server):** the keepalive is 10 s and the peer must ANSWER it - two
   pings in a row with no frame of any kind back and the socket ends `keepalive-lost`, which keeps
   the seat for a resume like any network failure
   ([call-service](../../services/call-service.md#peer-to-peer-mode-2026-10-17)).
2. **The iPhone's restart offer went into that dead socket and was lost**, leaving its peer
   connection in `have-local-offer`. Every later `pc.restartIce()` then fired no
   `negotiationneeded` (it only does from `stable`), so nothing was ever offered again; and the Mi
   9T's `IceRestartRequest` after its resume was dropped because "a restart was in flight" - a
   restart of a pairing that no longer existed. **Fix (client):** the restart is an EXPLICIT
   `createOffer({ iceRestart: true })`, sent at once, after rolling back any pending offer; and an
   offer or request belongs to the PAIRING it was sent in (`pairEpoch`, bumped on every signalling
   break and every `PeerReady`), so one from an earlier pairing never blocks a new one.
   **Two invariants keep an answer with ITS offer** (review of #2148): every negotiation step -
   the relay's frames (all but `Joined` and `Refused`, which settle the socket itself and are
   handled at once), `negotiationneeded`, an ICE restart offer - runs on ONE queue
   (`signalQueue`), so no offer is rolled back or made while an answer is half applied; and every
   offer carries a NUMBER (`seq`, inside the `sdp` string the relay already forwards verbatim -
   `call-service` is unchanged) that the answerer echoes. An answer to any offer but the pending one
   is dropped, named. A client older than the numbering sends none, and its answers are matched by
   signaling state alone, as before (calls are dev-only, so both phones carry it after one deploy).
   An engine that cannot CREATE the restart offer ends the call with
   `ICE restart offer could not be made: <error>` - a retry would meet the same connection in the
   same state.
3. **The resume itself was late:** the uncapped ladder put attempt 5 at +31 s. **Fix:** capped at
   4 s, 15 attempts (the 14 s outage resumes at +15 s).

Also read in that log: Android Chromium reached `connectionState=failed` while
`iceConnectionState` stayed `disconnected`, so `connectionState=failed` now triggers the restart
too (`mediaPathDown` reads both). And the resume decides from the inbound audio packet count
across the outage, not from a state that may still read `connected` on a path carrying nothing.

**The restart budget counts per media LOSS, across pairings** (`CALL_ICE_RESTART_ATTEMPTS`). An
offer that went into a dead socket costs one restart - the price of a bound a flapping peer cannot
escape, since the keepalive can now break a pairing every 20-30 s. It is CHARGED when the offer is
actually made (`sendIceRestartOffer`, after its pairing check; the polite side's request when it is
sent), so a restart dropped in the queue costs nothing. It is REFUNDED on evidence, not only on a
state transition: when ICE connects, when a resume finds MORE packets after the outage than before
it (unreadable stats are no evidence, and refund nothing), or when
the inbound packet count at a new break is above the count taken when the last restart's
negotiation completed (`packetsAtRestart`) - a restart that worked while ICE never left `connected`
(review of #2148: otherwise a long call ended at its third blip). **Every queued step belongs to
the call it was queued for**: a step whose call is over (another call, idle, or the 1.5 s ended
summary) is dropped - SILENTLY when it is still that call's ended summary (an ordinary hangup
delivers both the MLS hangup and `PeerLeft`: expected), logged once per call
(`... dropped - the call is now ...`) when it met a different call or none - and `failCall`
on a call already over does nothing - so a late `PeerLeft` or restart can never end the next call
or print a second "terminal failure". F6 (the POLITE side's own pending offer, lost with the dead socket) is built: `restartIfMediaDidNotSurvive` rolls it back (`rollbackPoliteOffer`) on the resume, so it no longer heals by colliding with the initiator's next offer. F7 (a resume straddling an ICE `failed` charges two restart units) is recorded, bounded, not built (backlog). The resume ladder has no jitter: two clients that lost the same
network at the same moment retry in step (P3 in [backlog](../../backlog.md)).

**A BEHAVIOUR CHANGE: A SUSPENDED APP NOW LEAVES THE CALL.** The keepalive's Pong comes from a
RUNNING process. An iOS or Android app the OS froze mid-call (screen locked, sent to the
background) answers nothing, so it is held dead 20-30 s in and its partner gets `PeerLeft` ~60 s
later; before, its half-open socket kept the seat "present" indefinitely. Whether the bench phones
stay running in a call is owed: CALL-L1 row 11.

**AN ACCEPTED COST: AN APP KILLED BY THE OS NOW LOOKS LIKE A BLIP.** A killed app sends no Close
frame and no MLS hangup, so the server cannot tell it from a network loss: the partner sees
"Reconnexion..." for the 60 s grace, then `PeerLeft`, where it used to get `PeerLeft` at once. A
deliberate hangup (the button, a page closed by the user - the browser sends a Close frame) still
ends the call immediately.

**THE UI CONTRACT: `callService.reconnecting` (a `Writable<boolean>`), shown with
`m.call_reconnecting()` ("Reconnexion..." / "Reconnecting...").** `true` while a call in `incall`
that had connected is getting its connection back: this device's signalling is resuming, the other
party's is (`PeerAway`), or ICE is not `connected`/`completed` after having been. `false` outside a
call, while ringing or connecting (that is `calling`), and as soon as the ended summary shows. Every
change is logged with its three facts: `[Call] reconnecting=<bool> (signalling=lost|up
peer=away|present ice=<state>)`. **No component reads it in this change (#2137)**: the screen shows
"Reconnexion..." once the call UI of #2138, stacked on it, subscribes to it. Until then the call
survives the blip with nothing on screen saying so.

**Pinned by** `CallService.p2p.test.ts` ("a network blip does not end the call": fake socket, fake
peer connection with rollback and inbound packet stats, fake `setTimeout` stepped through the
ladder, no real sleep - including "the bench outages of 2026-10-19, replayed": 6 s, 14 s on each
phone, 90 s on each phone) and `apps/call-service` (`src/p2p.rs` seat tests,
`tests/p2p_signalling.rs` drop / resume / Close / grace-0 expiry / stolen token / a silent
half-open peer held dead by the keepalive, and its resume, over the real binary). **What the
fakes cannot prove:** the ORDER in which a real engine completes a rollback, an offer and a
remote answer. The async fake (`latency`) reproduces ONE interleaving class - an operation started
beside another overlapping it - and a mutation check shows it catches both a step run beside the
queue and a missing offer-number check; WebKit's and Chromium's real ordering is read only on a
phone. **Owed on a phone:** check CALL-L1 row 0 first (an idle call proves the Pong crosses the
tunnel and nginx), then steps 8-11
([device-verification](../../device-verification.md#call-l1-a-11-dev-call-between-the-two-bench-phones---owed-on-both)).
Not handled here: a phone that changes network WITHOUT its socket dropping relies on ICE alone
(`disconnected` -> one restart); cellular handover is unmeasured (no SIM on the bench).

## A call that never connected is said, and written so (2026-11-22)

**What happened.** A 1:1 call answered from the native ring on Android `1.7.2` never connected. The
callee did everything right (room ready, the offer received, the answer sent), then its ICE stayed
`new` for 27 s: no remote candidate ever arrived. The relay's record of the CALLER's socket - read
on production the next day - settled where they went: the caller sent its offer and then ZERO
`IceCandidate` frames in 7.7 s (the relay relayed all of the callee's to it), and its socket was
then reset without a Close frame (`transport-error`), never resumed. The server lost nothing; the
caller's peer connection produced no candidate, most likely because its network was gone. On the
callee the screen said "Connexion..." for those 27 s, and the record said "answered". Each of those
is a gate that was missing, and this section is what closes them.

| Field / line | Where | What it separates |
| --- | --- | --- |
| `cands_in=h<n>/s<n>/r<n>` and `cands_out=` in `[CALL_REPORT]` (`/p<n>` only when a peer-reflexive one was signalled; `-` with no peer connection) | `buildCallReport`, counted on the `CallLeg` (`candsIn` on arrival in the `IceCandidate` frame handler, so a buffered one is not counted twice; `candsOut` in `onicecandidate` only once `sendSignal` handed it to an OPEN socket - what was merely gathered is the `ICE gathering complete` line), reset per peer connection; a candidate line of no known type is a WARN on either side, never counted | a party that gathered nothing (`cands_out=h0/s0/r0` on ITS report) from candidates lost on the way (its `cands_out` > the other's `cands_in`) from candidates that arrived and failed (`cands_in` > 0, ICE `failed`) |
| `[Call] first remote <type> candidate (<transport>, ice=<state>)` / `first local <type> candidate (<transport>) sent` | `countRemoteCandidate`, `onicecandidate` | when each kind of path became possible - one line per type, never per candidate, never an address |
| `PeerAway.disposition` (`transport-error`, `stream-ended`, `send-failed`, `keepalive-lost`) and `[Call] the other party lost its signalling connection (relay: <cause>, media had/never connected)` | call-service `peer_away` (main.rs), `peerAwayCauseOf` (`callLeg.ts`) | HOW the other party's socket died, as the one witness that saw it recorded it (`Disposition::as_str`). Absent on the wire when unknown, so a client older than the field reads the frame it always read; this client logs `unstated` (an older relay) or `unrecognised` (a newer token), never the raw string |
| `[Call] peer_lost=<bool> before the first connection (...)` and the `peer-lost` status | `CallService.peerLost`, `callStatusKind` | the screen and the Android ongoing notification say "<name> a perdu la connexion..." (`call_peer_lost`, `call_peer_lost_unnamed`) instead of a silent "Connexion..." while a 1:1 call's other party is away before any media; after a first connection it stays "Reconnexion...". On the CALLER too: it stays `calling` until its media connects, so a callee gone after answering would have read "ringing" |
| `WARN remote <kind> still muted after 5s - no media received (ice= gathering= cands_in= cands_out= signalling= peer=)` | `mediaLayers` | which layer stopped, in the line that says no media came |
| `[Call] ICE candidate error server=<host:port> code=<n>` (first per server and code) and `errors=<n>` on `ICE gathering complete` | `onicecandidateerror` | a STUN/TURN server that did not answer; the event's local address and error text are never logged |
| record `not-connected` with a **Rappeler** button: "Appel non abouti : la connexion n'a pas pu s'etablir" when THIS device's end was a failure (`failCall`, a failed answer, a refused resume, a seat that went away and never came back), a neutral "Appel non abouti" for a person's quick hangup or the other side's end (`callEvent.failed`, local, never on the wire) | `endCall(notify, reason, remoteOrigin, failed)`, `buildCallOutcomeText`, `MessageBubble` (`onCallBack`, passed only where an audio call can be placed) | a call that did not happen from one that did, and a failure from a change of mind - by facts, never by text. A group call never uses it: one member's leg that never connected ends nothing for the others (`groupHangupEndsRecord`); a `not-connected` hangup never makes a missed-call row on a device that has none (its sender may be the callee) |
| the record of a 1:1 call is written by the device that was IN it, from its own `connectedAt` | `ownsCallRecord` -> `utils/chat/callRecordOwner.ts`, read by `handleCallSignalForChat` before the service handles the same frame | the same record whether the relay's `PeerLeft` or the MLS hangup arrives first, and whatever the other side's build sends; the wire reason decides only on a device that was not in the call |

**What is still owed.** The cause of a party that gathers nothing after a LONG ring is not read: a
1:1 call rung 30-55 s on the bench phones, each side's `cands_out=` read, is the
backlog entry.

## The user's decisions of 2026-10-18

Four points of the revival, decided by the user. Each holds for every platform and is not to be
re-opened.

| # | Decision | Where it lands |
|---|---|---|
| (6) | **The caller's name on a silent ring comes from the PHONE'S LOCAL copy** - the same mechanism as the mention-name package (the device's own store of the people it shares conversations with), **never from the notification payload**. A caller the phone does not know shows the neutral "Canari call". | WP-C5 (Android) and WP-C6 (iOS). The ring push today still carries `callerName` / `senderName` / `groupName` (`CallsService.ringGroup`); they leave the payload when the native ring is rebuilt, never restored as a fix for an untitled banner (the SIXTH item above) |
| (ICE) | **`iceTransportPolicy` stays `'all'`**: direct first, Cloudflare TURN as the fallback. The trade (each party can learn the other's public IP) is accepted and owed to the privacy policy (F4 above). | `CALL_ICE_TRANSPORT_POLICY` in `CallService.ts` - unchanged |
| (block) | **No call crosses a block, in either direction, also inside a conversation that already exists**: `403 USER_BLOCKED`, a neutral message, never who blocked whom. | BUILT 2026-10-18 (WP-C7): `initiate`, `ring` and `room-token` refuse, and the client does not ring an invite across a block - [below](#the-switches-agree-and-a-silent-frame-stays-unread) |
| (7) | **Calls get their OWN per-conversation permission**, independent of the notification level (the user, asked whether a ring obeys a conversation at `none`: *"Could we add a 4th profile to allow or not calls?"*). | the section below |

## The call permission - its own setting per conversation (decided 2026-10-18)

**What it is.** Beside the three notification levels (`all` / `mentions` / `none`) a private
conversation carries a second, independent setting for this account: **calls allowed** or **calls
not allowed**. Whether a conversation may RING is a different question from how loud its MESSAGES
are, so it is not a fourth level: a member can keep a busy group at `mentions` and still take its
calls, or keep a DM at `all` and refuse to be rung by it.

**The default, and why.** Stored as `dm_group_members.callsAllowed` (migration 032), `BOOLEAN NULL`.
NULL means "never chose", and it resolves against the level: **calls ring unless the conversation is
at `none`.** An explicit true/false overrides the level both ways. Why this default is the least
surprising one:

- **A member who set a conversation to `none` asked it to be silent.** A phone ringing in full screen
  for that conversation is the loudest thing the app can do; nothing in "Aucune" says "except calls".
  It is also what such a member was already getting: at `none` the invite frame is sent silent.
- **Everybody else keeps what they expect from a messenger**: a DM at `all` or `mentions` rings.
- **NULL rather than a stored `true`** keeps the default MOVING with the level: a member who never
  chose and later mutes the conversation stops being rung, and unmuting rings again. A stored value
  would freeze whatever the level was the day the column appeared.
- **Old clients are safe by construction**: they never send or read the field, the column stays NULL
  for every row they touch, and NULL is the rule above - never "rings where the member refused".

The rule is ONE function on each side - `callsAllowedFor` in
`apps/chat-delivery-service/src/entities/group-member.entity.ts` and in
`frontend/src/lib/notifications/callPermission.ts` - each pinned by its own test
(`notification-preferences.controller.spec.ts`, `notificationPreferences.test.ts`).

**Where it is enforced.**

| Path | Who applies it | What a refused conversation gets |
|---|---|---|
| The ring PUSH (`POST /api/calls/ring`: FCM `call_ring`, APNs VoIP) - the only thing that rings a killed or backgrounded phone | **the server**, `CallsService.ringGroup` -> `membersWhoTakeCalls`, read at each ring, never cached | no push at all, whatever build the phone runs; logged `[ring] call=... withheld from N member(s) - calls not allowed in this conversation` (ids cut). The caller is told nothing - the call goes unanswered like any other |
| The in-app invite (MLS `call_invite` over the chat socket - ciphertext the server cannot read) | **the client**, from its copy in `notificationPreferences` | `CallService.handleCallSignal` does not ring (logged); `handleCallSignalForChat` writes the call as **MISSED at once** (`recordCallEnded` with outcome `not-answered`, final - the caller's later hangup leaves it), so the line is in the conversation instead of the ring. One predicate, one timeline writer |
| A native handler that decrypts a `call_invite` push (Android `CanariFirebaseMessagingService`, iOS `canari_push.mm` and the notification extension) | **never rings** (2026-10-30): the native ring is the server's `call_ring` alone, the one ring that passed `calls_mode`, the conversation's permission, the video rule and blocks. A decrypted invite is logged and dropped; `incomingCallScreen.test.ts` fails if either branch rings again | - |

**Stored and synced like the level.** On the member's own membership row: per ACCOUNT, every device,
survives a reinstall, ends with the membership (leaving and account erasure hard-delete the row -
`GroupMember.userId` is `delete` in `account-erasure-coverage.ts`, so the new column needs no entry
of its own). Written by `PATCH /api/mls/groups/:groupId/calls` `{ allowed: boolean }` (403 for a
non-member, 400 for a non-boolean); read in the same `GET /api/mls/notification-preferences` the
client makes at sign-in, as `groupCalls` (explicit choices only - an absent group never chose). It
refreshes on the same three occasions as the level
([chat-delivery](../../services/chat-delivery.md#a-conversations-notification-level---the-server-applies-none-and-counts-at-mentions-the-device-decides-the-banner)),
and the server reads the column at each ring, so a stale client copy can only mis-draw the in-app
ring of an OPEN session, never a push. **Named case: a cold start.** An invite replayed before the
first `load()` answers (or after it failed) finds no preference, so every conversation reads as
`all`: it rings in-app, and is written as `started` rather than missed, even where the member
refused. Holding the decision needs a counted wait on the replay path and a rule for a `load()`
that never answers, so it is left; the push is unaffected. **The endpoint's body is constant
(`{ ok: true }`) and the fan-out runs after the answer**, so neither the body nor the response time
tells the caller whether a callee refused (the count stays in the server log). `PATCH .../calls`
accepts a group conversation id too, though the control is drawn only in a direct one - WP-C11
(group calls) must decide what a group-wide refusal means before it draws the control there.
Like the level, it is a member's own setting on their
membership row, not a new processing purpose, so the register of processing is unchanged.

**The control.** `CallPermissionControl.svelte` (two radios, Paraglide `chat_calls_permission_*`, fr
+ en), drawn under the notification level in `ChatGroupPanel` - **only in a direct conversation of a
build with calls on** (`CALLS_ENABLED`), the only place a call can be placed today. Nothing is
checked until the store has answered, the rule `NotificationLevelControl` follows.

**Verified:** unit and component tests (server: the fan-out withholds a refused member and asks for
no token when nobody may be rung; the controller's read and write; the rule. Client: the store, the
missed line, the invite not ringing, the control). **Not verified on any device. Owed, on dev:** a
DM set to "not allowed" on one side - the other side's call goes unanswered, the open app does not
ring and shows the missed-call line, the server logs `withheld from 1 member(s)`; set back to
"allowed", it rings; a DM at `none` with no choice made does not ring; the control read once on the
Mi 9T and on the iPhone.

**WHAT THE REVIEW OF #1997 SAID WAS OWED BEFORE `CALLS_COMPILED` FLIPS** (2026-10-17). Built in
draft #2013 on 2026-10-18, PORTED onto `main` on 2026-10-21 (it predated #2158 and #2166, so it
was recreated, not rebased):

- **One key per direction, every frame bound to its kind** (`utils/callKeys.ts`,
  `utils/callFrameAad.ts`, `workers/encryption.worker.ts`). Each direction's key is
  `exportSecret(groupId, 'mls-webrtc-media-v2', '<callId>|<sender role>', 32)`; the role is
  `caller` on the device that rang (`startCall`) and `callee` on the one that answered
  (`acceptCall`), never the relay's `initiator`, which a resume or a replaced device can change.
  The caller sends with `caller` and decrypts with `callee`, the callee the reverse; the worker
  imports the send key for `encrypt` ONLY and the receive key for `decrypt` ONLY, and refuses a pair
  of EQUAL keys. Every frame's AES-GCM additional data is `canari-call-v2|<audio|video>` followed by
  the bytes it keeps in clear (none for audio, the VP8 payload header for video - the #2166 binding,
  kept). **The kind is handed to the worker by the page**, in each `RTCRtpScriptTransform`'s options
  (`{ side, kind, epoch }`, the track's own `kind`): the worker no longer reads it off the frame's
  class NAME, and a transform carrying no kind forwards nothing and says so. So: the two directions
  never share a `(key, nonce)` space; a reflected frame fails; an audio frame offered to the video
  receiver fails; another call's frames fail (the call id is in the export). Pinned by
  `encryption.worker.test.ts` (two KNOWN-ANSWER vectors computed with `node:crypto`, one audio, one
  VP8 interframe; reflection; wrong kind; equal keys) and `callKeys.test.ts`. **Not covered: replay
  WITHIN one direction and kind** - no sequence number is bound, so a frame replayed on the media
  path decrypts again; DTLS-SRTP's own replay window below the transform is what stands there.
- **F5 - a mismatch the user SEES.** Each receiver transform counts its decrypt FAILURES while it has
  decrypted nothing; at `DECRYPT_MISMATCH_FAILURES` (100, about two seconds of audio) the worker
  posts `undecryptable` once. A matching key opens the very first frame, so a working call never
  reaches the count: it is a proof, not a timer. The page (`CallService.onUndecryptable`) reads it
  against THIS peer connection's evidence: no receiver decrypted anything (`e2eReceiverSeen`) -> an
  `ERROR E2E key mismatch` line and the `call_e2e_key_mismatch` notice, once per call; another
  receiver decrypts -> the keys agree and this receiver is broken another way, an ERROR line and no
  notice; a stale epoch (a replaced device's dead peer connection) -> ignored. A replaced device is
  judged on its own frames. A key AGREEMENT over signalling is still not built (the relay carries a
  closed set of frames); two exported logs settle it: one side's `send_fp` must equal the other's
  `recv_fp`. The call is not ended by it: the user is told, and hangs up. **A setup never outlives
  its call** (review of #2176): a hangup during the microphone prompt used to let `startCall` resume
  after `cleanup`, key a worker whose memo outlived the call, and leave the NEXT call silent under
  the previous call's keys - which this notice would have blamed on the app's version. Every await
  of `startCall`/`acceptCall` is now followed by `assertSetupLive` (a sequence bumped at each setup
  and each cleanup): a late microphone is stopped, late keys are zeroed and never posted, and no
  socket or ring follows (`CallSetupAbandonedError`, no toast). The ended summary counts as over
  too: ICE connecting inside it no longer turns `ended` back into `incall` (which skipped `cleanup`
  and left the microphone open), the signalling socket checks the same sequence before it opens, and
  `cleanup` settles a pending worker-key wait so its 3 s timer never reaches the next call.
- **The key log is a hash**: `media keys derived from MLS (role= send_fp= recv_fp=, sha256)`, the
  first 4 bytes of each key's SHA-256 (`keyFingerprint`), never key bytes. A build older than
  2026-10-21 printed key bytes: never paste its `fp=` line.
- **F4 - who sees what**: row C21 and a Cloudflare Realtime TURN processor row in
  [register-of-processing](../../compliance/register-of-processing.md), marked owed review. The
  matching `/legal/privacy` paragraphs (sections 2, 3 and 4, the wording of #2013) are HELD in a
  separate draft pull request: **owed the owner's yes (Q5) before calls ship**, since merging them
  would publish a policy for a feature not yet in production.
- **The call report** (WP-C2, #2011 ported the same day): [revival plan section 6](calls-revival-plan.md#6-observability---a-call-report-that-carries-evidence).

**Wire**: `mls-webrtc-media-v2` and the AAD are INCOMPATIBLE with every build before them - audio
was sent with no AAD under one key until then. Both ends need this build; calls run on dev builds
only, so no shim exists ([legacy-compatibility](../../legacy-compatibility.md#nothing-to-remove---a-call-media-frame-is-v2-only-2026-10-21)).

## The switches agree, and a silent frame stays unread

**Two facts since 2026-10-21 (B2').** The owner decided that the first production calls ship
without the native ring, so `callsCompiled.test.ts` now reads TWO constants: the ring's four
switches (the Kotlin `CALLS_ENABLED`, the ObjC `kCanariCallsEnabled`, `voip`,
`USE_FULL_SCREEN_INTENT`) agree with `CALLS_NATIVE_RING_COMPILED`; `audio` and the microphone purpose
strings agree with `CALLS_COMPILED`; and the ring is never on while `CALLS_COMPILED` is off. Nothing
flipped: every value was `false` / absent and stays so. What the iPhone without a VoIP token is sent
for a ring (an FCM ALERT titled with the caller's name, `ringViaFcm`) is unchanged and is the owner's
call with the audio enablement. The paragraph below is the 2026-10-18 shape.

**One test, one fact (2026-10-18).** `frontend/src/lib/mobile/callsCompiled.test.ts` reads
`CALLS_COMPILED` from `features.ts` and asserts that the other switches of the table at the top
of this page AGREE with it - the Kotlin `CALLS_ENABLED`, the ObjC `kCanariCallsEnabled`, the `voip`
and (since 2026-10-20) `audio` entries of `UIBackgroundModes`, the `USE_FULL_SCREEN_INTENT` tag -
that no build step (`ios.yml`, gradle) writes a call switch in, and that the microphone purpose
string (base `Info.plist`, `fr.lproj`, `en.lproj`) names calls exactly when calls are compiled. It
replaced three tests that each asserted "off" (`iosCallDeclarations.test.ts`, two cases of
`androidFcmManifest.test.ts`, one of `pushSilentDecrypt.test.ts`): a hard-coded "off" fails the
revival commit for doing its job, an agreement fails it only when it forgets one of the six. Read
as text: it proves what is written, never what runs.

**The revival no longer reopens the Android push lane.** The Kotlin silent-frame guard used to be
`silent && !CALLS_ENABLED && isKeyDistribution != true`: flipping the switch would have decrypted
EVERY silent frame again - every read receipt, 10.7 s of Argon2 each on a Mi 9T (NOTIF-11) - to find
the rare silent `call_invite`. Nothing needs that decrypt: every current caller rings through the
cleartext `call_ring` push, sent and awaited BEFORE the MLS invite (a refused ring ends the call),
and stops it with `call_ring_end`. The guard is now `silent && isKeyDistribution != true`, identical
today (the switch is off) and unchanged by the flip; `pushSilentDecrypt.test.ts` fails if it ever
reads the switch again. The MLS `call_invite` branch below it rings nothing since 2026-10-30: a
decrypted invite skipped every rule the server's `call_ring` applies, so it is logged and dropped.

**A call is never placed across a block (WP-C7).** `initiate` refuses `403 { code: 'USER_BLOCKED' }`
when a block stands between the caller and the other member, in either direction - before a room is
bound, so no ring window opens, no invite leaves and nothing rings, in-app or native. `ring`
refuses it again before the fan-out and before the answer window opens: between `initiate` and
`ring` the caller waits on the first microphone prompt with no limit, so a block set meanwhile is
caught there, and a refused ring already ends the call on the client. `room-token` refuses the same
for a block set while the call rang; the callee asks for the token BEFORE it sends `call_answered`,
so a refused answer tells nobody it was answered (its siblings stop ringing one round trip later).
The client reads the code (`CallInitiateError.code`) and says `call_unavailable` ("this call cannot
be placed"), never who blocked whom ([moderation-and-blocking](../../moderation-and-blocking.md#what-a-block-does-exhaustively)).
A MODIFIED client that skips `initiate` and `ring` and sends the MLS `call_invite` itself does not
ring the in-app UI either: `handleCallSignal` asks `isBlockedWith` before it rings, and a failure to
ask does not ring (logged at error). Pinned by `calls.service.spec.ts`, `callFailure.test.ts`,
`CallService.callsEnabled.test.ts` and `CallService.p2p.test.ts`. **Any block with any other member
refuses the WHOLE call** - right for 1:1, which only the client enforces today; WP-C11 must decide it
for a group ([group calls](../../decisions/group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md)).

## Audio quality, measured 2026-10-19

**The report.** The user: the call audio "sounds horrible", then "un bruit informe au lieu d'un son"
(a formless noise instead of a sound). The same day's phone reading (Mi 9T calling the iPhone 12,
`1.3.1-alpha.1`, [device-readings](../../device-readings-2026-10.md), CALL-AUDIO-1): clean network
(jitter 3-19 ms, ~0 loss, `host/udp`), yet the Mi 9T's NetEq logged 14,568 `Decode error` (~30 % of
the iPhone's 50 packets a second), 62 % of samples concealed, `audioLevel` 1.000.

**The rig.** [`tools/call-audio-fidelity`](../../../../tools/call-audio-fidelity/README.md): two
headless Chrome 155 processes, each with a fake microphone playing a known 12 s reference (sweep,
speech-like, tones, noise), call each other through the app's IMPORTED capture constraints, sender
parameters and E2E worker, in `CallService`'s order. The receiver records the decoded audio at
48 kHz; every decrypted payload is looked up, by a 32-bit FNV-1a hash and its length, among the
payloads the other side encoded (a membership check, not a full byte compare);
`getStats()` every second. `bun tools/call-audio-fidelity/rig.mjs` (about 45 s a row; run nothing
heavy beside it), `--reanalyze <dir>` re-scores saved recordings, `bun test tools/call-audio-fidelity`
self-tests the metrics (in `make test-ci-scripts`).

**Results** (Chrome 155 to Chrome 155, loopback, one host; `match` = median correlation of 50 ms
blocks with the reference; LSD on the speech segment):

| Row                                                                    | match | bit-exact frames | LSD dB | bandwidth Hz | dropouts (ms) | concealed % | verdict              |
| ---------------------------------------------------------------------- | ----- | ---------------- | ------ | ------------ | ------------- | ----------- | -------------------- |
| app (as shipped, E2E on)                                               | 0.98  | 1726/1726        | 3.95   | 10412        | 1 (170)       | 0           | PASS                 |
| app, far end talking                                                   | 0.98  | 1722/1722        | 4.22   | 10412        | 1 (170)       | 0.4         | PASS                 |
| app, no E2E transform                                                  | 0.98  | -                | 3.92   | 10412        | 1 (170)       | 0           | PASS                 |
| voice processing off                                                   | 0.99  | 1734/1734        | 2.67   | 19515        | 0             | 0           | PASS                 |
| app, 5 % loss                                                          | 0.94  | 1671/1671        | 5.13   | 10011        | 1 (160)       | 4.5         | PASS                 |
| no E2E, 5 % loss                                                       | 0.95  | -                | 5.06   | 10011        | 1 (160)       | 4.8         | PASS                 |
| app, 15 % bursty loss + 40 ms jitter                                   | 0.89  | 1473/1473        | 6.75   | 8067         | 4 (350)       | 13.7        | (not gated)          |
| RED first                                                              | 0.98  | 1720/1720        | 3.95   | 10412        | 1 (170)       | 0.1         | PASS                 |
| DTX on                                                                 | 0.98  | 1711/1711        | 3.96   | 10412        | 1 (170)       | 0           | PASS                 |
| callee audio on a NEW m-line, receiver transform attached in `ontrack` | 0.96  | 1754/1754        | 4.15   | 10412        | 1 (160)       | 0           | PASS                 |
| FAULT: wrong key on the callee                                         | 0.00  | 0/0              | 29.2   | -            | 7610          | 0           | silence              |
| FAULT: the sender encrypts twice                                       | 0.06  | 0/1735           | 29.3   | -            | 610           | 53.1        | loud noise, clipping |
| FAULT: no receiver transform                                           | 0.07  | -                | 48.0   | -            | 600           | 53.7        | loud noise, clipping |

**What it says.**

1. **The app's own path does not corrupt audio.** Chrome to Chrome, both directions, every role,
   clean or lossy, with RED or DTX: every decrypted payload's hash matches an encoded one and
   the output correlates 0.94-0.98 with the reference. The E2E transform costs nothing measurable
   (app vs no-E2E: same LSD, same concealment under loss).
2. **The phones' symptom has ONE signature in the rig: bytes that are not Opus reaching the
   decoder.** Ciphertext into the decoder (no decrypt, or a double encryption decrypted once) gives
   ~53 % concealment, full-scale samples and a noise floor of -13 to -21 dBFS: the Mi 9T's 62 %,
   `audioLevel` 1.000 and "formless noise". A wrong key gives SILENCE (every frame dropped), never
   noise, so the F5 key mismatch is not this defect. Random bytes break Opus's framing rules
   (RFC 6716 R1-R7) about half the time, which is the decoder's `Decode error` share.
3. **(Corrected 2026-10-20: it was the Chromium receivers - every Chromium client short-circuited
   both transforms, [CALL-E2E-BYPASS-MI9T](#call-e2e-bypass-mi9t-2026-10-20---chromium-short-circuits-a-transform-assigned-one-task-late).)** **So the fault sits on a side the rig does not run**: the iPhone's WebKit sender (WebKit's
   encoded transform handing over, or sending, something other than one encrypted Opus frame) or the
   Mi 9T's Android WebView receiver not decrypting. Both are named by the log line below.
4. **Voice processing, not the codec, sets the band**: with the app's `echoCancellation`,
   `noiseSuppression`, `autoGainControl` the sweep falls 10 dB by 10.4 kHz (tone at 10 kHz -6 dB)
   and one ~170 ms onset after a pause is gated - identical with and without E2E, absent with
   processing off (19.5 kHz). That is Chrome's standard voice chain, wideband-plus, not "horrible".
5. **Clipping under loss.** Opus concealment overshoots: 0-3215 full-scale samples per 12 s under
   5 % loss, varying run to run, with and without processing. Not gated on lossy rows.
6. **DTX and E2E.** With `usedtx=1` Chrome hands the sender transform 0-byte frames in every pause;
   the worker encrypts them into 28-byte packets, so DTX would save nothing under E2E. The app does
   not negotiate DTX.
7. **The lot 1 note above was narrower than it read** (corrected there). A receiver transform
   attached in `ontrack` for a transceiver a RENEGOTIATION created decrypts every frame in Chrome
   155 (row "new m-line"); the silence measured on 2026-10-17 was a transform attached late to a
   receiver already running.

**The change (draft PR).** The worker checks every plaintext audio payload against RFC 6716 R1-R7
(`utils/opusPacket.ts`): on the sender BEFORE it encrypts, on the receiver AFTER it decrypts, and on
a receiver payload that fails it, tries to decrypt it AGAIN - success is proof the sender encrypted
twice. It forwards everything unchanged (a witness, not a filter; the decoder rejects such a frame
anyway). `CallService` logs:

- `[Call] ERROR E2E sender: audio payload is not an Opus packet (N so far; len= toc= pt=)` - this
  device's ENGINE handed the transform something that is not Opus (or the transform runs twice);
- `[Call] ERROR E2E receiver: ...` with NO sender line on the other device - it was damaged after
  the other side's check, or arrives undecrypted;
- `[Call] ERROR E2E receiver: audio frames decrypt TWICE` - the other device encrypts twice.

Empty frames (DTX) are exempt, and so is any frame whose metadata does not NAME `audio/opus` (a RED
or CN frame is not an Opus packet; an engine that omits `mimeType` gives no way to tell). A
`getMetadata()` that throws is logged as a worker `warn` and costs no frame. The rig ASSERTS the
silence: `verdict()` fails any row whose log carries an `opusInvalid` or `doubleEncrypted` line,
and the double-encryption fault logs both sender and receiver lines from the first frame. Pinned by
`encryption.worker.test.ts` and `opusPacket.test.ts`.

**Owed on the phones (the next reading separates the hypotheses from the app log alone):**

| On which device                        | Read                                                                      | Means                                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| iPhone (sender of the noisy direction) | `ERROR E2E sender` lines; the count of `E2E encrypting audio`             | WebKit's sender frames are not single Opus packets, or the transform is applied twice |
| Mi 9T (receiver)                       | `E2E decrypting audio (N frame(s))` growing at ~50/s while it hears noise | it DOES decrypt: the bytes were wrong before encryption (iPhone side)                 |
| Mi 9T                                  | no `E2E decrypting audio` at all, or `WARN late E2E receiver transform`   | its receiver is not decrypting: ciphertext reaches its decoder                        |
| Mi 9T                                  | `ERROR E2E receiver: audio frames decrypt TWICE`                          | the iPhone encrypts each frame twice                                                  |
| both                                   | the other direction (Mi 9T heard on the iPhone)                           | not read on 2026-10-19 (store build not inspectable)                                  |

**The witness may be blind on the iPhone.** It accuses only a frame whose metadata names
`audio/opus`; if WebKit's `RTCEncodedAudioFrame.getMetadata()` omits `mimeType`, the iPhone logs no
`ERROR E2E sender` line whatever it sends, so an ABSENT sender line there proves nothing. The Mi 9T
receiver (Chromium) carries `mimeType` and is the side to read.

The in-app log was batched during that reading (LOG-1); read the lines from the console live, as the
reading did. A decisive check that needs no new build: call each phone from desktop Chrome on
`dev.canari-emse.fr` (the rig's engine). The phone that plays noise from a desktop caller, or makes
a desktop play noise, is the one at fault.

### The iPhone's sender, read from the code (2026-10-19)

The desktop-vs-phone reading (device-readings, 2026-10-19) put the noise on the iPhone's SENDER:
desktop Chrome and the Mi 9T both hear it as noise (58-68 % concealed, no loss), every Chromium
pair is clean. The receivers logged no `E2E decrypt failed`, so the iPhone's frames AUTHENTICATE
under the call key and still decode as garbage: what the iPhone encrypted was not one Opus packet.
Read against the app and WebKit's source (`RTCRtpScriptTransform`, `RTCEncodedStreamProducer`,
`LibWebRTCRtp{Sender,}TransformBackend`, `RTCEncodedFrame`), ranked:

| #   | Hypothesis                                                             | For                                                                                                                                                                              | Against                                                                                                                                                                                                                                                                                 |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | Each frame passes the sender transform TWICE (double encryption)       | The only rig fault whose frames authenticate AND decode as noise: 53 % concealed, full scale, ~half `Decode error`. Engine-independent of codec.                                 | No path found: the app attaches one sender transform per `addTrack` (`if (sender.transform) return`); WebKit registers its backend as the frame transformer once (`m_isRegistered`), has ONE input-callback slot and replaces a previous transform's backend (`takeBackend`), not adds. |
| H2  | WebKit hands the sender transform something other than one Opus packet | WebKit-only, both initiators. `RTCEncodedFrame.data` copies the libwebrtc payload with no prefix, so it would sit in WebKit's libwebrtc audio path, which this repo cannot read. | WebKit's own tests run Opus through audio script transforms; no WebKit bug names it.                                                                                                                                                                                                    |
| H3  | WebKit negotiates and sends a non-Opus codec (RED, CN, G.722, PCMU)    | Safari's offer order was never logged.                                                                                                                                           | The answer picks a codec both sides decode, and a RED/PCMU payload decrypted intact decodes cleanly (rig row "RED first"); a codec mismatch is silence or clean audio, never noise.                                                                                                     |
| H4  | `configureCallAudioSenders`' `maxBitrate` on WebKit                    | It runs after every remote description.                                                                                                                                          | A bitrate cap changes the encoder's target, never the packet's validity; WebKit refuses a malformed `setParameters` rather than applying it.                                                                                                                                            |
| H5  | The iPhone sends some frames bypassing the transform (clear Opus)      | -                                                                                                                                                                                | A receiver drops a frame that does not authenticate (`E2E decrypt failed`, silence), it never decodes it: noise needs bytes that authenticate.                                                                                                                                          |

**The cause is NOT known, and nothing here changes what is sent.** No code path for H1 was found,
and the iPhone classes close by hardware, never by a fix against a suspected bug nobody has seen;
so the change is DIAGNOSTICS ONLY, built so the next iPhone call separates the hypotheses from the
app log alone. The worker forwards every frame as before; the rig row "the sender encrypts twice"
stays a FAULT row, and shows the receiver's `decrypt TWICE` witness firing.

**The diagnostic** (no payload byte leaves the worker; a clean call adds three lines per device):

- `[Call] E2E sender transformer #N (K sender in this worker): first frame audio mime= pt=` - ONE
  line per transformer. One sender per track: a second audio `sender` count in one call is a
  double attach, and `mime`/`pt` is the codec WebKit feeds the transform (H3).
- `[Call] E2E sender audio #N: F frame(s), not-opus= repeated-ts= own-iv= len=min..max avg= toc=configC/codeK (P%)`
  once after 50 frames, then every 1500 frames (~30 s) ONLY while an anomaly counter is non-zero,
  as `ERROR`. `own-iv` counts inputs that START with one of the last 64 IVs this worker produced:
  its own output handed back, a double pass (H1), exact and with no decrypt. `repeated-ts` counts
  RTP timestamps the same transformer already saw (one frame handed over twice). `not-opus` is H2
  (on an engine that names `audio/opus`), and `len`/`toc` say what the input looks like.
- `[Call] audio send=<mime> pt= ch= [fmtp] recv=... | local m=audio <order> | remote m=audio <order>`
  3 s after `connected` - the codec each direction is BOUND to, and both SDPs' offer order (H3).

**What the next iPhone call must show** (a dev pre-release, the iPhone calling or called by desktop
Chrome, the iPhone's log read live):

| iPhone log                                                     | Desktop hears | Means                                                                          |
| -------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------ |
| `own-iv` > 0, or two `sender transformer` lines for audio      | noise         | H1: each frame passes the transform twice; the transformer lines name which    |
| `not-opus` > 0, `own-iv=0`                                     | noise         | H2: WebKit hands the transform non-Opus; `len`/`toc` say what                  |
| `repeated-ts` > 0, `own-iv=0`                                  | noise         | WebKit hands the same frame over twice (two plaintext copies)                  |
| all zero, `mime=audio/opus`, `audio send=audio/opus`            | noise         | the bytes go wrong AFTER the worker (WebKit's packetiser): not ours to see     |
| `mime`/`audio send=` not Opus                                  | noise         | H3: the codec WebKit actually sends                                           |
| all zero                                                       | clean         | not reproduced on that build: read again before anything else                  |

### The Mi 9T logged no worker line at all (`1.3.1-alpha.2`) - the worker is now ASKED

**What was read** (device-readings, `1.3.1-alpha.2`, five calls, both roles): the Mi 9T logged the
main thread's `E2E sender/receiver transform attached` and `audio send=` lines and NOTHING the
worker posts - no `transformer #N`, no `sender audio #N`, not even the first-frame `E2E
encrypting/decrypting audio (1 frame(s))`.

**What the code rules out.**

- The worker IS started and its messages DO reach the main thread at least once: both `attached`
  lines are written only after `ensureWorkerKeyReady` received the worker's `keyReady`.
- The bridge logs every kind it is sent (`getOrCreateEncryptionWorker`), and `appendLog` is a bare
  `console.log`.
- Nothing is rate-limited past the first frame: `transformer` and `encryptOk`/`decryptOk` post on
  frame 1, the sender shape on frame 50 (1 s).
- There is ONE transform path (`RTCRtpScriptTransform`; the legacy `createEncodedStreams` was
  removed in lot 1).

**What the readings rule out.** On `1.3.1-alpha.1` the Mi 9T paired with desktop Chrome was CLEAN
both ways (0 decode errors, [device-readings](../../device-readings-2026-10.md)). Desktop Chrome
encrypts (the rig taps it), so the Mi 9T's receiver transform decrypts, and its sender transform
encrypts: frames DO reach the Mi 9T's worker. **So the likely fault is posts from inside the
transform not reaching the main thread on Android WebView 152**, not a transform that is off. That
is an inference from two builds; the next reading settles it. **REFUTED 2026-10-20**: both Chromium
ends were bypassing, so the clean pairing carried clear audio, see [CALL-E2E-BYPASS-MI9T](#call-e2e-bypass-mi9t-2026-10-20---chromium-short-circuits-a-transform-assigned-one-task-late).

**Desktop Chrome 152 does not reproduce it.** The rig run on Chrome for Testing 152.0.7977.82 (the
WebView's major) and on 155 shows every transform-context line and the transform in the path:
1,721-1,726 sender frames and 1,747-1,820 receiver frames per 34 s.

**The change.** The worker counts every frame each side is handed, BEFORE anything can drop or
throw, and answers `{ type: 'report' }` from its `onmessage` - the path `keyReady` already crosses
on the Mi 9T. `CallService` asks twice per call, 5 s after the first `connected` and at the end
(before the worker is terminated), and logs ONE line each (`utils/callE2eReport.ts`):

```
[Call] E2E worker report (5 s after connected): transformers sender=1 receiver=1 | frames in sender=250 receiver=251 | encrypted audio=250 video=0 | decrypted audio=249 video=0 | decrypt-failed=0 short=2 (empty 2) no-key=0 not-opus sender=0 receiver=0 double=0 | engine=Chrome/152 attr sender=native receiver=native
```

Rules for the line:

- It starts `ERROR` when a side has no transformer or no frame, or when non-Opus audio crossed.
- A missing NATIVE `transform` attribute (`sender.transform = x` would then be a plain property) is
  a fact, not a verdict: with a side at 0 frames it joins the `ERROR` ("the media may flow around
  the worker"); with both sides fed it is a note, without `ERROR`.
- "No frame" is judged at the end of a call ONLY if the 5 s report ran: a call hung up a second
  after connecting may legitimately have received nothing. Decided by which report ran, not a clock.
- The end line carries the call id: `(call end, call=<id>)`.
- No answer within 1.5 s is its own `ERROR ... the worker did not answer` line.
- A call that never connected owes no report.

**The receiver's silent drop is counted too.** A receiver frame shorter than an IV was dropped with
no trace. The rig shows they exist: 18-39 EMPTY frames per 34 s on Chrome 155, 110 on 152, none
from the app's sender. They are counted in `short=` (empty ones without a line), and a non-empty
one is named.

**The rig.** It asks the same report and FAILS an E2E row whose sender or receiver transform saw no
frame (`transform-in-path`). The FAULT row "no receiver transform" now fails on it too: tx=1722,
rx=0. Pinned by `callE2eReport.test.ts`, `encryption.worker.test.ts` and `CallService.p2p.test.ts`
("the E2E worker report").

**What the next phone call must show** (Mi 9T, each line read from its console):

| Report line on the Mi 9T                                               | Means                                                                                                                                                          |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| present, frames in sender/receiver ~250 each at 5 s, `decrypted` close | the transform IS in the path; the per-frame lines are lost because posts from inside the transform do not reach the page on this WebView. Read `not-opus` here |
| `the worker did not answer in 1500 ms`                                 | once a transform is attached, nothing the worker posts reaches the page (`keyReady` came before)                                                               |
| `transformers sender=0` or `receiver=0`                                | the engine never handed the worker that side's transformer                                                                                                     |
| transformers 1, `frames in` 0 on a side                                | the transformer exists and is never fed: media flows around it                                                                                                 |
| `attr ... absent` with a side at 0 frames (`ERROR`)                    | this WebView may route media around the worker: read the other device for `E2E decrypt failed` before calling it unencrypted                                   |
| `attr ... absent`, both sides fed (a note)                             | the attribute is missing but the transform runs; not a fault by itself                                                                                         |
| `not-opus receiver` > 0 while hearing the iPhone                       | the iPhone's frames decrypt to non-Opus (H2/H1 above); `double` > 0 is H1                                                                                      |

**The desktop counterpart is a command now.** `tools/cross-client-harness/callpeer.mjs` starts a
harness profile with a fake microphone, tracks the page's peer connections, can dial or accept, and
prints the RECEIVER's concealed %, loss, jitter and codec every 5 s. It also writes the samples and
every `[Call]` line (the worker report included) to a JSON file. The by-hand reading of 2026-10-19
becomes `bun callpeer.mjs --browser w3 --launch --url https://dev.canari-emse.fr/chat --accept`
([README](../../../../tools/cross-client-harness/README.md#callpeermjs---a-desktop-chrome-as-the-other-end-of-a-phone-call)).

**TURN / server.** Every row runs `host/udp` on loopback; nothing here exercises TURN. The phone
reading's `TURN CreatePermission error response` (403 and 600, CALL-TURN) is NOT a credential
fault: Cloudflare refusing relay pairs to private or IPv6 peers that could never carry media, none
when both ends relay; and the relayed path itself carries clean E2E audio over UDP, TCP and TLS 443
([readings, 2026-10-20 afternoon](../../device-readings-2026-10.md#2026-10-20-afternoon---v131-alpha4-across-networks-forced-relay-tcp-and-tls-turn-a-nated-hotspot)).

#### The native lines of a call on the Mi 9T, re-read (2026-12-05)

The counts of the
`1.8.7-alpha.2` sitting ([device-verification](../../device-verification.md#the-mi-9t-and-web-readings-of-2026-12-04-187-alpha2-the-call-wait-reads-the-server-epoch-the-back-link-after-a-share)), each line explained:

- **`TURN CreatePermission error response`, `code=600` x80 and `code=403` x12** over three calls and
  their rings: about 30 a call, the rate CALL-TURN measured in October (30 in one natural call), so
  the same cause and no regression. `403` is Cloudflare refusing to relay to a private IPv4 peer;
  `600` is the value libwebrtc reports for an error response that carries no `ERROR-CODE` attribute,
  seen on the WebView's wildcard relay ports. Both are permissions libwebrtc asks for every pair of a
  local relay candidate with a remote candidate the relay cannot reach, the pair is dropped on the
  refusal, no selected pair was ever among them, and none appear when both ends relay. A refused
  permission relays nothing, so it costs nothing on the budget the meter reads (relayed egress, B7).
  **Nothing to change on the server**: production relays through Cloudflare TURN (the `coturn` of
  `infrastructure/local/` is the local stack's only), and no setting of `calls.service.ts`'s
  `ice-servers` or of `CALL_ICE_TRANSPORT_POLICY` removes the pairs without removing a path - `relay`
  would bill every call, and dropping the private host candidates would lose the LAN direct path
  these calls actually ran on.
- **The web seat printed only `ICE candidate error ... code=701`**, and that is not a contradiction:
  `CreatePermission` refusals are libwebrtc's own log, which a page never sees (only an allocation
  failure fires `icecandidateerror`), while `701` is the event this page logs (above).
- **`stun_port.cc Binding request timed out` x4**: a STUN binding to the STUN server that got no
  answer, on a call already connected; the WebView log names no socket, so which network it was sent
  on is not read here.
- **`AppOps: attributionTag  not declared in manifest` x208** is the system's audio service, not the
  call code ([mobile](../mobile.md#appops-attributiontag--not-declared-in-manifest-is-the-systems-audio-service-not-this-app-2026-12-05)).

## Group calls - a peer-to-peer mesh up to 4 in audio, 3 in video (owner decision D-A, 2026-10-31)

**Decided, not built** - the input of WP-C11
([revival plan](calls-revival-plan.md#10-the-work-packages-in-order)). A group call is a mesh of the
1:1 peer connections this page describes, one per other participant, up to **4 participants in
audio and 3 in video**; beyond that a relay SFU carries it. The numbers come from the Q3 mesh probe
([revival plan, section 14](calls-revival-plan.md#14-probes-of-2026-10-16-clients)): every
receiver costs the SENDER one more encode, and the Mi 9T encoding 720p for two receivers already
dipped to 18-23 fps at 19-24 ms of encode per frame per receiver, while audio is capped at
48 kbit/s a peer (`AUDIO_BITRATE_VOICE`; ~50 kbit/s on the wire in the audio rig), ~150 kbit/s up
for a 4-way mesh. **Decided by the owner on 2026-11-01**: past the cap EVERYONE moves to the relay
SFU mid-call, transforms in the path throughout (D1); both relays are kept - Cloudflare Realtime
serves now, the Rust `call-service` is kept working for the day the School opens UDP, one
server-side setting picks (D2); `call-service` is proven by an encrypted end-to-end call in CI (D3,
[built](../../services/call-service.md#the-end-to-end-call-in-ci)); direct peer to peer keeps no IP
masking (D4). Per-sender keys are built ([below](#one-key-per-sender-wp-gc1-2026-11-13)); the TURN
volume of a relayed mesh stays open, and the work
packages that follow are listed in order:
[backlog](../../decisions/group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md).

### One key per sender (WP-GC1, 2026-11-13)

A mesh carries N senders, so the 1:1 call's per-DIRECTION keys (`<callId>|caller`,
`<callId>|callee`) cannot name them. A group call exports ONE key per participant from the
conversation's MLS group, under its own label `mls-webrtc-media-group-v1`, with the sender's user id
as context: `<callId>|<userId lowercased>` (`utils/callKeys.ts`, `deriveGroupCallKeys`,
`deriveSenderKey`). Every participant derives the same N keys; each device encrypts with its own and
holds one receive key per other participant.

- **The worker** (`workers/encryption.worker.ts`) holds one send key and a MAP of receive keys:
  `setGroupKeys` replaces all of them at once (`keyReady`), `addReceiveKey` adds one participant
  (`peerKeyReady`, awaited before that participant's peer connection is made, so the rule "key the
  worker before the first track" holds per peer), `dropReceiveKey` removes one. Each RECEIVER
  transform is told whose frames it carries (`CallTransformOptions.peer`); the key is looked up per
  frame, and a frame of a participant the worker holds no key for is dropped and counted
  (`droppedNoKey` with its side and participant), never forwarded. A receive key equal to the send
  key is refused, in a set or an add, as two equal 1:1 keys already were. The worker's `report`
  counts each participant's receiver frames apart (`byPeer`: opened, failed, `droppedNoKey`; `''` is
  the 1:1 slot), so one leg that never opens is not hidden behind the others' totals - the CI mesh
  call judges every directed leg on it ([the mesh scenario](../../services/call-service.md#the-mesh-scenario-wp-gc2-2026-11-13)).
- **The 1:1 call is NOT the N=2 case, on purpose.** It keeps the v2 label and the role contexts, and
  its worker command `setKeys` is unchanged (one receive key in the worker's 1:1 slot, used by a
  receiver transform that names no participant). So a 1:1 call between a client of before 1.7.0 and
  a client of after derives the same two keys, and no shim is needed - nothing enters
  [legacy-compatibility](../../legacy-compatibility.md). A group call is offered only to clients that
  carry the group label (the server's `group_calls_mode`, WP-GC2). The two labels never meet: a key of
  one is never a key of the other (`callKeys.test.ts`).
- **What it does not prove.** Every member can export every member's key - the exporter secret is
  the group's - so a frame that opens under Bob's key was sealed by A MEMBER, not necessarily by Bob.
  The 1:1 roles were the same; the screen's claim stays "end-to-end encrypted", meaning nobody
  outside the conversation, never "this exact member" (the SFrame-over-MLS designs share this).
- **The epoch.** Each participant derives at its own moment, so an epoch move between two joins
  gives them different keys - the 1:1 call's known class, wider in a group because more members can
  commit; a live group call now rolls its keys on every epoch move ([rollover](#the-call-key-follows-the-groups-epoch-2026-12-10)). The worker's `undecryptable` report now names the participant whose frames never opened.

- **Key commands apply in the order posted.** The worker's handler awaits (digests, imports), so
  it runs every command on one promise chain: a `setGroupKeys` followed at once by an
  `addReceiveKey` can no longer finish after it and wipe it, and a `dropReceiveKey` can no longer run
  inside an add's import and be undone (review of #3489). Every participant id is lowercased in the
  worker as in the derivation, a drop without a participant is a `keyError`, and two participants
  posted one receive key are refused like a receive key equal to the send key.
- **One device per user in a group call (decided 2026-11-13, reversible).** Keys are per USER, so
  two devices of one person would seal under one key and one nonce space and could not be told
  apart. A user holds ONE seat: the second device's join REPLACES the first - call-service already
  evicts a sibling device in p2p mode, and the group client treats the replaced device as left.
  ([open-questions](../../open-questions.md#a-group-call-holds-one-device-per-user-decided-2026-11-13-reversible),
  read PASS on dev, [2026-12-14](../../device-verification.md#the-group-call-mesh-readings-of-2026-12-14-on-dev).)

Pinned by `utils/callKeys.test.ts` (four participants agree on every sender key, the contexts and
label on the wire, the lowercasing, a late participant, the 1:1 keys never coincide with a group
key, every exporter buffer zeroed) and `workers/encryption.worker.test.ts` (each sender opened with
its key and refused on another's transform, its OWN sealed frame refused on every receiver, a
participant keyed late, a dropped key, the equal-key and duplicate-key refusals, all-or-nothing sets,
the 1:1 slot, lowercased ids, and commands posted back to back applied in order).

## Group calls - the mesh, server half (WP-GC2, 2026-11-13)

**Built, behind a switch that is OFF in production.** The client's mesh (one peer connection per
other participant, the tile grid, the start control in a group) is the
[client half](#group-calls---the-mesh-client-half-wp-gc2-2026-11-13) below.

- **The switch: `platform_config.group_calls_mode`** (`off` | `mesh`, core-service migration 022,
  edited at `/admin/platform`, published by `GET /api/version` as `calls.groupMode`). `off` is the
  default and production's value; the dev seed writes `mesh`. chat-delivery reads it at
  `initiate`, never cached (`utils/group-calls-mode.ts`): a conversation of more than two admitted
  members is a group call, refused `403 GROUP_CALLS_DISABLED` while the switch is off.
  `calls_mode = off` still closes every call first. `groupCallsModesAgree.test.ts` holds the copies
  together.
- **The seat cap is signed into the room token.** `initiate` takes `video`; a group call's binding
  holds `maxSeats` (4 audio, 3 video, D-A) and every token of that room carries `max_seats`, which
  call-service enforces ([the mesh](../../services/call-service.md#the-mesh-wp-gc2-2026-11-13)).
  The kind is fixed at `initiate` and bound with the cap: a ring announcing another kind is refused
  (403, before any window opens), so an audio room's 4 seats can never carry video, and `initiate`
  itself applies `calls_mode = audio` to a video ask. An audio group call offers no camera later
  (interim, reversible). A group `room-token` checks the review cohort against every participant.
  A `ring-end` naming no room of its conversation stops only its sender's devices, at WARN.
  A 1:1 call carries no claim and is unchanged.
- **Past the cap - INTERIM, reversible, 2026-11-13:** the 5th participant of an audio call or the
  4th of a video one is refused by call-service (`Refused { room-full }`), worded
  `call_room_full` ("Cet appel de groupe est complet."). Superseded by D1 once the SFU leg lands
  (WP-GC3/GC4): everyone then moves to the relay instead.
- **Old clients are never offered a group call.** A build declares `groupCallVersion` (1 = the
  mesh) on every push registration (`push_token."groupCallVersion"`, chat-delivery migration 050)
  and on a group call's `initiate` and `room-token`. A group call rings only devices at `>= 1`
  (`[ring] ... skipped=N device(s) whose build predates group calls`), and a token request without
  it is refused `403 GROUP_CALL_CLIENT_TOO_OLD` - an old build would join as a 1:1 call, with the
  1:1 keys, and break every other leg. The in-app ring (the MLS invite) is kept from old builds by
  its own kind, `group_call` (the client half below).
- **WP-C11, a block in a group call - decided 2026-11-13, reversible: ONE BLOCK DROPS THAT MEMBER,
  NEVER THE CALL.** Every member, the caller excepted, who stands in a block with another admitted
  member is not rung and gets no token (`USER_BLOCKED`, the neutral sentence): a mesh pairs everyone
  with everyone and each leg exposes both addresses (D4), so two people who blocked each other are
  never put in one call, and the caller, who chose to call, is the one kept. One query per ring or
  token over the whole member set (`blocksAmong`), never one per pair. The review cohort's boundary
  still refuses the whole call. A 1:1 call keeps `refuseIfBlocked`.
- **WP-C11, refusal and the end of a group call - decided 2026-11-13, reversible:** one decline
  does not end the call; the call ends for a participant when the last other participant has left.
  On the server, a member's `ring-end` stops THAT member's devices only and does not mark the ring
  ended; only the caller's ends the ring for everyone, a participant's `room-empty` included
  ([WP-GC7](#an-emptied-room-ends-every-ring-wp-gc7-server-half-2026-11-16)). A group call keeps the
  60 s ring window to join (interim).
- **Pinned by** `calls.service.spec.ts` (`group calls (WP-GC2)`), `push.controller.wake.spec.ts`,
  `callFailure.test.ts`, the call-service tests named on its page, and the core-service platform and
  version specs.

### An emptied room ends every ring (WP-GC7, server half, 2026-11-16)

A non-caller's `ring-end` stops only its own devices (WP-C11), so when the last participant of an
answered group call is not the caller, a member rung by CallKit or the Android full-screen ring
keeps ringing until the 60 s window closes. The ring-end reasons are
`'cancelled' | 'answered' | 'ended' | 'room-empty'` (`RingEndReason`, `calls.service.ts`). The
caller's `room-empty` ends every member's ring and marks it ended, as any caller's ring-end does; a
1:1's reaches both sides, as every 1:1 ring-end does.

**A participant's `room-empty` stops only the sender's own devices and marks nothing** (decided by
the lead 2026-11-19 on the review of #3705, reversible; principle 2, the essential is never lost).
`room-empty` is the sender's view of a mesh, never a fact about the room: a member whose links all
failed sees nobody in a call that is live for everyone else. Broadcasting `call_ring_end` on that
word would stop C's CallKit or full-screen ring, and the app has NO control to join an ongoing call
(`CallBanner` only returns to your own call), so C would miss a live call; writing `ring_ended` would
also refuse every later `room-token` (410). So the participant path is the WP-C11 path, logged in
one line (`reason=room-empty by a member of a group call - their own devices only`), and the other
members' rings end with the answer window (`answer_by`, 60 s, `liveRingDeadline`). An earlier draft
gated the broadcast on a per-call token mark (`call:room:<id>:tokened:<user>`); a mark proves a way
in, not an empty room, and was removed with the broadcast it gated. **What lifted this (2026-12-17):**
(1) call-service now STATES the room empty at the last departure, a separate route that a participant
cannot reach, and (2) the app has a control to join an ongoing call
([below](#the-relay-states-an-emptied-group-room-and-an-ongoing-group-call-is-joined-2026-12-17)).

- **Pinned by** `calls.service.spec.ts` (`an emptied room ends every ring (WP-GC7)`).
- **The client line is in (2026-12-02):** `CallService.endCall` sends the ring-end reason
  `room-empty` exactly when its hangup says `roomEmpty` (the relay's `others` count says nobody else
  holds a seat) and the call had been answered; an unanswered cancel stays `cancelled`. Pinned by
  `CallService.p2p.test.ts` (the last member to leave sends `room-empty`). **Owed:** the reading: a three-way call with C's app killed, C's lock-screen ring
  stops when the caller, last in the room, hangs up, on the Mi 9T and the iPhone 12; and when a
  participant hangs up last, C's ring runs to the end of its window.

### The relay states an emptied group room, and an ongoing group call is joined (2026-12-17)

Three backlog items of the group-call chantier, built together because they share one fact: only
call-service holds the seats, so only it can say a room is empty.

**1. The last departure is stated by the relay** (charter principle 2: the essential is never lost -
a call is never left ringing for a room nobody holds).

- **call-service** (`room_end.rs`, `state_group_room_empty` in `main.rs`): where a p2p GROUP room is
  REMOVED - the last `Leave` (`p2p_leave`) or the expiry of the last away seat (`p2p_expire`) - it
  POSTs `{CHAT_DELIVERY_URL}/api/internal/calls/<room>/room-empty`, once, no retry, no timer. A
  hand-off removes a room too and states nothing (the call goes on, on the next replica); a 1:1 room
  (cap 2) states nothing. Authenticated by `CALL_ROOM_SECRET`, already shared: the bearer token is an
  HS256 over `{room_id, purpose: "room-empty", exp}` (60 s), which a room token (no `purpose`) is
  never accepted as. `CHAT_DELIVERY_URL` is `http://mesh:3010` on both estates (every service-to-service
  call goes through the mesh, [cicd](../../cicd.md#service-to-service-calls-go-through-the-mesh));
  unset, the boot says so and nothing is stated. A refused or failed statement is a `warn`/`error`
  naming the room: the rings then run to their window, as before.
- **chat-delivery** (`CallsController.roomEmpty`, `CallsService.onRoomEmptyStated`): for a room bound
  to a GROUP call it marks the ring ended (`SET ... NX`, so the caller's own earlier ring-end, or a
  replay, fans out nothing a second time) and sends `call_ring_end` (`reason: room-empty`) to every
  device of every admitted member: the data push that stops CallKit and the Android full-screen ring,
  and the same fact as a realtime control frame (`signalRingEnd`) for the in-app overlay. A 1:1 room
  or an unknown binding ends nothing, and says so. A participant's own `room-empty` ring-end is
  unchanged (own devices only): the statement above is the authority it was not.
- **The apps**: the control frame reaches `onCallRing`'s callback as `{ ended: true, callId, reason }`
  (`BaseMlsService.routeCallRingEnd`, both dispatchers), then `CallService.endRingFromServer`: a GROUP
  ring still sounding for that call stops and this device writes its missed record; a call this
  device holds is untouched.
- **Pinned by** `p2p_signalling.rs` (`the_last_leave_of_a_group_room_is_stated_and_an_occupied_room_states_nothing`,
  `a_one_to_one_room_states_nothing_and_an_expired_last_seat_states_its_group_room`: a stub receiver
  stands for chat-delivery), `room_end.rs` unit tests, `calls.service.spec.ts` (`the relay's statement
  that the room is empty`), `calls.controller.room-empty.spec.ts` (the token), `callRingFrame.test.ts`,
  `CallService.p2p.test.ts`.

**2. An ongoing group call can be joined.**

- **Server**: a GROUP room is joinable while it LASTS, not while its ring window lasts
  (`requestRoomToken`: the window check is skipped for a MESH group room). What ends a call is a fact,
  never that clock: the caller's ring-end or the relay's statement above, both of which write the
  `ring_ended` mark, which `room-token` still refuses (410) and the list hides.
  **THE MARK LIVES AS LONG AS THE BINDING** (`writeEndedMark`: `PX` = the binding's remaining TTL,
  about 4 h, never the 60 s ring window; review of #5007: a 60 s mark let a finished call be listed
  and tokened again at T+61 s). One fact, not two: it is keyed by the room's own uuid, written `NX`
  (the first cause wins), so a replay or a late statement can only repeat the end of THAT room and
  can neither revive it nor end another call; a binding already gone needs no mark (every join is a
  410). **Relayed rooms (`sfu`, `cloudflare`) are neither listed nor joined past their ring window**:
  they never state their emptiness, so nothing durable would end them. Pinned by a Redis fake that
  honours TTLs on a controlled clock (`an ended call stays refused and unlisted far past the 60 s`). `GET /api/calls/ongoing?groupId=` (`ongoingGroupCall`)
  lists the conversation's one live group room whose ring has not ended and whose join this member
  would not be refused.
- **Decision (reversible, 2026-12-17):** the list says JOINABLE, not OCCUPIED. The seat query the entry
  named needs chat-delivery to reach call-service, which has no mesh route (`mesh:3004`, its health
  route, a rotation label) - infrastructure that no test here can prove. The relay's own `others`
  count at the join is the proof instead: a room found empty is ended at once
  (`endIfAnsweredIntoEmptyRoom`), as a late answer always was. The cost: a call that emptied with the
  statement lost is offered once more and ends on the first join. If it proves noisy, the seat query is
  the follow-up.
- **Client**: `OngoingCallBar` in the chat chrome under the header (group conversations on a build that
  can place a group call): asked when the conversation opens and when this device's own call state
  changes - never on a clock - and joins through `CallService.joinOngoingGroupCall`, the same tail as
  an answer from the system ring (`joinFromFacts`).

**3. A group call answered while its handed-off caller is away no longer ends as an empty room.**

- call-service marks the `Joined` of a HAND-OFF `handoff: true` (absent otherwise, so every other frame
  is byte for byte what it was). The client resumes AT ONCE after such a `Joined` (first rung 0 ms
  instead of 1 s; the ladder is unchanged for a failure).
- That narrows the window, it cannot close it: the member answering on the new replica is still told
  `others: 0`. So the answered-into-empty check asks the server whether the call is still joinable:
  a call whose room emptied is marked over (item 1), one that is not is the caller's still, and the
  member WAITS for the pairing (`waitsForCaller`) instead of ending. It then ends on the caller's own
  hangup, or on the relay's statement; it never waits past a participant arriving.
- **Left, named:** a call whose statement was lost and whose caller hung up before the answer is waited
  in alone until the user hangs up (the statement failure is logged at error in call-service). The
  call screen says so while it lasts (`CallService.waitingForCaller`, `call_waiting_for_caller`), so
  the exit is plain; nothing ends it on a clock.
- **During a deploy overlap a room can be split across two replicas** (a seat taken by a replica that
  is draining, another on its replacement): the lone replica would state emptiness for the shared room
  id while the other half is alive. call-service holds no fact that tells this from a true emptiness
  (the replicas share nothing, by design), so it is NOT refused there; the cost is a premature end of
  the rings of a live call, bounded to the overlap window. Accepted and documented.
- **Old builds (1.8.6 to 1.11.1), read in the code 2026-12-17:** the push is the existing
  `call_ring_end` (Android `CanariFirebaseMessagingService` and iOS `CanariHandleBackgroundFrame` read
  `callId` only; `reason` is logged), so native rings stop on any build. The realtime control frame of
  the same type reaches only the page's dispatcher: an old bundle has no branch and logs the one
  `frame type "call_ring_end" reached no handler` warning, nothing else. **A missed record cannot be
  written twice** by `endRingFromServer` and the caller's later hangup: the final record writers refuse
  a call id already in `endedCallIds` (`callSystemMessages.ts`).
- **Owed (readings):** (a) on dev, three phones in a group call, the last two hang up together: the
  third's ring (CallKit on the iPhone 12, full-screen on the Mi 9T, app killed) stops; (b) a member
  who declined the ring joins the call from the bar of the conversation; (c) a release during a
  ringing group call (the hand-off) with a member answering inside the window does not end the call.

### The relay leg (WP-GC4, 2026-11-13)

**Built on the server, behind a setting that is `none` in production.** Owner decision D2: one
server-side setting picks the relay of a group call. `platform_config.call_relay` (`none` |
`call-service`, core migration 023, `/admin/platform`, published by `GET /api/version` as
`calls.relay`) is read by chat-delivery at a group call's `initiate`, never cached
(`utils/call-relay.ts`). With `none` the mesh and its past-the-cap refusal stand. With
`call-service`, **INTERIM and reversible (2026-11-13): a group call goes through the relay FROM THE
START** - its binding and every room token say `mode: "sfu"` and carry the relay's cap (8,
`RELAY_SEATS`), and `initiate` and `room-token` answer `mode: "sfu"` - until WP-GC5's mid-call switch
from the mesh exists (D1). call-service refuses a `Join` in another mode than the token signs.
**A build without the SFU leg is never put on the relay (review of #3497, 2026-11-14):** the leg is a
capability, `groupCallVersion` 2 (`GROUP_CALL_SFU_VERSION`; 1 is the mesh alone). With
`call-service`, a CALLER that declared less than 2 gets a MESH call - no `mode`, the mesh's cap - and
chat-delivery logs `stays on the mesh although call_relay=call-service - the caller's build has no
SFU leg`; a relayed call's room token is refused (`GROUP_CALL_CLIENT_TOO_OLD`) to a build below 2, and
its ring reaches only devices at 2 or more (the mesh's ring keeps `>= 1`). So turning the relay on
never breaks the builds that only speak the mesh. The dev seed writes `none` until the app's SFU leg
ships. `cloudflare` joined the list with WP-GC3 ([below](#the-cloudflare-relay-wp-gc3-server-half-2026-11-16)).

The relay never sees a clear frame: each client keeps its per-sender keys and transforms (WP-GC1),
and learns the sender of every forwarded track from its stream id, which the SFU sets to the sender's
user id ([call-service](../../services/call-service.md#the-relay-for-a-group-call-wp-gc4-2026-11-13)).
Proven by a 5-party encrypted call through the SFU in CI
([the scenario](../../services/call-service.md#the-relayed-group-scenario-wp-gc4-2026-11-13)), now
driven by the app's own SFU leg ([below](#the-apps-sfu-leg-wp-gc4-client-2026-11-16)). Pinned by
`calls.service.spec.ts` (the relay rows), `callRelaysAgree.test.ts`, `appVersion.test.ts` and the
core-service platform and version specs.

### The app's SFU leg (WP-GC4 client, 2026-11-16)

**Built as a module, NOT yet wired into `CallService`, and `groupCallVersion` stays 1** - so no build
is put on the relay yet; the wiring that picks mesh or SFU waits for WP-GC6's `CallService.ts` change
(the one file every client package touches, serialised). What exists:

- **`services/callSfuLeg.ts`, `CallSfuLeg`: ONE peer connection to the relay**, beside the mesh's
  `CallLeg` (one per participant). This device's tracks go out on SEND-ONLY transceivers, each
  sender's encrypt transform attached in the task that created it (`open`, synchronous -
  CALL-E2E-BYPASS-MI9T); the client offers once, on `Joined`; the SFU renegotiates as participants
  publish and the leg answers. A forwarded track's both transforms are attached in the task
  `ontrack` fires in, BEFORE it reaches the screen: the receiver opening the frames of the sender its
  stream id names (lowercased; the SFU's `forwarded_stream_id`), the transceiver's own sender armed.
  **A forwarded track naming no sender, or this device's user, ends the leg**
  (`CallSfuTrackUnattributedError`): no key may be chosen for it.
- **Glare, decided by a fact.** An SFU offer that crosses the client's own (a participant published
  between this join and the offer's arrival) cannot be applied by the relay, which refuses an offer
  while its own is out; so the leg is the POLITE side - it rolls its offer back, answers the relay's,
  and offers again once `stable` for its transceivers still unplaced (`mid === null`). No timer: the
  re-offer happens exactly when the connection says a track of ours was never negotiated. An answer
  in any state but `have-local-offer` answers no offer of ours and is dropped with a line.
- **Frames one at a time, in arrival order** (a promise chain), so a candidate never lands before the
  description it belongs to; candidates before any remote description wait and are flushed after it.
  A step the engine refuses ends the leg with `CallSfuNegotiationError` (its `step`), once.
- **`Joined { others }`** is handed to the owner (`onJoined`), `null` from a relay older than the
  field - never read as an empty room. call-service's SFU `Joined` states it, read under the seat
  lock at the reservation (`Reservation::Seated { others }`); the p2p `Joined` does NOT yet
  (`p2p_send_joined` sends `others: None` on main) - WP-GC6 adds it there, in the same shape.
- **A forwarded track going away is reported** (`onRemoteTrackGone(peer, track)`), once per
  `onRemoteTrack`. When the relay drops a publisher's track the browser MUTES it and fires
  `removetrack` on its stream - `ended` never fires - so the leg listens to `removetrack` on every
  forwarded stream. webrtc-rs may also reuse a freed transceiver for a later publisher: `ontrack`
  then fires again with the SAME track under a new stream id, and the leg reports the old
  attribution gone BEFORE the new one arrives (one tile per track). A throw from either screen hook
  is logged at error and leaves the leg standing.
- **A `failed` connection ends the leg** (`CallSfuConnectionFailedError` through `onFailed`, after
  `onConnectionState('failed')`): ICE found no path and will not find one by itself.
- **What the leg does NOT own**: the worker and its keys, the transform attach, the VP8 hold, the
  camera refusal, the microphone switch and the socket stay `CallService`'s, reached through
  `CallSfuLegHooks` - ONE implementation of each, called at the moments the E2E rules fix. The leg
  imports only relative modules with no session behind them, so the CI page bundles it as it is.
- **The room's mode is read from its token** (`utils/callRoomToken.ts`, `roomTokenMode`): `sfu` when
  chat-delivery signed `mode: "sfu"`, `p2p` without the claim; a well-formed mode this build does
  not speak (`cloudflare`, signed by the Calls relay work) THROWS `RoomTokenModeUnsupportedError`
  (carrying `mode`), a non-string one `RoomTokenUnreadableError` - a relay this build does not speak
  would only be refused `mode-mismatch` one step later. Never read from `call_relay` itself.

**The proof.** `callSfuLeg.test.ts` (send-only transceivers and their transforms in the opening
task, the VP8 refusal, the offer on `Joined` and `others`, the early candidates, the forwarded track
keyed by its stream id, the unattributed track refused, a removed or re-attached track reported
gone, a throwing screen hook, a `failed` connection, the glare, the frame order, the typed failure) and `callRoomToken.test.ts` (the mode). **The CI's 5-party relayed call now runs through
`CallSfuLeg`** (`apps/call-service/e2e/group-page.ts`, its hooks the page's own transforms): PASS on
a Windows dev box, 2026-11-16 - all 20 directed legs proven, the sixth user `room-full`, the negative
leg refused.

**What the `CallService` wiring owes, after WP-GC6 merges.** (1) At setup, `roomTokenMode` of the
token `initiate`/`room-token` answered picks the leg: `sfu` joins with `sfuJoinFrame` and routes
`Joined`/`Offer`/`Answer`/`IceCandidate` to `CallSfuLeg.handle`, `Refused` staying the socket's.
(2) The hooks are `CallService`'s private methods: `attachSenderTransform` /
`attachReceiverTransform` today take a `CallLeg` and read the receive peer from it, so they need the
peer (the forwarded track's sender) passed per call and the epoch of the SFU connection; the VP8 hold
is `holdVideoToVp8`, the camera refusal `refuseCameraSender`'s UI half, the microphone switch
`micSwitch.attachSender`. (3) `onJoined(others)` feeds WP-GC6's empty-room rule as the mesh's
`Joined` does. (4) Tiles come from `onRemoteTrack(peer, ...)` keyed by user and go with
`onRemoteTrackGone(peer, track)`: a participant leaving is seen as its forwarded tracks REMOVED from
their streams (the SFU drops them, `drop_publisher_tracks`; the browser fires `removetrack` and mutes
the track, never `ended`).
(5) Only then `groupCallVersion` 2 is declared on `initiate`/`room-token`/push registration.

### The Cloudflare leg of the app (WP-GC4 client, `cloudflare` flavour, 2026-12-08)

**Built as a module and its HTTP client, NOT wired into `CallService`, `groupCallVersion` still 1.**
`services/callCloudflareLeg.ts` (`CallCloudflareLeg`) is the sibling of `CallSfuLeg` for a room whose
token says `mode: "cloudflare"` ([the proxy](#the-cloudflare-relay-wp-gc3-server-half-2026-11-16)); it
shares `CallSfuLegHooks` (minus the socket), so the transform attach, the VP8 hold and the camera
refusal stay `CallService`'s one implementation. `utils/callCloudflareApi.ts` is the HTTP side
(`createCallCloudflareApi(roomId, roomToken)`, a refusal thrown as `ApiRefusalError`, its code from the
body).

- **Seat, push, pull.** `join()`: `session` (the seat; `others` goes to `onJoined`), one offer with the
  send-only transceivers pushed as `<kind>-<n>` (`tracks`, `location: local`), the answer applied, then
  a pull of what `roster` lists. `syncRoster()` pulls what is not held and reports gone the tracks of a
  seat that left or was replaced (a new session id for the same user). It never runs on a timer: the
  owner calls it on a join or an announcement.
- **Attribution is a fact held before the track exists.** The leg asks for (session, track name);
  Cloudflare's answer names each pulled track's `mid`; `ontrack` fires inside `setRemoteDescription`
  and the transceiver's `mid` names the sender whose frames the RECEIVER transform opens. Two
  participants push the same names (`audio-0`), so the answer's tracks are matched to the request BY
  POSITION and the name is checked: a mismatch ends the leg (`CallCloudflareStepError`, step `pull`).
  A pulled transceiver no request named ends it (`CallCloudflareTrackUnattributedError`). **Owed: a dev
  reading that Cloudflare lists a pull's tracks in request order** (the check turns a wrong guess into
  a loud failure, never a mis-keyed track).
- **Failure ends the leg, once, through `onFailed`**: a refused seat (full room, relay unconfigured), a
  pushed track Cloudflare refused, a `failed` connection, a refused renegotiation. A pulled track
  Cloudflare refuses is logged at ERROR and asked for again at the owner's next `syncRoster`
  (deliberate and bounded: no timer, the owner decides when). A departure is a SEAT replaced or
  released (a new session id, or the seat gone from the roster), never a track retracted: the leg
  reports gone every pulled track of a session no longer on the roster.
- **The mute contract is the owner's to keep**: `track.enabled = false`, never `replaceTrack(null)`
  (the seat would be pruned after 30 s, [above](#the-cloudflare-relay-wp-gc3-server-half-2026-11-16)).

Pinned by `callCloudflareLeg.test.ts` (the transform in the creating task, seat then push, the pull and
its attribution, two participants with the same names, no double pull, a replaced device, the
unattributed track, the position check - FAILS without it - a refused push or seat, a failed
connection, leave) and `callCloudflareApi.test.ts`. **What still stands between this and a five-way
call on dev** is the list in [the backlog entry](../../backlog.d/group-calls-roster-resume-and-ios-ring.md#p2---group-calls-what-is-left-after-the-mesh-client-half-and-the-sfu-leg-module):
the `CallService` wiring and the announcement, `groupCallVersion` 2, the scheduled probe through the
proxy, the bench reading.

### `CallService` joins the Cloudflare relay (WP-GC4 client, 2026-12-08)

**Wired for the `cloudflare` flavour, dark: `groupCallVersion` is still 1, so the server never signs
`mode: "cloudflare"` for this build.** `adoptCallKind` reads `roomTokenMode` next to the seat cap and
keeps it in `roomMode` (a mode on a call with no seat cap, an unreadable mode and `sfu` are each a
typed `CallE2eSetupError`, the last carrying `RoomTokenModeUnsupportedError`: this build has no SFU
leg yet). Both ends then enter the room through `joinRoom`: `p2p` is `connectSignalling` as before,
`cloudflare` is `joinRelayRoom`, which owns NO socket.

- **`services/callRelayRoom.ts` (`CallRelayRoom`) holds one relay room**: the `CallCloudflareLeg`, one
  `MediaStream` per participant (the tiles, in the order they first had media), and the room's E2E
  evidence. `CallService` holds one nullable `relay`, so the mesh code paths stay untouched.
- **The transform scope**: `attachSenderTransform`/`attachReceiverTransform`/`transformOptions` take a
  `CallTransformScope` (tag, epoch, receive peer), which a mesh `CallLeg` satisfies and the room
  builds for its one connection; the receiver's scope names the sender the pull attributed.
- **Evidence**: the relay's connection is one connection with one epoch. `noteE2eEvidence`,
  `syncE2eProven` and `onUndecryptable` read the room when the frame's epoch is its own: proven once
  its worker saw a frame encrypted AND one decrypted, and the key-mismatch notice is withheld when
  another receiver decrypted.
- **The seat count** (WP-GC6): `onJoined(others)` seats this device in `CallRoomOccupancy`; every roster
  read states the count again (`restated`, the relay has no `Peer*` frames), so a hangup says
  `roomEmpty` from the proxy's own count - but NOTHING calls `syncRoster` yet, so the count is the
  join's only: a hangup after others joined wrongly says `roomEmpty` (see the backlog entry; the flip to
  `groupCallVersion` 2 waits for the announcement). `cleanup` gives the seat back (`leave()`, not
  awaited, its rejection logged). `leave()` closes the leg, then AWAITS a seat claim in flight and
  releases a session id that arrives late (no timer, no wait for the proxy's 30 s prune); a join that
  finds the leg ended keeps the id for that release and announces nothing.
- **Failure** is `onRelayFailed`, once, through `failCall`: the proxy's refusal code is worded
  (`GROUP_CALL_ROOM_FULL`, `GROUP_CALL_RELAY_UNAVAILABLE` in `describeCallFailure`), never its message.

Pinned by `callRelayRoom.test.ts`, `callRoomOccupancy.test.ts` (`restated`), `callFailure.test.ts`,
`callCloudflareLeg.test.ts` (the roster's seat count) and `CallService.p2p.test.ts` (the SFU and the
mode refusals, the last FAILING without the `sfu` refusal). **Not in this step**: the announcement,
the SFU flavour, a camera turned on mid-call and the video-quality ladder on a relay call, and
every reading ([backlog entry](../../backlog.d/group-calls-roster-resume-and-ios-ring.md#p2---group-calls-what-is-left-after-the-mesh-client-half-and-the-sfu-leg-module)).

### The Cloudflare relay (WP-GC3, server half, 2026-11-16)

**Built on the server, behind the same setting, `none` in production.** `call_relay` gains its third
value, `cloudflare` (core migration 026, plain: it re-creates 023's CHECK wider), offered at
`/admin/platform`. It follows the `call-service` rules above to the letter - from the start, a caller
below `groupCallVersion` 2 stays on the mesh and it is logged, a relayed room's token and ring need 2,
the cap is `RELAY_SEATS` (8, the same number whichever relay, decided 2026-11-16, reversible) - and
its binding, room tokens and `initiate`/`room-token` answers say **`mode: "cloudflare"`**. The client
reads the mode there, never from the setting; **a build that declares `groupCallVersion` 2 speaks
BOTH flavours** of the SFU leg (`sfu`: call-service's `Join`; `cloudflare`: the proxy below), since
one setting moves every new call between them (D2). call-service never seats a `cloudflare` token
(its `mode` claim is not one of call-service's).

**No fallback (principle: a fallback is a signal, never a path).** `cloudflare` on a server without
the Realtime app's pair (`CLOUDFLARE_SFU_APP_ID`, `CLOUDFLARE_SFU_APP_SECRET`, read from the
environment at each use by `utils/cloudflare-sfu-app.ts`, the ONE reader) refuses the group call at
`initiate`: 503 `GROUP_CALL_RELAY_UNAVAILABLE` with `reason: "unconfigured"`, an ERROR naming the
missing half (never the value), no room bound - never a mesh in its place, which would hide the
broken setting behind calls that work for three and fail for five. The client words the code
(`call_group_relay_unavailable`).

**The proxy** (`services/cloudflare-sfu.service.ts`, `controllers/cloudflare-sfu.controller.ts`,
under `/api/calls/sfu/`, so nginx's `/api/calls/` location authenticates it). Cloudflare Realtime's
raw SFU is driven by its sessions/tracks API with the app secret, which authorises EVERY session of
the app - so the secret never leaves chat-delivery, and each request is checked against what this
server knows:

| Route | Cloudflare call | The checks |
| --- | --- | --- |
| `POST calls/sfu/session` `{ roomId, roomToken }` | `POST sessions/new` | the room token verifies and signs `mode: cloudflare` for THIS user and room (`CallsService.admitToCloudflareRoom`: it was issued after every call gate - membership, review cohort, a block dropping the member, the ring window); calls open; still a member. Then the seat is claimed ATOMICALLY (a Lua script on `call:room:<id>:cf:seats`, `userId -> sessionId`): past the cap, the seats are read-repaired ONCE (below) and the claim retried, then 409 `GROUP_CALL_ROOM_FULL`; a second device of a seated user REPLACES its seat (one device per user, 2026-11-13) and the replaced session is EVICTED (below). Answers `{ sessionId, others }` |
| `POST calls/sfu/tracks` `{ roomId, sessionId, sessionDescription?, tracks }` | `POST sessions/<id>/tracks/new` | `sessionId` is the caller's own seat; a `local` track needs the offer and is recorded as pullable (`call:room:<id>:cf:tracks:<session>`) unless Cloudflare refused it; a `remote` track must name ANOTHER session seated in this room and a track it pushed. Only the fields Cloudflare reads are forwarded |
| `PUT calls/sfu/renegotiate` `{ roomId, sessionId, sessionDescription }` | `PUT sessions/<id>/renegotiate` | own seat |
| `PUT calls/sfu/tracks/close` `{ roomId, sessionId, tracks: [{ mid }], force? }` | `PUT sessions/<id>/tracks/close` | own seat |
| `GET calls/sfu/roster?roomId=` | `GET sessions/<id>` per other seat | the caller holds a seat; the other seats are read-repaired (below); answers the OTHER seats and the tracks each pushed, and `others` |
| `POST calls/sfu/leave` `{ roomId, sessionId }` | `GET sessions/<id>` per other seat | releases the seat only if it still holds THIS session (a replaced device's late leave unseats nobody), drops its tracks, read-repairs the other seats; answers `{ others }` - `0` is WP-GC6's empty room, owed on the relay as on the mesh. Not gated on membership: a member removed mid-call can still leave |

Every later step re-reads the room's binding (gone: 410; carried by another relay: 403), the kill
switch and the membership (`CallsService.assertCloudflareParticipant`). Every key of the relay
expires with the room's binding. Cloudflare refusing (a non-2xx, an `errorCode`), an unreadable body
or no answer within the TURN call's bound is a 502 `GROUP_CALL_RELAY_UNAVAILABLE`,
`reason: "upstream"`, logged at ERROR with what Cloudflare said; a per-track `errorCode` is handed
back in the answer and logged at WARN. Media never crosses chat-delivery: only SDP, whose frames the
clients' transforms encrypt before Cloudflare sees them (probe Q4, 2026-11-13,
[revival plan](calls-revival-plan.md#14-probes-of-2026-10-16-clients)).

**A seat's liveness is Cloudflare's, read at the moment it matters (review of #3751).** A seat
used to be freed only by its holder's `leave` or the room's TTL, so a killed or offline phone kept
it: it counted against the cap, stayed in `roster`, and the last real participant's `leave`
answered `others >= 1`, so the room never read as empty. Neither a heartbeat the client writes nor
a timer here was taken (a liveness clock must be written by the thing whose liveness it measures,
and a timer would make correctness a matter of timing): the proxy holds the app secret, and
Cloudflare's `GET sessions/<id>` lists each track of the session with a `status` the SFU writes
from that session's OWN media - a track receiving no packets for 30 s is collected (Cloudflare's
limits). So `roster`, a `leave` that released the caller's own seat, and a refused `session` claim
READ-REPAIR the ledger (`CloudflareSfuService.pruneSeats`): every other seat is released, through
the same conditional script as a leave, when

- its holder is no longer an admitted member of the conversation
  (`CallsService.cloudflareRoomMembers`, the rows `assertMembership` reads) - and its session is
  also EVICTED at Cloudflare, so a member removed mid-call stops sending and receiving, not only
  being listed; or
- Cloudflare proves its session over (`sessionLivenessOf`): a 404/410, or the session pushed tracks
  (by the ledger) and EVERY one of them is explicitly `inactive` or no longer listed at all
  (collected).

A seat nothing proves over is KEPT: a session not yet pushing (between `sessions/new` and
`tracks/new`) is live; so is one whose pushed track is still `initializing` - the ledger records a
push as soon as `tracks/new` answers, before the joiner has applied the answer and ICE/DTLS has
connected, and the first draft (live only on `active`) unseated every participant still joining
(re-review of #3751); and an answer that proves nothing (a 5xx, an `errorCode`, no answer) keeps
the seat with a WARN naming it - a destructive repair is gated on knowing the state is broken. One
`try` per seat. **Owed: a dev reading of what Cloudflare answers for a session closed long ago**
(404 is the documented-by-HTTP reading; if it answers otherwise the WARN says so, and the track
statuses still prune the killed phone). The cost is one `GET` per other seat on each `roster`, at
most seven. A `leave` is not gated on membership (a member removed mid-call must still leave), so
it read-repairs only when it released the caller's OWN seat: anyone else's leave asks Cloudflare
nothing and unseats nobody - otherwise any signed-in user could spend the room's Cloudflare budget
in a loop.

**The client contract this liveness rests on (owed by WP-GC4's client half).**

- **A seated client keeps every pushed sender SENDING.** Mute with `track.enabled = false` (the
  sender keeps sending silence or black frames), never `replaceTrack(null)` and never a
  non-sending transceiver direction (`recvonly`, `inactive`): those send nothing, Cloudflare
  collects the track after 30 s, and the seat is pruned as a dead phone's would be.
- **iOS stopping the microphone in the background is a departure after 30 s**, by the same rule:
  the seat is released and the client re-opens a session (and re-claims its seat) when it comes
  back.
- **`roster` polling is bounded.** Each `roster` costs up to seven Cloudflare `GET`s; the client
  reads it on an announcement or a join, never on a short fixed loop.

**A replaced device is evicted, not only unseated.** When a second device takes a user's seat, the
proxy reads the replaced session's tracks not yet `inactive` and closes them all at Cloudflare
(`tracks/close`, `force: true` - no renegotiation with a client that is out), so subscribers stop
receiving the old push, and deletes its pushed-tracks key. The replacement never waits on it: a
close Cloudflare refuses is logged at ERROR (its media flows until Cloudflare collects the session),
and nothing can pull from it again since its seat is gone.

**What it does not do: announce.** The proxy pushes nothing to the other participants. The client
half (WP-GC4) announces its session over the conversation's own channel and the others pull it
through `roster` and `tracks`; the server authorises every pull against the seat ledger, so an
announcement can name nothing the server would not serve.

Pinned by `cloudflare-sfu.service.spec.ts` (the API calls and their secret, the cap, the replacement
and its eviction, every pull refusal, the forwarded fields, each upstream failure typed, the roster,
the leave, the liveness classification and every read-repair: a killed phone, a forgotten session, an
unknown answer kept, a removed member evicted, a full room freed by a dead seat),
`cloudflare-sfu.redis.spec.ts` (the two seat scripts against a real Redis in CI's `boot-nest-apps`:
twenty users racing for two seats seat exactly two), `calls.service.spec.ts` (the `cloudflare` rows
and the two proxy gates) and `callRelaysAgree.test.ts` (the CHECK now read from 026). **Owed:** the
scheduled SFU probe run through the proxy rather than straight at Cloudflare (it needs a signed-in
caller and a bound room); the client's leg (WP-GC4); a five-way call on dev with `call_relay =
cloudflare`, read on the bench.

### One device per user: the relay's wire (WP-GC8, 2026-11-16)

**The contract the client rebuilds on**, decided from
[the one-device-per-user decision](../../open-questions.md#a-group-call-holds-one-device-per-user-decided-2026-11-13-reversible)
and pinned in call-service (`apps/call-service/src/p2p.rs`). A user holds ONE seat; a second device's
`Join` (or a device that replaces another) takes it, in a 1:1 room as in a mesh. When bob's second
device joins a call with alice and carol:

| Who | Receives | Means |
| --- | --- | --- |
| bob's replaced device | `PeerLeft` with NO `peer`, then nothing | this device is out of the call; its later frames reach nobody |
| bob's new device | `Joined`, then one `PeerReady { peer, initiator: false }` per PRESENT participant (no `resumed`), and `PeerAway { peer }` per away one | build every leg from nothing; the new device arrived LAST, so it is the polite side of every pair |
| alice, carol (present) | exactly ONE `PeerReady { peer: "bob", resumed absent }` each - no `PeerLeft`, no `PeerAway` for bob | drop the leg held for `bob` and build one anew; the call goes on |
| a participant AWAY then | nothing; on its resume, `PeerReady { peer: "bob" }` WITHOUT `resumed` (and `resumed: true` for the others) | the same rule: its leg to the old device is rebuilt |

- **`peer` is always a USER id, never a device or seat id** - the same `peer` before and after
  the replacement (and `from` on every relayed frame is the sender's user id too). A test that
  re-announces a replaced device under another `peer` (`bob:seat-b2`) drives a wire the relay never
  sends.
- **`resumed` absent (false) is the whole signal: whatever leg the client holds for that `peer` is
  dropped and a new one built.** There is no "replaced" flag: a replacement forgets every pair of
  that user, so each of its pairings is a first one, and `resumed: true` is only ever sent for a
  pair the same two devices formed before. No other case re-announces a user the client still holds
  a leg for without `resumed` - a departure is a `PeerLeft { peer }` first, an expired grace too.
- **Roles may flip.** The new seat is last in arrival order, so a pair the REPLACED device initiated
  (carol, who joined after bob, now offers to bob's new device) changes sides; the leg is built anew,
  so the role is read from this `PeerReady`, never kept from the old leg.
- **No stale frame after the announcement.** call-service hands every relayed frame on UNDER the
  room's lock (`P2pRoom::relay`), the lock the replacement and its `PeerReady` take, so a frame the
  replaced device sent reaches a participant BEFORE the new `PeerReady` (it belongs to the old leg,
  which the client is about to drop) or never. Every frame `from: "bob"` after that `PeerReady` is
  the new device's.
- **That guarantee runs ONE way: toward the participants, never toward the new device.** The new
  seat routes `to: "bob"` from the moment it is taken, which is BEFORE its `Joined` and its
  `PeerReady` frames are handed on, and alice or carol may still be sending what they meant for the
  OLD leg (an answer, candidates) until they read their own `PeerReady`. No server lock can order
  those: they were sent before the sender knew. So the new device MUST drop a frame from a `peer` it
  holds no leg for yet, and must survive one the new leg cannot use (an answer while it is `stable`
  and polite, a candidate of the old ICE session) as a logged, ignored error - never as a failed leg.

Pinned by `tests/p2p_signalling.rs`
(`a_second_device_in_a_mesh_replaces_the_first_with_one_peer_ready_per_participant`,
`a_participant_away_during_a_replacement_resumes_into_a_fresh_pair_with_the_new_device`, and the 1:1
`a_second_device_replaces_the_first_and_both_ends_are_told`) and the `p2p.rs` unit tests (the
pairings, the away resume, `a_relayed_frame_is_delivered_under_the_rooms_lock`). The client half -
`onPeerReady` / `legForPeerReady` rebuilding on a re-announced `peer` without `resumed`, and its test
driven by THIS wire - is in (2026-12-02, [the client half](#a-participants-second-device-replaces-the-first-the-client-half-wp-gc8-2026-12-02)).

## Group calls - the mesh, client half (WP-GC2, 2026-11-13)

**Built, behind the same server switch** (`group_calls_mode`, `off` in production). The start
controls of a GROUP conversation show only when `serverGroupCallsMode() === 'mesh'` and calls are
open (`groupCallsAvailable`, `groupCallVideoAvailable` in `utils/callsAvailability.ts`); a 1:1
conversation is unchanged. Nothing here is proven on hardware yet: the readings it owes are in
[readings owed](../../plan.md#readings-owed).

- **One service, one leg per other participant.** Everything that belonged to "the" peer connection
  - perfect negotiation, ICE restarts, the E2E evidence and path check, the `[CALL_REPORT]` ticks,
  the camera transceiver and its quality ladder - lives on a `CallLeg` (`services/callLeg.ts`),
  keyed by peer. A 1:1 call is ONE leg keyed `''` (`ONE_TO_ONE_LEG`), whose log lines and wire are
  byte for byte the ones before group calls (`leg.tag` is empty, no frame carries `to`); a group
  call is one leg per other participant, keyed by the participant's lowercased user id (the relay's
  seat id is `<userId>:<uuid>`, `peerUserOf`). There is no second call service and no second copy
  of the negotiation.
- **The kind is the room token's** (`utils/callRoomToken.ts`, `roomTokenSeats`): a token carrying
  `max_seats` is a group call. The caller reads it from `initiate`, a callee from `room-token`; an
  answer whose token disagrees with the kind its invite rang as is refused, typed
  (`CallE2eSetupError`), never carried on the wrong keys.
- **Routing.** `PeerReady { peer }` opens (or, with a new seat, rebuilds) that participant's leg;
  every frame this device sends on a leg is addressed `to: leg.peerId`, and a relayed frame is
  routed by the `from` the relay stamped. A frame from a seat this device holds no leg for is
  dropped at WARN (the relay pairs before it relays). `PeerAway { peer }` pauses only that leg
  (`reconnecting` reads every leg), `PeerLeft { peer }` closes only that leg (`closeLeg`), and a
  `PeerLeft` naming nobody is this device's seat taken by a sibling: the call ends here. A leg
  whose media never connects closes alone (`failLeg`); in a 1:1 call that is the call failing, as
  before.
- **Keys, per sender (WP-GC1).** A group call's setup reads the MLS TREE
  (`getGroupMemberIdentities`), finds this user as the leaf carrying this device, and derives the
  send key and one receive key per other member (`deriveGroupCallKeys`), handed to the worker in
  ONE `setGroupKeys` before any transform. Every leg's transforms are assigned in the task that
  created them, as in a 1:1 call; a receiver's options carry `peer` (whose key opens its frames), a
  sender's none, and each leg has its own `epoch`, so the worker's counts and the bypass check
  (`e2eBypassedSides`) are judged PER LEG. A participant who joined the conversation after the
  derivation is keyed before its leg exists (`ensureReceiveKey`: `addReceiveKey`, then the worker's
  `peerKeyReady`); a cleanup settles that wait. The screen's shield (`e2eProven`) shows only while
  EVERY negotiating leg is proven: one participant in clear would make it a lie for the call.
- **An old build never rings for a group call.** Every MLS signal of a group call (invite, answered,
  hangup) travels as a new `AppMessage` kind, `group_call = 15` (`asGroupCallSignal`), not as
  `call`: a build before group calls decodes an unknown kind as no kind and drops it, while it
  would ring a `call` carrying any extra field. `codec.call.test.ts` proves it by decoding a group
  invite with `canari.proto` minus that field. The server half keeps the push ring and the token
  from old builds; this build declares `groupCallVersion: 1` on `initiate`, `room-token` and every
  push registration (the native apps never build that body: they refresh tokens only, which leaves
  the column alone).
- **WP-C11 on the client.** A member's decline or busy answer ends nothing: the caller keeps ringing
  the others, and a device in another call sends no busy to a group invite. A ringing member's ring
  stops on the CALLER's unanswered end only (`groupHangupEnds`); the record writer ignores a
  declined or outcome-less group hangup (`groupHangupEndsRecord`, `proto/codec.ts`). The caller
  sends no ring-end while connected legs remain, so a member still rung may join them. When the
  last other participant leaves, the call ends (`closeLeg` -> `endCall(true)`: its hangup carries
  no unanswered outcome, so it stops nobody's call, and says `roomEmpty` when the relay names no
  other seat - [WP-GC6](#an-empty-room-is-a-fact-wp-gc6-2026-11-16); a non-caller's ring-end stops
  only its own devices on the server, so other members' SYSTEM rings are WP-GC7's). A member whose ring window closes while others talk
  writes its own missed record (`ringOutIncoming`). **A ringing member's decline is a `group_call`
  frame** (review of #3501, 2026-11-14): the member has no room token yet, so `sendCallSignal` takes
  the kind from the invite (`incomingKind`) until the token says it - sent as `call`, the decline
  reached the caller as a 1:1 hangup and ended the whole call. The decline tests send their decline
  through a real ringing device and route the sent frame as the message pipeline does. Owed before
  `groupMode` flips: [an empty-room answer and a ring after an outcome-less end](../../device-verification.md#the-group-call-mesh-readings-of-2026-12-14-on-dev) (read PASS 2026-12-14),
  built as [WP-GC6](#an-empty-room-is-a-fact-wp-gc6-2026-11-16).
- **A replaced device's stream is unpublished at once**: a second `PeerReady` naming the same
  participant (the relay's `peer` is a user id, see [one device per user](#a-participants-second-device-replaces-the-first-the-client-half-wp-gc8-2026-12-02)) rebuilds the leg and takes the old stream off `remoteStreams` there, not when the new
  device's first track arrives.
- **Sound and picture.** Every leg's audio is mixed into ONE stream (`remoteAudioMix`) played by
  the call's one sink; the microphone switch (`CallMicSwitch`) holds one sender per leg, so the
  RNNoise choice reaches every participant. `CallOverlay` draws one `CallGroupTile` per leg -
  photo, name, picture when that participant's camera sends, the microphone-held badge - and an
  AUDIO group call has no camera control (its seats were counted for voices).
- **Pinned by** `CallService.p2p.test.ts` (`a group call, client side (WP-GC2)`: kind and keys,
  addressed frames and per-peer receivers, PeerLeft and the last leave, PeerAway, one decline, no
  ring-end while others remain, a late member's key, the 1:1 wire unchanged, the rang-out record,
  the token mismatch), `codec.call.test.ts` (the old-build proof), `callRoomToken.test.ts`,
  `callsAvailability.test.ts`, `CallOverlay.svelte.test.ts` (`a group call (WP-GC2)`) and
  `PushNotificationService.test.ts`.
- **Left, named:** ~~a callee who answers after everyone else has left joins an empty room~~ -
  [WP-GC6](#an-empty-room-is-a-fact-wp-gc6-2026-11-16); the SFU path (WP-GC3/GC4, #3497); and the bench readings ([readings owed](../../plan.md#readings-owed)).

### An empty room is a fact (WP-GC6, 2026-11-16)

**Built, behind `group_calls_mode`.** Two holes of the mesh, both invisible while the switch is
`off`, closed by facts the relay states - no timer
([read PASS on dev, 2026-12-14](../../device-verification.md#the-group-call-mesh-readings-of-2026-12-14-on-dev)).

- **The room as the relay says it** (`services/callRoomOccupancy.ts`, `CallRoomOccupancy`).
  call-service's p2p `Joined` now carries `others`: the seats OTHER users hold at that join, an
  away seat counted, since it may resume
  ([call-service](../../services/call-service.md#the-mesh-wp-gc2-2026-11-13)). The client keeps the
  room from the relay's frames, applied in the socket's own order BEFORE any queued step
  (`trackRoomSeat`): `Joined` seats this device with that count, `PeerReady` / `PeerAway` name a
  seat, `PeerLeft` frees one. The stated seats count before their frames name them, so the count
  never dips below the truth between two frames. **Never from the legs**: a leg that failed
  (`failLeg`) while its participant is still seated is not a participant gone - before, the
  "connected legs" count read it as one, and the caller leaving such a room sent the ring-end that
  stops every member's ring while a participant sat in the room.
- **An answer into an empty room ends** (`endIfAnsweredIntoEmptyRoom`). A member who answers after
  everyone left is told `others: 0`; no `PeerReady` can follow, so the call ends there (toast
  `call_group_already_over`, log `answered into an EMPTY room (others=0)`), as an ANSWERED call - no
  missed record, this device did answer - and its hangup says the room is empty. The caller never
  reads it: its room is empty by design until someone answers. **A relay older than the field**
  states nothing, and the answer waits for a pairing as before, logged `the relay states no seat
  count`.
- **The last hangup says `roomEmpty`** (`CallMsg.room_empty = 12`, `mkCallHangup`): set on a group
  call's hangup when this device holds a seat and the relay names no other. A device that never sat
  in the room (a decline, a setup that failed before its join) claims nothing. The same count
  decides the ring-end: none is sent while another user holds a seat.
- **A ringing member stops on two facts only** (`groupHangupStopsRing`, `onGroupHangup`): the
  CALLER's unanswered end, as before, or a `roomEmpty` hangup - then it writes its own missed
  record (`missIncomingGroupCall`, shared with the ring window closing), since the call was answered
  by others and their hangups carry no outcome. One member's decline or departure still stops
  nothing. A build older than the field ignores it and rings out its window, as before.
- **Left, named:** WP-GC6 stops the IN-APP ring; the system ring (CallKit, the Android full-screen
  ring) of a member whose app is not running is stopped by a server ring-end that only the caller's
  reaches everyone with (in the app; a native ring of a killed app is not stopped by a participant's) - [WP-GC7](#an-emptied-room-ends-every-ring-wp-gc7-server-half-2026-11-16),
  whose client line (`room-empty` on the last participant's ring-end) is now sent. **It stops only
  that participant's own devices** unless the sender is the caller: the other members' native rings
  (a killed app) run to `answer_by`. **An AWAY seat keeps the room non-empty**: no `roomEmpty` is
  claimed and the ring runs to its timer. **Two last participants hanging up at the same moment
  both still read the other as seated** (count 1) and neither says `roomEmpty`: the relay now states
  it itself ([2026-12-17](#the-relay-states-an-emptied-group-room-and-an-ongoing-group-call-is-joined-2026-12-17)).
- **`others` on every p2p `Joined`, a 1:1 call's included** (a client older than the field ignores
  it; the raw 1:1 wire test lists it). A resume's `Joined` restates it and overwrites
  `statedAtJoin`, which the answer's empty-room check reads once, after the first join. When the last PRESENT participant leaves while an AWAY seat
  remains, no `roomEmpty` is claimed (the away one may resume, and a member who answers may join
  it); if that seat then expires, the rung members ring out their window.
- **Pinned by** `CallService.p2p.test.ts` (`a group call, client side (WP-GC2)`: the empty-room
  answer, a room still held, the older relay, the caller's own empty room, the failed leg that
  holds the room, the ring stopping on the last hangup and not the first), `callRoomOccupancy.test.ts`,
  `codec.call.test.ts` (`a group hangup that empties the room`) and, on the relay,
  `a_mesh_joined_counts_the_other_seats_away_included_and_an_emptied_room_says_zero` and
  `the_raw_one_to_one_wire_carries_exactly_the_known_fields`.

### A participant's second device replaces the first: the client half (WP-GC8, 2026-12-02)

The relay's wire is [above](#one-device-per-user-the-relays-wire-wp-gc8-2026-11-16): the SAME `peer`
(a user id), no `resumed`, no `PeerLeft`. The client needed no new branch: `legForPeerReady` finds
the leg held for that user, and `onPeerReady` - reached with a live peer connection and no `resumed` -
closes it, resets the leg's negotiation, takes the old stream off `remoteStreams`, and builds a new
connection with the role this `PeerReady` states. The others' legs and the call are untouched. The
replaced device's own `PeerLeft` naming nobody ends its call here (`onPeerLeft`), and a stale answer
from the old device reaching the new leg is dropped by the signalling-state check, logged, never a
failed leg. What was missing was PROOF on that wire: the earlier test re-announced a new SEAT id
(`bob:seat-b2`), which the relay never sends. **Pinned by** `CallService.p2p.test.ts` (`a
participant's second device replaces the first on the relay's wire`, `the replaced device itself is
told with a PeerLeft naming nobody`). **Owed:** the reading - a participant switches from the phone
to the desktop mid-call, the two others keep hearing them.

## A member admitted while a group call rings is rung by the server (2026-12-10)

**The defect.** Member A adds C to a group; peer B dials a group call before A's add commit is
published (a window of about 2.5 s on dev, 1.10.1-alpha.2: C did not ring in 8 of 16 runs). B's MLS
`group_call` invite is sealed at the epoch BEFORE the add, so C's device, whose leaf starts after it,
can never read it. A web seat rings ONLY from that invite (it has no push), so C rang nowhere.

**The mechanism (server-held call state, no MLS change).** The admission is the event, never a poll:

1. `CallsService.prepareRing` opens a GROUP room's answer window and then writes
   `call:group:<groupId>:live` = the room id (a seat cap in its binding), living as long as the
   binding, BEFORE it reads the roster. Each such ring takes a HOLD on the window (a counter written with it and
   with the live key, in one atomic script); a ring refused afterwards releases its own hold, and only the last release
   closes the window and the live key, so a refusal never strips a concurrent retry of its window: an add
   committing after the write finds the key, one committing before it is in the roster read, so no
   admission falls between the two. A second group call in the same conversation takes the key
   over. The `told` and `rung` ledgers get their expiry in the same transaction as the write, and a
   device the signal reached nobody for is NOT marked told (a replay tries it again).
2. The accepted commit that admitted devices (`MessagingService.validateCommit`, after the lock is
   released, started and never awaited like `announceAdmitted`) calls `CallsService.onMembersAdmitted`.
3. It does nothing when there is no live group room, the ring ended (`ring_ended`), the window
   closed, or calls are closed (`assertCallsOpen`). It leaves out the caller, the committer, a member
   in a block with another member, a member outside the review cohort, and one who refused calls
   here (`membersWhoTakeCalls`).
4. Each admitted device is sent a `call_ring` control frame over the gateway's generic control path
   (`utils/control-frame.ts`): `{type, groupId, callId, callerId, hasVideo, ringTimeoutMs}` - ids and
   flags, the answer window the server has left, NO MLS content and no key. Once per device
   (`call:room:<id>:told`). Zero gateway subscribers is a WARN and nothing else: there is no third path.
5. Each admitted person is also pushed (FCM / VoIP, the ordinary ring fan-out) at most once
   (`call:room:<id>:rung`): `fanOutRing` records everyone it pushed, the admission pushes a person
   only when its `SADD` answered 1. A replayed admission therefore signals and pushes nobody.

**The client.** `BaseMlsService.routeCallRing` (one copy behind both dispatchers) validates the frame
and calls `CallService.ringFromServer`, which hands it to `handleCallSignal` as the group invite it
stands for - so the kill switch, the call permission, a block, a busy device and an ended call are
decided in ONE place - after dropping a call this device already holds. Answering waits for the
call's group to be current (`acceptCall`'s `awaitCallGroup`), which is what lets a pending member
answer before its Welcome is processed.

**The media key** followed the group's epoch from the rollover that came after this section: [the call key follows the group's epoch](#the-call-key-follows-the-groups-epoch-2026-12-10).

**Also owed.** Only a RINGING call is told (the window is open, the ring not ended). An ACTIVE call
past its window is not: the server does not know who is in a room (call-service holds the seats), and
the app has no control to join an ongoing call.

**Pinned by** `calls.service.spec.ts` (`a member admitted while the call rings learns of it`: rung
once with ids only, idempotent on replay, nobody without a live call or after `ring-end`, no second
push for one the ring reached, the caller and a blocked member left out, a WARN when no gateway holds
the device, nothing while calls are closed), `callRingFrame.test.ts` (both dispatchers) and
`CallService.serverRing.test.ts`. **Owed:** the reading - the peer dials 0 ms after A's add dialog
closes, 16 runs, expect C to ring 16/16 (it rings; whether its audio decrypts waits for the rollover).

## Noise suppression (RNNoise) - decided 2026-10-31, built, its clean-speech row fails

**The decision (owner, D-B, 2026-10-31).** The call microphone goes through RNNoise, ON by
default, with an in-call switch to send the raw capture instead (music).

**Amended (owner, 2026-11-01): it ships OFF by default.** The in-call switch stays; every call
starts OFF (`CALL_NOISE_SUPPRESSION_DEFAULT = false`), and the switch turns it ON for that call.
It goes back to ON by default only after a REAL call on the bench phones sounds good with it on -
the gated clean-speech row below failed. OFF builds nothing: no AudioContext, no worklet, no wasm
fetched until the first ON of the call (`CallMicSwitch.ensurePipeline`, one build per call, inside
the tap). `[CALL_REPORT] ns=off` is therefore the ordinary value; `ns=on`, `pending` or
`unavailable` appear only in a call where someone turned it on.

**Its lifetime is the call's, with no clock (review of #2831).** A build still waiting on the
worklet's `ready` is cancelled by the call's end (`CallMicSwitch.close` aborts its `AbortSignal`):
it settles `cancelled` and closes its context, worklet and source. Switched OFF, the context is
SUSPENDED (no RNNoise runs for a track nobody sends); switched ON, it resumes inside the tap.
`usable()` reads the context's state, which an engine may report `running` while the worklet no
longer processes, so each 10 s `[CALL_REPORT]` tick also reads the worklet's frame count (it
reports every 5 s): while the processed track is sent, a count that did not advance since the last
tick sends the raw capture again - `WARN noise suppression stopped processing`, counted in
`ns_fallbacks`, `ns=unavailable` for the rest of the call.

**The mechanism.** `utils/callNoiseSuppression.ts` builds `raw capture -> MediaStreamSource ->
AudioWorkletNode (workers/rnnoise.worklet.ts) -> MediaStreamDestination` in a 48 kHz
`AudioContext`. RNNoise is xiph's (BSD-3-Clause), compiled to wasm by `simple-rnnoise-wasm`
(MIT, pinned `1.1.0`, bundled by Vite as an asset of the app's origin - no CDN); the worklet is the
app's own code, and the wasm's `pipe` buffers 128-sample quanta into RNNoise's 480-sample 10 ms
frames (~10.7 ms added). The capture keeps the browser's echo canceller
(`buildCallAudioConstraints`, unchanged), so RNNoise runs AFTER AEC. **The call never waits for
it**: `addTrack` takes the raw track, and `CallMicSwitch` moves the SAME sender to the processed
track with `replaceTrack` once the worklet has PROVEN it processes (`ready` after its first
quantum) and while its context runs; a context the engine suspends sends it back to raw, loudly.
`replaceTrack` changes the track, never the sender, so the E2E transform stays in the path and
nothing renegotiates (the rig's `transform-in-path` and bit-exact frames on the `ns` rows say so).
The switch is the top-row `AudioLines` button of `CallOverlay`, hidden where the pipeline could not
be built.

**The primary path failing is a signal.** No AudioWorklet or MediaStream destination (the feature
test, before any context), a refused context, a context not at 48 kHz, a worklet module or wasm
that does not load, a worklet scope without WebAssembly: `[Call] WARN noise suppression unavailable
(<cause>: <detail>) - the raw microphone is sent`, and the call goes on. `[CALL_REPORT]` carries
`ns=on|off|pending|unavailable` and `ns_fallbacks=<n>` (builds failed, processed paths that stopped,
`replaceTrack`s refused); `ns=pending` for a whole call is a worklet that never proved it ran. At
the end, ONE line: `[Call] noise suppression end: ns= ns_fallbacks= frames= cost_ms_per_frame=
realtime_pct= max_quantum_ms= clock=` - the worklet's time per 10 ms frame. Chrome's
AudioWorkletGlobalScope has no `performance`, so the clock is `Date.now()` (1 ms steps, averaged
over thousands of quanta).

**Measured (the audio rig, Chrome 156 to Chrome 156, 2026-10-31, `--seconds 36`).** Scored against
the CLEAN reference; `noisy` = the reference under steady band noise + hum 10 dB below speech.

| Row | match | speech LSD dB | HF tilt dB | bandwidth Hz | dropouts (ms) | floor dBFS | cost ms / 10 ms frame | verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| app (switch OFF, as before D-B) | 0.98 | 3.95 | -3.2 | 10412 | 1 (170) | -88.5 | - | PASS |
| **app-ns** (switch ON, the default) | 0.90 | 11.02 | -14.8 | 8556 | 10 (1340) | -100.2 | 0.26 | **FAIL**: match, lsd, hf-tilt, bandwidth, dropouts, clipping |
| raw (no browser processing) | 0.99 | 2.63 | -0.6 | 19515 | 0 | -117.1 | - | PASS |
| raw-ns | 0.98 | 7.05 | -11.4 | 19515 | 4 (270) | -114.1 | 0.01 | FAIL: lsd, hf-tilt, dropouts |
| app-browser-ns-off-ns (browser NS off, AEC/AGC on) | 0.90 | 12.50 | -16.3 | 13439 | 9 (1170) | -83.1 | 0.17 | FAIL |
| app-noisy (switch OFF) | 0.98 | 12.75 | -7.5 | 8556 | 1 (150) | -50.0 | - | (experiment) |
| app-ns-noisy | 0.86 | 12.35 | -11.4 | 6760 | 7 (1900) | -75.1 | 0.23 | (experiment) |

**What it says.**

1. **It works as built**: every `ns` row sent the processed track to the end with 0 fallbacks,
   every decrypted frame bit-exact - the E2E path is untouched by the `replaceTrack`.
2. **It removes a steady background**: the floor between segments falls from -50 to -75 dBFS on
   the noisy reference (-69 with the browser's suppressor off).
3. **It FAILS the clean-speech gate**, the acceptance condition the brief set: on the rig's
   speech-like reference RNNoise cuts the high band (HF tilt -15 dB against -3), gates syllables
   (1.3 s of dropouts against 0.17) and doubles the spectral distance. RNNoise alone (`raw-ns`)
   is milder but still over the LSD and dropout bars; turning the browser's suppressor off does
   not help. **Caveat**: the reference is SYNTHETIC speech (harmonic syllables, noise-burst
   fricatives), and RNNoise was trained on real voices - the fricative bursts are exactly what it
   reads as noise. Whether a real voice fares better is a phone reading, not a rig number.
4. **Cost on the desktop: 0.01-0.26 ms per 10 ms frame (0.1-2.6 % of one core in real time)**;
   the Mi 9T's number is owed.

**Decided and read** (the backlog entry was closed 2026-11-16): the owner took the call on row 3 -
RNNoise ships OFF by default (`CALL_NOISE_SUPPRESSION_DEFAULT = false`, 2026-11-01), the in-call
switch kept, and `[CALL_REPORT] ns=off` is the ordinary value. The gated rig row `app-ns` failed on
the synthetic clean reference (LSD 11.0 dB against 7, HF tilt -14.8 against -6, 1.3 s of dropouts
against 0.25) while it lowered a steady background by 25 dB. What would lift it to ON by default is
the OWNER's listening to a real call with the switch on (not a bench reading; his 2026-11-15 sitting
said "dans l'ensemble ca a l'air bien" and did not change the default), after which the `app-ns`
thresholds are re-read for a suppressor, or another model (GTCRN, Speex) is measured on the same
rows. The mechanical readings all PASS on both phones (Mi 9T `1.6.12-alpha.2` to `1.7.0-alpha.4`,
iPhone 12 `1.7.0-alpha.2` and `alpha.4`): worklet ready, `ns=on`, `ns_fallbacks=0`, cost 0.5-1.3 ms
per frame, the audio route unchanged on both, a call answered from the native ring ends `ns=on`, a
12 s lock survived on the iPhone, no `unavailable (` line. Readings: [device-verification](../../device-verification.md#the-both-phones-readings-of-2026-11-16-on-170-alpha4).

## CALL-E2E-BYPASS-MI9T (2026-10-20) - Chromium short-circuits a transform assigned one task late

**The reading** ([device-readings](../../device-readings-2026-10.md), `1.3.1-alpha.3`): on the Mi 9T
the worker report said `transformers sender=1 receiver=1 | frames in sender=0 receiver=0`, `attr
native`, in ten reports over five calls, while audio flowed both ways; the iPhone failed to decrypt
every frame from the Mi 9T; the screen said "Appel chiffre de bout en bout".

**The cause, measured on the Mi 9T itself** (its WebView `Chrome/152.0.7977.64`, driven over CDP
from the running app's page, no new build), with a two-peer-connection loopback inside the WebView,
an oscillator or the microphone, and either a counting blob worker or the APP's own
`encryption.worker` keyed through its `setKey`:

| Where the transforms are assigned | frames in (sender / receiver, per side, ~4 s) | packets |
| --- | --- | --- |
| synchronously after `addTrack` / on its transceiver (the rig's order) | 188-196 / 188-195, every frame decrypted by the app's worker | flowing |
| after an `await Promise.resolve()` (a microtask) | 191-194 / 191-194 | flowing |
| after a `setTimeout(0)` (ONE task) | **0 / 0**, transformers 1 / 1 | **flowing** |
| after a worker round trip (what `ensureWorkerKeyReady` was) | **0 / 0**, transformers 1 / 1 | - |
| after the offerer's `setLocalDescription` / the answerer's `setRemoteDescription` | **0 / 0**, transformers 1 / 1 | flowing |

Desktop Chrome 155 (headless) gives the same two rows (microtask fed, one task 0 / 0). So Chromium
decides at the end of the task that created a sender or transceiver: no transform by then, and it
is SHORT-CIRCUITED for good. The transform assigned later still gets its `rtctransform` event (the
worker counts a transformer), `sender.transform` reads back set, and nothing is ever handed to it.

**What the app did.** `initPeerConnection` called `pc.addTrack(...)`, then `await
setupSenderTransform(sender)`, whose first statement awaited `ensureWorkerKeyReady()` - the FIRST
use of the worker, so a script load plus a `setKey`/`keyReady` round trip: a task boundary, on every
engine. So on EVERY Chromium client (Android WebView, desktop Chrome, the Tauri desktop apps) both
transforms were short-circuited: clear Opus left, and received frames went to the decoder as they
arrived. WebKit has no such short-circuit; the iPhone really encrypted.

**What that reconciles.**

- Mi 9T and desktop Chrome, CLEAN both ways on `1.3.1-alpha.1`: BOTH bypassed - clear Opus both ways,
  decoded perfectly, **no E2E at all**. Reproduced in the rig: row `fault-transform-late` scores match
  0.98, 0 % concealed, with `transform frames tx=0 rx=0`. Clean audio was never evidence of E2E.
- iPhone to Mi 9T or desktop, NOISY (56-70 % concealed, ~14.5 `Decode error`/s): the iPhone's
  ciphertext fed to a Chromium decoder - the rig's `fault-no-decrypt` signature (53 % concealed,
  ~half the frames rejected). **CALL-AUDIO-1 is this defect**, and "the iPhone's SENDER is the faulty
  side" (2026-10-19) was the wrong side: the iPhone was the only one encrypting.
- iPhone receiving the Mi 9T: clear Opus authenticates under nothing - `decrypt-failed` on every
  frame, silence on the iPhone.
- The rig never saw it: it keys its worker BEFORE `addTrack` and assigns synchronously, so it
  measured an order the app did not have. `fault-transform-late` now runs the app's old order and
  must fail `transform-in-path` (it does: tx=0 rx=0, audio clean).

**The fix (primary path).**

1. `setupEncryption` puts the key INTO the worker (`ensureWorkerKeyReady`, logged `E2E worker holds
   the call key`) before signalling is joined, so before any track exists.
2. `attachSenderTransform` / `attachReceiverTransform` are SYNCHRONOUS and THROW when the worker holds
   no key (`keyedWorker`). `initPeerConnection` does `addTrack` and both transforms of its
   transceiver with nothing awaited between them; so does `toggleVideo` (and removes the camera
   sender if an attach throws, before any negotiation carries it); `handleRemoteTrack` attaches a
   new m-line's receiver in the `ontrack` task.
3. Pinned by `CallService.p2p.test.ts`: the fake worker now answers `keyReady` in a TASK of its own,
   as a real worker does, and the fake sender/receiver records a transform assigned after its
   creating task (`late`) - the old code fails it.

**No claim without evidence, and no call around the worker.**

- `CallService.e2eProven` is `true` only once this call's worker has posted `encryptOk` AND
  `decryptOk` (a frame encrypted, and a frame from the peer decrypted under the call key). The call
  screen shows "Appel chiffre de bout en bout" on that store and "Verification du chiffrement..."
  until then (`CallOverlay`, `call_e2e_verifying`).
- From the 5 s report on, `checkE2eInPath` reads the peer connection's RTP packets
  (`rtpPacketCounts`) against the worker's frames (`e2eBypassedSides`): packets sent with no sender
  frame, or packets received with no receiver frame, judged against the PREVIOUS check's packets
  (below), is media around the worker - logged `ERROR E2E path check: media
  flowed AROUND the transform on ...`, and the call ENDS with `CallE2eBypassedError`, read to the user
  as `call_e2e_bypassed`. A worker that does not answer, or stats that cannot be read, WITHDRAWS the
  claim (`e2eProven` back to false, `WARN E2E claim withdrawn`), whatever it proved before: what
  cannot be read cannot be verified. The check is re-armed, the silent worker's ERROR is logged once
  per silence (`the worker answers again` ends it), and frame evidence alone (`inPath`) does not
  bring the claim back - only an answered, conclusive check does. This is a PROOF from two counters,
  not a deadline, and it does not replace the ordering: a bypass of media that flows when a check
  runs is ended by the NEXT check (two checks, about 10 s, after the media starts); media that only
  starts later is judged once something starts it (below).

**The same class, one step removed: a transceiver the PEER's offer created** (review of #2158,
measured on the Mi 9T 2026-10-20 in the same loopback: one side sends two audio m-lines, the other
one, so `setRemoteDescription` creates the second transceiver; later `addTrack` REUSES it):

| The reused, offer-created transceiver | its sender's frames | packets on that m-line |
| --- | --- | --- |
| receiver transform assigned in `ontrack` | (receiver) 293-299, fed | flowing |
| sender left bare in `ontrack`, transform assigned in the SAME task as the later `addTrack` | **0**, transformer 1 | ~205 out, in clear |
| the same, transform one task after `addTrack` | **0** | flowing |
| sender transform assigned in `ontrack` too, `addTrack` later | 203, fed | flowing |
| a FRESH `addTransceiver` instead, transforms in its task | 201, fed | flowing |

So Chromium decides when the transceiver is CREATED, by `setRemoteDescription` as by `addTrack`. The
app's `toggleVideo` would have reused the peer's video transceiver for the camera, sent it clear,
and kept the screen's claim. Now: `handleRemoteTrack` attaches the receiver AND the sender of the
transceiver in the `ontrack` task, and `toggleVideo` always creates a FRESH transceiver
(`addTransceiver`). The rig shows both: `late-reuse` (the app's path now) PASS, tx=1753;
`fault-reuse-bare-sender` (the old path) silence, tx=0.

**The path check, per kind and per peer connection.** Each transform carries its peer connection's
`epoch` (`transformEpoch`, never reset); the worker counts frames as `<epoch>|<side>|<kind>`
(`framesInBy`) and posts `inPath` once per transformer on its first frame encrypted or decrypted.
`checkE2eInPath` judges this read's frames against the PREVIOUS check's packet counts, audio and
video apart, on the current epoch only: a kind is a bypass only if it had packets at check N-1 and
still no frame at check N. **Reading packets before frames in the SAME check is not enough** (review
of #2159): it holds for the sender (a frame passes the transform before its packets leave), but
`packetsReceived` counts PACKETS and a video frame reaches the receiver transform only once all its
packets are in, so a peer camera whose first packets landed just before the read has packets and no
frame - a healthy call checked early by a joined trigger would have ended. A kind with packets and
no frame and no earlier reading is too YOUNG: re-checked, never judged. It runs 5 s after each peer connection's first `connected`, after
the camera is added and after a new remote m-line (`scheduleE2ePathCheck`). A rebuilt peer connection (`onPeerReady` for a replaced device) resets the
evidence and the check; evidence from an older epoch or another call's worker is logged and lends
nothing. A transform that cannot be attached ends the call with a typed `CallE2eSetupError`
(`call_e2e_setup_failed`), never "connection lost".

**When the check runs, and when it may not conclude** (review of #2158, S1/S2). Zero packets of a
kind is no leak, and no proof either: a camera whose negotiation outlasts the 5 s delay would have
passed trivially and never been looked at again, the claim already on. So:

- A pending check KEEPS its deadline; a later trigger only adds its reason (`5 s after connected,
  after the camera was added`). Re-arming on every trigger could postpone it for ever.
- `inconclusiveMedia` lists what the check could not judge: an m-line this side sends on that is not
  negotiated yet (`currentDirection` null), or a negotiated direction whose kind carried no packet.
  So does a kind with packets and no frame yet. Anything listed re-arms the check
  (`CALL_E2E_PATH_RECHECKS`), a budget BY COUNT, logging one line per CHANGE of what it cannot judge
  and no report per re-check. Past it the check logs a WARN and WITHDRAWS the claim, and the next
  event that starts media re-checks with a fresh budget (`recheckE2eOnMediaStart`): signalling back
  to `stable` (a completed negotiation, or a rollback - one more look, never a verdict), a remote
  track unmuting, or ANY local track this peer connection sends unmuting - the initial microphone
  and camera (`initPeerConnection`) as well as a camera added mid-call (`toggleVideo`): a track muted
  by the OS starts sending with no negotiation. A conclusive check resets the budget and returns a
  withdrawn claim.
- A check that lists `carried packets, no frame yet` ALWAYS schedules its next check, OUTSIDE the
  budget: that verdict is one check away (a frame through the transform, or a bypass against this
  reading), so the state cannot repeat, and spending the budget must never drop it.
- **A healthy call LOSES the claim, by design**: a negotiated camera the OS keeps muted sends nothing,
  so after the budget (6 re-checks, about 35 s after it was added) the screen goes back to
  "Verification du chiffrement..." and stays there until video starts. Nothing is ended - zero
  packets is no leak - but nothing was verified either.
- A check whose peer connection was replaced while it waited is dropped BEFORE anything else: it may
  not withdraw the new one's claim. A rebuild also resets `e2eReportFired`, so the end report judges
  the new peer connection's frames only once its own check ran.
- Per KIND, not per m-line (review L2): a transform does not know its `mid`, so the worker cannot
  key by it, and the app carries at most one media-carrying m-line per kind and direction - the
  camera's fresh transceiver sends, the peer's offer-created one receives. Keying by `mid` would need
  the mid passed in the transform options at attach time, which an offer-created transceiver only
  has once negotiated; not worth it while that holds. **Two limits of comparing CUMULATIVE per-kind
  counts**: a second m-line of the same kind (two cameras, or a screen share sent as video) would let
  one fed transform mask a short-circuited one, so the day the app sends one, keying by `mid` is owed;
  and padding or probe packets (bandwidth estimation, RTX) count in `packetsSent` with no frame
  behind them - not measured: a call whose only video packets are probes before the first frame
  would read `carried packets, no frame yet`, and one with probes and no frame two checks running
  would be accused. Unverified on the engines; a reading owed before calls are compiled in.
- The reports name the peer connection they judge (review L3): after a rebuild the worker's lifetime
  counts include the dead one's frames, so the 5 s and the end report print and judge
  `frames in ... (peer connection N)` from `framesInBy`.
- `ontrack` names the side that threw (`E2E sender transform failed in ontrack (video)`), and the
  offer-created sender it arms logs `armed, no track yet` - it sends nothing until a later `addTrack`.

**What is still owed, on the phones** (a dev pre-release with this change):

| Read | Expected |
| --- | --- |
| Mi 9T report, both roles, iPhone and desktop as peers | `frames in` ~250 per side at 5 s, `E2E path check: PASS - all media went through the E2E transform` (worded `no media around the transform` before 2026-10-30), `E2E proven` within a second of `connected` |
| Mi 9T hearing the iPhone | no NetEq `Decode error` flood, concealed near 0 % (CALL-AUDIO-1 closes here or it was not this) |
| iPhone hearing the Mi 9T | `decrypted audio` growing, `decrypt-failed` ~0, the voice audible |
| desktop Chrome via `callpeer.mjs` | the same report as the Mi 9T |
| a call to an OLD (`<=1.3.1-alpha.3`) Chromium client | its clear media fails every decrypt here; the new side's own transforms are fed, so it is not ended by its check, but the OLD side never gets `e2eProven` - expected, dev-only |

## Video (lot 2, 2026-10-20) - VP8 behind a clear header, held by every transceiver

**What was there.** Every piece of plumbing and none of the framing: `toggleVideo` already put a
first camera on a FRESH `addTransceiver` with both transforms in its task, `ontrack` armed both
transforms of a peer-created video transceiver, the path check judged `sender:video` and
`receiver:video` on their own, and the overlay had a remote `<video>` and a mirrored corner. But the
worker encrypted a video frame WHOLE, nothing chose the codec, `track.enabled = false` was the
camera's off (camera light on, black frames sent), there was no switch, and `CALLS_VIDEO_ENABLED`
was `false`.

**Why a whole-frame encryption cannot carry video - measured, not argued.** The receiver's RTP
depacketiser runs BEFORE the receiver transform and reads the codec's payload header itself. Two
experiment rows of the rig (below) settle it on Chrome 155:

| Row                 | What it does                         | Result over 34 s                                                                                              |
| ------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `video-whole-frame` | VP8 encrypted whole (the old worker) | decodes 29.9 fps, but **503-520 key frames decoded** (two runs): the P bit is random, half the deltas read as key frames |
| `video-h264`        | H.264 negotiated, encrypted whole    | the receiver transform is handed **0 frames**, 0 decoded, 2209 sender frames counted `not-vp8` - the packetiser found no NAL units                  |

**The design** (`utils/callVideoFrame.ts`, `workers/encryption.worker.ts`, `utils/callVideo.ts`):

- **A VP8 frame keeps its payload header in clear** (RFC 6386 section 9.1): 10 bytes of a key frame
  (frame tag, start code, width, height), 3 of an interframe (frame tag). Layout
  `header || IV(12) || AES-GCM(rest)`, the header bound as **additional data** - altered on the way,
  the frame does not decrypt (counted in `decryptFailuresBy.video`). It reveals key-or-delta, the
  partition size and the picture size, never a pixel - the layout of WebRTC's own e2ee sample.
  Audio had no prefix and no AAD until 2026-10-21; since then EVERY frame's additional data starts
  with `canari-call-v2|<kind>` and each direction has its own key ([above](#lot-1-2026-10-17---11-audio-peer-to-peer-dev-builds-only)).
- **Every video transceiver is held to VP8 (+RTX)** by `setCodecPreferences` - the camera's, and the
  one the peer's offer created (in `ontrack`), so whichever side offers, the answer can only be VP8.
  WebKit lists H.264 FIRST; nothing here relies on the order.
- **NO FALLBACK, EITHER WAY.** An engine that cannot list VP8 or has no `setCodecPreferences`
  never opens the camera (`call_camera_unavailable`, ERROR line); a transceiver that refuses the
  preference has its sender removed before any negotiation carries it. A video frame that still
  names another codec is encrypted WHOLE (it cannot decode) and counted `not-vp8` - the worker
  report then leads with ERROR and the call logs one `ERROR E2E: video frames of <mime>, not VP8`
  line. Never a clear frame. **The split is decided by the TRANSFORM's codec, not the frame's
  metadata** (since 2026-11-07, [below](#the-iphone-and-android-framed-video-differently-production-2026-11-07)):
  a video transform is made only after its transceiver was held to VP8, and it is TOLD that codec
  (`CallTransformOptions.videoCodec`); `framesAsVp8` splits on it, and FAILS CLOSED - whole, counted
  `not-vp8` - for a transform with no codec held, or a frame whose metadata NAMES another codec.
  Metadata that names nothing (WebKit) is silence, not a contradiction. Until 2026-11-07 the frame
  metadata decided, and WebKit's silence framed the iPhone's video whole.
- **Short frames are handled the same way on both sides**: an EMPTY video frame is passed through
  untouched by sender and receiver (it carries nothing); a non-empty one shorter than its header
  (not a frame an encoder emits) is DROPPED by the sender and counted (`short-sent`) - framed whole,
  the receiver would read its first IV byte as a header and split it elsewhere. A flipped P bit
  moves the split (3 read as 10, or 10 as 3) and the frame does not decrypt: the header LENGTH is
  bound too (worker test).
- **No E2E replay window.** Nothing in the frame layout numbers frames: a frame replayed inside the
  same call decrypts. Replay is covered hop by hop by SRTP (DTLS-SRTP keys per peer connection),
  as for audio since lot 1; a relay that is not a party cannot inject.
- **The audio IV window stays audio's**: the ring the double-encryption probe reads holds audio IVs
  only, so 30 video frames a second never flush it.
- **Camera OFF** stops the capture (the light goes out), `replaceTrack(null)`, direction
  `recvonly`: the peer's track MUTES and its screen shows the avatar (`remote track muted`). **ON
  again** hands a new capture to the SAME sender, `sendrecv` - its transform stays attached and fed
  (rig `video-off-on`). The first camera of a call that had none is a FRESH transceiver, as before.
- **Switch** stops the current capture first (a phone opens one camera at a time), opens the other
  with an EXACT `facingMode` (the first capture is IDEAL; one builder, `facingConstraint` in
  `utils/cameraFacing.ts`, shared with the reel and live cameras), `replaceTrack` on the same sender. A switch that cannot open the other
  camera turns the camera OFF, said (`call_camera_switch_failed`) and logged at ERROR - never a
  silent keep of the old one. Offered only when `enumerateDevices` lists two cameras.
- **One camera operation at a time, OFF always wins**: a tap while an on or a switch is still
  opening the camera means OFF and is QUEUED, applied when that operation ends. A capture that
  resolves after its call ended - or after ANOTHER call began, the permission prompt still up - is
  stopped and never adopted (the operation remembers its call id and local stream).
- **The background turns the camera OFF for real** (the same `cameraOff`: capture stopped, peer
  sees the avatar) and the return turns it ON again; never `track.enabled = false`, which kept the
  capture open and sent black frames. A button tap meanwhile cancels the automatic resume.
  **Read from BOTH signals since 1.5.2** (`onAppScreenChange`, `utils/appForeground.ts`): until
  then it listened to `visibilitychange` alone, which an Android WebView never fires - it reports
  `visible` in the background - so on Android the OS took the camera, `onended` turned it off as
  `ended by the system` and nothing turned it back on (found in the review of #2711). It now
  follows `canari:foreground` too, and a camera the OS ends while the app is OFF SCREEN is the same
  background pause, resumed at the return; one ended on screen (another app took it) stays off.
  Pinned by `CallService.p2p.test.ts` ("on Android, where the WebView stays visible").
  **Two races closed with it (re-review of #2711):** only a camera HEADED ON is paused
  (`cameraHeadedOn`: the running operation's target unless an off is queued, else the state), so an
  off the user tapped - in flight, or queued behind an opening camera - never comes back at the
  return; and Android's CAMERA permission dialog pauses the activity, so the pause's off queued
  behind the FIRST camera-on is cancelled at the return instead of turning the camera off right
  after the grant. A return while the pause's own off still runs is applied when that off ends. A
  camera the OS ends off screen is a pause only when it was headed on, too. And a camera operation
  that outlives its call (hung up mid-operation, another call begun) releases nothing of the next
  call: `endCameraOp` and `cameraOff` act only for the call their token names.
- **720p at 30 fps at most, moved by a quality ladder** since 2026-10-21 (it was a fixed 640x480,
  700 kb/s): [the quality ladder](#the-quality-ladder-2026-10-21---720p-and-an-automatic-drop).
  The rung is on the SENDER's encodings, so it survives a switch.
- **The screen**: the peer's picture full screen only while its track is live AND unmuted (else the
  avatar); the self view full screen until there is a peer picture, then a corner (landscape-aware);
  mirrored for the front camera only; `cover` when the peer's picture is held the way this screen
  is, `contain` when not (read from the picture's own `resize`). The ring says `Appel video entrant`.
  The bar keeps the camera on (as every phone) and carries a camera-off button and the peer's
  thumbnail. The screen stays on while a picture shows (wake lock, [background](#the-call-in-the-background-2026-10-19)).
- **The report**: the worker line adds `video frames in sender=.. receiver=.. encrypted=..
  decrypted=.. decrypt-failed=.. keyframes-in=.. not-vp8=..` on a call that carried video (an audio
  call's line is unchanged), and a conclusive path check adds the decoder's own numbers
  (`describeVideoStats`: size, fps, frames decoded, key frames, freezes, PLI, the send limit, and
  since 2026-10-21 the encoder `enc=` and its mean encode time per frame `encode_ms=`).

**Measured in the rig, 2026-10-20** (Chrome 155 to Chrome 155, fake camera at 30 fps, 34 s a row,
the app's own worker, constraints, cap and `preferVp8`):

| Row                                                                   | Verdict           | Video                                                                                                                                                                                            |
| --------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `video` (both cameras from the start)                                 | PASS              | VP8 640x480, 30 fps, 0 freezes, 3 key frames, 0 PLI, ~600 kb/s; worker frames sender 1090 / receiver 1080, decrypted 1080, failed 0; the remote picture's mean colour matches the sent one |
| `video-camera-late` (callee's camera added mid-call)                  | PASS              | 29.6 fps, 2 key frames, 1083 / 1083                                                                                                                                                                 |
| `video-switch`                                                        | PASS              | 29.9 fps, 1086 sender frames AFTER the switch, through the same transform                                                                                                                                  |
| `video-off-on`                                                        | PASS              | the peer's track mutes when off; events `unmute, mute, unmute`                                                                                                                                   |
| `video-whole-frame`, `video-h264`                                     | experiments       | the table above                                                                                                                                                                                  |
| `fault-video-bare-sender` (a camera on a REUSED offer-created sender) | fails, as it must | sender frames 0, decrypt-failed 1140, 105 PLI                                                                                                                                                    |

Audio stays clean on every row (match 0.96-0.98, LSD 3.92-4.02 dB on the gated rows, the `app` audio row unchanged at 3.92 dB).

**Owed on the phones** (a dev pre-release carrying this change; until then this is the rig only):

| Read                                                                                                               | Expected                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mi 9T to desktop Chrome, `bun callpeer.mjs --browser w3 --launch --dial --video --hangup` (and the phone dialling) | `video ... VP8`, ~30 fps, freezes 0, key frames a handful; the worker line's `video frames` growing both ways, `not-vp8=0`; `E2E proven`                                                                               |
| Mi 9T: off/on, switch front/back, minimise                                                                         | the desktop's picture mutes to the avatar and comes back; the back camera is not mirrored; the bar shows the thumbnail and the camera button                                                                           |
| Mi 9T: rotate                                                                                                      | the desktop's picture is `contain` in landscape, `cover` in portrait; the corner turns                                                                                                                                 |
| iPhone 12 (WKWebView)                                                                                              | `RTCRtpReceiver.getCapabilities('video')` lists VP8 and `setCodecPreferences` exists (else the camera stays off, said); orientation; the camera purpose string at the native revival. **Read in production 2026-11-07: WebKit's frame metadata names NO codec (`mime=? pt=-1`)** - the defect [below](#the-iphone-and-android-framed-video-differently-production-2026-11-07) |

**Notes, accepted as they stand:**

- **RTX on WebKit is unverified.** The preference list keeps VP8's RTX; whether WebKit pairs it and
  retransmits through the transform has not been read on the iPhone.
- **An old client cannot decrypt the new video** (a `<=1.3.1-alpha.4` dev build framed video whole).
  Those builds had `CALLS_VIDEO_ENABLED = false` and only dev builds call at all, so no shipped
  build is affected; audio between the two is unchanged.

### The iPhone and Android framed video differently (production, 2026-11-07)

**The reading.** A 1:1 video call in production (`calls_mode = audio_video`) between the iPhone
(WebKit, `1.6.5`) and an Android phone (Chrome 157 WebView, `1.6.6`): audio both ways, NO picture
either way.

| Side | What its log said |
| --- | --- |
| iPhone | `E2E sender transformer #3 ...: first frame video mime=? pt=-1`; `ERROR E2E: video frames of ?, not VP8, crossed the transform - encrypted whole`; `decrypted video=0 decrypt-failed=302`, "while another receiver of this call decrypts - not a key mismatch" |
| Android | `first frame video mime=video/VP8 pt=106`; `decrypted video=0`; `ERROR E2E key mismatch - 100 video frame(s) failed` |

**The cause.** WebKit's `RTCEncodedVideoFrame.getMetadata()` names no codec and no payload type.
The worker decided the frame layout from that metadata and FAILED CLOSED on silence: the iPhone
encrypted its frames whole and, receiving, read Android's frames as whole; Android read VP8 and split
off the 10/3-byte clear header, sending and receiving. Two layouts for one codec, so every video frame
failed in both directions - Android's line says "key mismatch" because no video receiver of its peer
connection ever opened a frame; the keys were right (audio decrypted under the same pair). The
call bar's thumbnail showed the peer's track on its word alone - unmuted because packets arrived - so
the owner saw a black square.

**The fix: carry the codec from where it is KNOWN.** `CallService.holdVideoToVp8` holds every video
transceiver to VP8 (`setCodecPreferences`) BEFORE its transforms are made - in the same task, so the
Chromium ordering rule still holds - and the transforms are told the codec
(`CallTransformOptions.videoCodec`). Nothing but VP8 can be negotiated on such a transceiver, so the
codec is a fact before the first frame. The worker frames on it (`framesAsVp8`): the same input on both
ends, whatever either engine's metadata says. Fail closed is kept where the codec is NOT known: a
transform made with none held, or a frame whose metadata NAMES another codec, is framed whole and
counted `not-vp8`, its ERROR line naming both (`frame codec ..., transform codec ...`). The
first-frame line adds `transform-codec=`, and each attach line names it (`(video, video/vp8)`).
**The witness WebKit's frames cannot be** (follow-up of the review, P3-1): on WebKit the "frame names
another codec" check never fires, so an engine that ignored `setCodecPreferences` would carry H.264
framed as VP8 unseen. At every `stable`, `reportNegotiatedVideoCodecs` compares each video sender's
and receiver's NEGOTIATED codec (`getParameters().codecs`, past RTX/RED/ULPFEC) with the codec its
transform was told, and logs the first mismatch of the call ONCE: `ERROR E2E report: the video
receiver (mid ...) negotiated video/H264, transform frames video/vp8`. A report, never a behaviour.

Pinned by the worker suite: a WebKit-like frame (no metadata) under a VP8 transform seals to the
SAME bytes as a Chromium one (fixed IV), and opens across engines in both directions; a transform
with no codec frames whole on both. `CallService.p2p.test.ts` pins that every video transform is
told `video/vp8` and that its transceiver held VP8 before its receiver transform was made. The rig
row `video-webkit-metadata` strips the codec from the caller's frame metadata (`impair.worker.ts`)
and must pass like `video`. **Measured 2026-11-07** (Chrome 156 headless, 34 s): `video-webkit-metadata`
PASS - VP8 1280x720 27.5 fps, 0 freezes, 5 key frames, worker frames 1002 / 990, decrypted 990, failed
0, `not-VP8` 0 - beside `video` PASS at 27.5 fps, 1005 decrypted, failed 0. (A first run read 26.7 fps,
under the 27 fps bar with 0 failed frames; the re-run passed - the fps is this machine's load.)

**The picture shows only once a frame is painted** (`utils/callVideoElement.ts`, `bindCallVideo`,
shared by the full screen, the bar's thumbnail and the self view): the remote element stays
transparent over the peer's avatar until its `loadeddata`, so a track unmuted by packets that never
decode shows the avatar, never black. The full screen's `videoShowing` (wake lock, speaker default,
layout) and picture-in-picture follow the painted picture, not the track.

**Three other lines of the same calls.**

- `self view did not start: AbortError` (WebKit, "The operation was aborted") and `remote video did
  not start: AbortError` (Chromium, "interrupted by a new load request"): a `play()` still pending
  when the binding was released - assigning `srcObject` or removing the element runs the media
  element's load or pause steps, which reject it. Every minimise, camera switch, or peer camera off
  and on did it. Not a failure: `bindCallVideo` drops an `AbortError` when its own release or the
  element's removal caused it (both known there) and logs every other rejection.
- `Media Session action 'hangup' unsupported here` (iOS, once per page): WebKit has no `hangup`
  action, and in the iOS app CallKit owns hang-up. The iOS app neither sets nor clears it
  (`CallMediaSessionParams.onHangup: null`, `clearCallMediaSession(host, false)`).
- `[CALL-WAKE] the screen lock was refused (NotAllowedError: Permission was denied)` (iOS, every
  video call, read on `1.6.7-alpha.3`): a REAL gap - the screen dimmed during an iPhone video call.
  It is WKWebView refusing the API, so the iOS app no longer asks it: see
  [below](#the-screen-stays-on-during-an-iphone-video-call-2026-11-08).

**Version skew - ACCEPTED by the owner (2026-11-07: "si ça casse, tant pis, on fait avec").** No
compatibility handshake, no fallback: an updated iPhone and a non-updated one exchange no picture
until both update. Every iOS build with video (`1.5.2` to `1.6.6`) framed
whole on both sides. So iPhone to iPhone on those builds was whole to whole: it decrypted, and
whether the picture showed is unread (in Chrome a whole-framed VP8 still decoded, with ~500 spurious
key frames in 34 s). After this fix: a new iPhone with ANY Android (old or new) shows pictures; a new
iPhone with an OLD iPhone does not (split against whole), audio unaffected, the receiving side logging
`undecryptable`. No capability or version is exchanged in `CallMsg`, so nothing can tell the two apart
during a call - and none is added: the break lasts until both iPhones run this fix (raising
`minClientVersion` past it once both stores serve it ends it for good).

**Owed on the phones** (a pre-release with this change; iPhone 12 and Mi 9T, both directions, both
roles): `transform-codec=video/vp8` on every video first-frame line with `mime=?` on the iPhone;
`decrypted video` growing and `decrypt-failed` ~0 on both; `not-vp8=0`; the picture on both screens;
the bar shows the avatar, then the picture; no `did not start: AbortError` across a minimise, a camera
switch and an off/on; no `'hangup' unsupported` on the iPhone; and the iPhone's `CALL-WAKE` line read
with its sentence.

## The screen stays on during an iPhone video call (2026-11-08)

WKWebView refuses the Screen Wake Lock (`NotAllowedError: Permission was denied`), so on the iOS
app the call screen holds the screen through the idle timer instead, and never asks the engine.
The PLATFORM picks the holder at the decision (`screenAwakeHolder('call')` in
`mobile/screenAwake.ts`, `isIosTauriRuntime()`), never a classified refusal. Android's WebView and
the browsers keep `ScreenWakeLock` (`CALL-WAKE screen held on` on the Mi 9T, 2026-11-02). A live
broadcast takes the same holder as owner `live` ([live](live.md#the-screen-stays-on-while-broadcasting-on-the-iphone-2026-11-08)).

- **When**: the same `$effect` of `CallOverlay.svelte` as before - while a picture is on screen
  (`videoShowing`) and the call is not ended, either direction, a CallKit-answered call included
  (the overlay draws every call). An audio call still takes no hold (the table below).
- **How - a SET OF OWNERS, not a boolean**: a call and a live can overlap, and one's release must
  not drop the other's hold. The page posts `{owner, hold}` (`owner` = `call` | `live`) to
  `webkit.messageHandlers.canariIdleTimer`; `canari_ios.mm` (`CanariIdleTimerHandler`, registered
  beside `canariProximity`) adds or removes the owner from an `NSMutableSet` and sets
  `UIApplication.idleTimerDisabled = owners.count > 0`, logging `[CanariIOS] idle timer (hold
  call): owners=[call] disabled=1 (was 0)`. Adding a held owner or removing an absent one changes
  nothing. The page's `[CALL-WAKE] iOS idle timer held|released (<why>)` line is written once per
  change per owner: the hold repeated on every return to the foreground posts nothing.
- **Every end path releases it**: the effect's cleanup on the end of the picture, on `ended`, and
  on the overlay's unmount; every page load posts `{reset: true}` once, which empties the set
  (`releaseIosIdleTimerOfPreviousPage`, root layout), for a reload or a WebContent kill that left
  the process alive mid-call. A kill or a crash of the app needs nothing: the property belongs to
  the running process. iOS ignores it while the app is not in the foreground, so a call ended in
  the background is released by the effect when the page runs again, before the screen is seen.
- **The handlers are registered where the WebView comes to exist, not at the activation alone
  (review of #3151).** A video call answered on CallKit from a KILLED app is a PushKit launch: the
  scene connects and the page loads in the background, and no `didBecomeActive` comes before the
  call screen posts its hold - registered only at the activation, `canariIdleTimer` was absent
  then, and so was `canariProximity` for an audio call. Both are now registered by ONE function,
  `CanariRegisterCallPageHandlers(where)`, called at the scene's connection (after tao's own
  `scene:willConnectToSession:`), at the end of every page load and at every activation; each
  handler keeps its `static handler != nil` guard, and the first point that found the WebView is
  logged (`[CanariIOS] call page handlers registered at <where>`, or `no WebView yet at <where>`).
- **An ask with no handler yet** logs `[CALL-WAKE] ERROR no canariIdleTimer handler yet` and is
  NOT recorded as posted, so the next trigger (the effect re-running, a return to the screen)
  posts it again once the handler exists; a release with none is silent.
- **Tests** (`screenAwake.test.ts`): a call and a live overlapping, released in both orders, and
  one owner released twice, against the set rule; the `.mm` is pinned to that rule (the set, add,
  remove, reset, `owners.count > 0`); a hold made before the handler exists is delivered by the
  next trigger; the `.mm` registers both handlers at the one point and nowhere else, the scene's
  connection after tao's. The Objective-C itself first runs on the phone.

**Owed on the iPhone 12** (a pre-release with this change): a video call both ways, left untouched
past the auto-lock delay - the screen stays on; the `[CALL-WAKE] iOS idle timer held` and
`[CanariIOS] idle timer (hold call): owners=[call] disabled=1` lines, and no `the screen lock was
refused`; at the hang-up, `released` and `disabled=0`, and the screen dims again at the auto-lock
delay; a call ended from the other phone while the iPhone is in the background, then the app
reopened - the screen dims on time. And, for the registration point:
- **the app killed, a VIDEO call received, answered on CallKit**, left past the auto-lock delay -
  the screen stays on; the syslog's `call page handlers registered at scene connection` (or at
  `page load`) comes BEFORE the call's `idle timer (hold call)` line;
- **the same with an AUDIO call**, the phone at the ear on the receiver - the screen goes dark
  against the cheek (`call proximity (the page asked): ... now=1`);
- **an ASSUMPTION, unverified**: nothing in the app handles
  `webViewWebContentProcessDidTerminate:`, so after a WebContent kill mid-call the release relies
  on WKWebView reloading the page (whose boot posts `{reset: true}`). Owed: a WebContent kill during
  a video call (a memory-heavy page in the background, or the debugger's kill) - the screen dims on
  time afterwards, and `idle timer (reset)` appears.

## The quality ladder (2026-10-21) - 720p, and an automatic drop

**What was there.** A fixed 640x480 capture, the sender capped at 700 kb/s and 30 fps. libwebrtc
adapts INSIDE a ceiling (GCC lowers its target, VP8's quality scaler shrinks the picture on a high
QP), but nothing chose a larger picture on a good link, nor a smaller frame rate on a bad one. The
owner asked (2026-10-21, _"oui, lance"_) for 720p/30 at 1.5-2.5 Mb/s and a drop the way WhatsApp
and FaceTime do it.

**What it is** (`utils/callVideoQuality.ts`: the pure step, and `CallVideoQualityLoop`, the ONE
sample -> step -> apply loop that `CallService.startVideoQuality` AND the rig's page both run;
`utils/callVideo.ts` `applyCallVideoRung` applies a rung). The camera is asked for 1280x720 as an
IDEAL, never a `max` - both bench phones capture portrait (720x1280), and a landscape `max` can make
the engine refuse or fall to a smaller preset; the size captured is logged
(`[Call] camera captures WxH at F fps`). The SENDER's single encoding is set to one rung:

| Rung     | `scaleResolutionDownBy` | Picture (720p capture) | fps | `maxBitrate` | Needs (estimate) |
| -------- | ----------------------- | ---------------------- | --- | ------------ | ---------------- |
| `720p30` | 1                       | 1280x720               | 30  | 2.5 Mb/s     | 1.2 Mb/s         |
| `480p30` | 1.5                     | 853x480                | 30  | 1.2 Mb/s     | 600 kb/s         |
| `360p30` | 2                       | 640x360                | 30  | 700 kb/s     | 350 kb/s         |
| `360p15` | 2                       | 640x360                | 15  | 400 kb/s     | 180 kb/s         |
| `180p15` | 4                       | 320x180                | 15  | 200 kb/s     | -                |

A camera STARTS on `480p30`: libwebrtc's estimate starts near 300 kb/s and ramps, so a call opened
at 720p would read "bandwidth" in its first seconds and drop; a clean link climbs to 720p after
three clean samples. Every rung is the same capture scaled down by the sender, so a change never
reopens the camera and survives a switch or an off/on (the encodings belong to the sender).

**An early drop to `180p15` was seen once on the phones (`1.6.7-alpha.3`)**, four seconds into a call,
recovering within 30 s. Re-read 2026-11-14 on dev between two desktop Chromes (fake camera,
`1.6.12-alpha.2`): the ladder started on `480p30` and climbed to `720p30` after three clean samples
(`limit=bandwidth avail=2628kbps`), no drop, 0 decrypt failures. Not re-opened: every move is one
`[Call] video quality` line carrying its loss, round trip, limit and estimate, so a recurrence names
its own cause.

**How it moves.** One `getStats()` every 2 s (`CALL_VIDEO_QUALITY_SAMPLE_MS`); each sample is read
against the previous one (`videoEvidence`): the loss the peer reports for the packets sent between
the two (`remote-inbound-rtp`), the round trip, the congestion controller's estimate
(`candidate-pair.availableOutgoingBitrate`), the encoder's `qualityLimitationReason`, and the share
of the interval the encoder spent encoding (delta `totalEncodeTime` / delta time).

- **Only a FRESH receiver report is evidence of loss or round trip.** The peer's RTCP report is
  cumulative and stays in `getStats` when reports stop coming (an outage, a peer that stalled): read
  naively it is "0 % loss" forever. A loss and a round trip are read only when `reportsReceived` (or,
  where an engine does not count them, the report's `timestamp`) moved since the previous sample;
  otherwise both are UNKNOWN, and unknown never counts as clean. The pair's round trip stands in only
  when the peer sends no report at all.
- **Bad** (`judgeVideoEvidence`): loss >= 10 %, round trip >= 800 ms, a CPU-starved encoder, or one
  limited by `bandwidth` while a KNOWN estimate is under the rung's need (a missing estimate is not
  bad). **Two consecutive bad samples drop**; a SEVERE one (loss >= 25 %, round trip >= 1.5 s, an
  estimate under half the need) drops at once. A bandwidth drop lands on the highest rung the
  estimate carries, not one rung down.
- **CPU is judged on the encoder's LOAD, not on its state.** `qualityLimitationReason=cpu` is a
  sticky state: libwebrtc keeps reporting it after a drop has relieved the encoder, and judged alone
  it walked a call from 720p to 180p one pair of samples at a time (review of #2173). So a sample is
  CPU-bad only when the state says `cpu` AND the encoder was busy half the interval or more
  (`CPU_ENCODE_SHARE_BAD`); a lingering `cpu` after a drop costs exactly one rung, a unit case.
  `qualityLimitationDurations` was rejected for the same reason: it accrues while the state HOLDS,
  so its delta says the state lingered, not that the encoder is still saturated.
- **Clean**: a FRESH loss < 3 %, a KNOWN round trip < 350 ms, an encoder that is not limited (a
  lingering `cpu` counts as not limited once the encoder is under 30 % busy, `CPU_ENCODE_SHARE_CLEAR`),
  and an estimate that is absent or either carries the rung above OR stands 1.3 times above the
  bitrate actually sent (`HEADROOM_CLIMB`). **Three consecutive clean samples climb ONE rung.** The headroom clause is
  measured, not argued: the rig's cheap synthetic scene sent ~670 kb/s at 480p, the estimate
  followed what was sent, and the call never reached 720p's 1.2 Mb/s need. A full link reads an
  estimate close to what is sent (ratio ~1), so it never qualifies on headroom.
- **A stale `bandwidth` does not pin a call.** After a camera switch (and an off/on), Chrome went on
  reporting `qualityLimitationReason=bandwidth` for the whole call at ~700 kb/s sent against a
  2.97 Mb/s estimate: libwebrtc's start-up adaptation, not the link (rig trace, 2026-10-21). So
  `bandwidth` blocks a climb only while the estimate does not show BOTH the rung above's need and
  headroom over what is sent; it still drops a rung whenever the estimate is under the current
  rung's need.
- **A failed probe doubles the price of the next one**: a drop within 15 samples (~30 s,
  `PROBE_WATCH`) of a climb doubles the clean samples needed to climb into that rung again (up to 48,
  ~96 s). The watch was five samples in the first draft, and a link that held 720p for ~16 s cycled
  every ~20 s at an unchanged price (review of #2173); a simulation test now runs that link for 300
  samples and asserts a handful of climbs, each further apart than the last.
- **A RELAYED call is capped at `480p30`** (`CALL_VIDEO_RELAY_TOP_RUNG`): when the selected pair's
  local or remote candidate is `relay`, the media crosses our TURN server, whose traffic is billed;
  a ladder above the cap is brought down at once (`cause: relay` on the line) and never climbs past
  it while the pair stays relayed.
- **Counted, never timed.** A camera that is off sends nothing and is no evidence: both streaks
  break and nothing moves, and the 2 s timer is NOT re-armed while the sender has no track - turning
  the camera back on resumes it from a new baseline. The sample read across a change is never judged
  (it mixes two encodings).
- **`degradationPreference` is left unset, deliberately.** Two controllers would then move the same
  picture: libwebrtc's own adaptation (inside the ceiling the rung sets) and this ladder (the
  ceiling). Setting `maintain-resolution` or `maintain-framerate` would change what libwebrtc does
  inside a rung and is a separate decision; the ladder's start line logs the value the sender
  carries (`degradationPreference=unset` expected), and reading VQ checks it on each phone.
- **Why the estimate alone never drops a rung.** A still scene encodes far under its ceiling, and
  libwebrtc's estimate seldom grows much past what is sent: a low estimate is then the SCENE. Only
  the encoder saying it had to shrink for want of bandwidth, or the peer reporting loss, or a round
  trip that says the path is queueing, is evidence about the link. The same fact sets the needs: each
  rung's need is at most the ceiling of the rung below, so a link that fills a ceiling qualifies for
  the next rung up.
- **Every change costs a key frame** (VP8 restarts on a new resolution) - one more reason the
  climb is slow and the probe price doubles.
- **The log** (`[Call]`): `video quality ladder starts on 480p30 (degradationPreference=unset)`
  once, then one line per change, naming its evidence -
  `video quality up 480p30 -> 720p30 after 3 clean samples (loss=0% rtt=40ms limit=none avail=2600kbps sent=900kbps enc=6%)`,
  `video quality down 720p30 -> 360p15 after a severe sample, the climb into 720p30 failed - the next one needs 6 clean samples (...)`;
  then `video sender on <rung> (...)`. Nothing per sample. A WARN, ONCE per ladder, if the peer sends
  no fresh loss figure for five samples (the ladder then holds and cannot climb); a WARN, once, if
  `getStats` fails; an ERROR and the ladder STOPS if the engine refuses `setParameters` - there is no
  other way to set a rung, so nothing else is tried. Refused at the START (before negotiation), the
  line is `video quality ladder not started: the sender refused 480p30`, and reading VQ looks for
  it. A refusal leaves the reduced-picture flag as the sender still is: the encodings did not change.
- **The screen** says _"Votre vidéo est envoyée en qualité réduite (connexion ou appareil saturé)"_
  under the status line while this side's camera is on and the ladder stands at `360p15` or below
  (`CallService.videoSendReduced`, `CALL_VIDEO_REDUCED_FROM_RUNG`). It speaks of THIS side's
  picture only: the peer's ladder is the peer's.
- **E2E unchanged.** VP8 only, the 10-byte key-frame / 3-byte interframe clear header bound as AAD:
  the header layout does not depend on the size (a VP8 key frame carries a 14-bit width and height,
  1280x720 fits), and the worker encrypts any length - a 720p key frame is only a larger
  ciphertext. The `video` rig row decrypts every frame at 720p with 0 failures.

**Measured in the rig, 2026-10-21** (Chrome 155 to Chrome 155 on the bench desktop, Chrome's fake
camera at 30 fps - a synthetic pattern that compresses far better than a face, so the BITRATES are
low and only the shape and the encode cost carry over; 34 s a row; `encode ms/frame` is libwebrtc's
`totalEncodeTime / framesEncoded`, the encoder's wall time, which can understate CPU when libvpx
threads):

| Row                       | Verdict           | Sent (ladder)                          | Decoded             | Key frames | Encode ms/frame (% of a core)                          |
| ------------------------- | ----------------- | -------------------------------------- | ------------------- | ---------- | ------------------------------------------------------ |
| `video`                   | PASS              | 1280x720, 914 kb/s (480p30 -> 720p30)  | 29.8 fps, 0 freezes | 5          | 1.71 (5.1)                                             |
| `video-camera-late`       | PASS              | 1280x720, 885 kb/s (480p30 -> 720p30)  | 28.7 fps, 0 freezes | 3          | 10.46 (30.0) - host noise, 1.43-1.48 in two other runs |
| `video-switch`            | PASS              | 1280x720, 1031 kb/s (480p30 -> 720p30) | 29.8 fps, 0 freezes | 3          | 3.26 (9.7)                                             |
| `video-off-on`            | PASS              | 1280x720, 985 kb/s (480p30 -> 720p30)  | 29.8 fps, 0 freezes | 3          | 1.89 (5.7)                                             |
| `video-rung-720p` (held)  | experiment        | 1280x720, 977 kb/s                     | 29.9 fps            | 4          | 1.58 (4.7); 1.71 in run 1                              |
| `video-rung-480p` (held)  | experiment        | 853x480, 610 kb/s                      | 29.9 fps            | 4          | 1.17 (3.5); 1.74 in run 1                              |
| `video-rung-360p` (held)  | experiment        | 640x360, 476 kb/s                      | 30 fps              | 3          | 0.96 (2.9); 1.03 in run 1                              |
| `video-whole-frame`       | experiment        | 1280x720                               | 29.9 fps            | **537**    | -                                                      |
| `fault-video-bare-sender` | fails, as it must | -                                      | 0 frames, 112 PLI   | 0          | -                                                      |

Every row decrypts every frame it receives (decrypt-failed 0 on the gated rows); audio unchanged
(match 0.97-0.98, LSD 3.92-3.95 dB). **Read of the cost:** on a desktop CPU, 720p costs ~1.3-1.5x
the encode time of 480p and stays near 5 % of one core; the run-to-run spread (two Chromes encoding
on one host) is as large as the difference between rungs, so the rig says "no cliff", not a number
to carry to a phone. **The phone cost is owed** (below): libvpx is software on the iPhone, and the
Mi 9T may or may not get a hardware VP8 encoder in its WebView (`enc=` on the log line says which).
**Two things the first run found, both fixed before this table:** the switch and off/on rows never
climbed (the headroom clause and the stale-`bandwidth` clause above), and the `video` row's key
frames reached the old bound of 5, since each rung change costs one: `video-keyframes` is now 8, still
two orders of magnitude under the 537 of a header that is not readable.
**Re-run after the review fixes (2026-10-21, same rows):** the ladder's shape held on every row -
each climbed `480p30 -> 720p30` once, key frames 3-5, decrypt-failed 0 - but the host sat at 100 %
CPU from parallel jobs (measured with no rig running), and `video-switch` / `video-off-on` fell
under the 27 fps bound together with the HELD `video-rung-480p` control, which runs no ladder at all,
and an audio concealment bound. That is the host, not the change; the table above is the quiet-host
run.

**What the rig cannot show.** The DROP: the rig impairs at the receiver TRANSFORM (frames), not on
the wire, so libwebrtc's congestion controller and the peer's loss report never see it. The downward
path is proven by the unit tests (`callVideoQuality.test.ts`: every threshold, the streaks, the
severe drop, the probe price, the cap) and by the service tests on fake stats
(`CallService.p2p.test.ts`, "the quality ladder") - and it is owed on the phones, below.

### Measuring it on the phones (owed: device-verification VQ)

The reading agent runs this on both bench phones against a desktop Chrome
(`bun tools/cross-client-harness/callpeer.mjs --browser w3 --launch --dial --video --seconds 300 --hangup`),
records the numbers in [device-readings-2026-10](../../device-readings-2026-10.md), and the verdict
in [device-verification VQ](../../device-verification.md#vq-call-video-at-720p-and-its-quality-ladder---owed-on-both-phones-mi-9t-iphone-12).

1. **The climb.** Good Wi-Fi, phone screen on, the call screen up. First record three lines: the
   size the camera really captures (`[Call] camera captures WxH at F fps (user)` - 720x1280 or
   1280x720 expected; anything smaller means the constraints did not reach 720p), the
   `video quality ladder starts on 480p30 (degradationPreference=unset)` line (any other value means
   a second controller is set), and the ABSENCE of `video quality ladder not started`. Expect `video quality up 480p30 -> 720p30`
   within ~10 s of `connected`, then `callpeer`'s received picture at 1280x720 (or 720x1280), ~30 fps,
   freezes 0. Each conclusive path check logs `video ... send=... enc=<encoder> encode_ms=<mean>`:
   record `enc` (software `libvpx`, or a hardware encoder) on each phone.
2. **The cost, per rung, 5 minutes each, the same scene** (the phone propped, the front camera on a
   face or a busy room, never a blank wall). Four runs per phone: an AUDIO call (the baseline), a
   video call at 720p, at 480p, at 360p. Read every 10 s:
   - **Mi 9T** (adb): `adb shell top -b -n 1 -m 15` - the app process AND the WebView renderer
     (`com.google.android.webview:sandboxed_process*`), where WebRTC encodes; `adb shell dumpsys
     thermalservice` (the throttling status and the skin / CPU temperatures); `adb shell dumpsys battery`
     (`temperature` in tenths of a degree, `level`).
   - **iPhone 12** (no adb): the app's own `encode_ms` and `limit=` lines from the in-app log, and the
     process CPU from `pymobiledevice3 developer dvt sysmon process single` (filter the Canari process
     AND `com.apple.WebKit.GPU` / `com.apple.WebKit.WebContent`, where WebKit runs WebRTC - read
     `--help` first, the flags move between versions) and the battery temperature from
     `pymobiledevice3 diagnostics battery single` (`Temperature`, hundredths of a degree). The thermal
     STATE is not readable from outside; a "the iPhone is hot" banner or the screen dimming is
     recorded as seen.
   - **Holding a rung**: the ladder holds 720p on a clean link by itself. For 480p and 360p, throttle
     the PHONE's uplink so the ladder settles there (step 3): ~1 Mb/s holds `480p30`, ~500 kb/s holds
     `360p30`. On the Mi 9T, a rung can also be held over CDP (dev builds are inspectable): track
     the page's peer connections as `callpeer.mjs` does, then `setParameters` on the video sender
     with that rung's values - the ladder re-applies only on a CHANGE, and a clean link at the top
     makes none.
   - **The verdict per rung**: CPU (% of the app's processes), the temperature after 5 minutes, the
     battery % spent, and whether `limit=cpu` or a `video quality down ... limit=cpu` line appeared.
     720p is acceptable on a phone if it holds 30 fps with no `cpu` limit for 5 minutes and its
     temperature rise stays within a few degrees of the 480p run; otherwise the reading says so and
     the start rung or the top rung is revisited (a constant here, not a redesign).
3. **The drop and the return.** Throttle the phone during a call:
   - **iPhone**: Settings > Developer > Network Link Conditioner (present while the developer image
     is mounted, as it is for WebDriverAgent): "3G", then "Very Bad Network", then a custom profile
     (uplink 500 kb/s, 5 % loss, 300 ms delay).
   - **Mi 9T**: Wi-Fi through the bench PC's mobile hotspot, shaped there (Windows `clumsy`: drop
     10 % / lag 400 ms; a bandwidth cap if the shaper has one).
   - Expect a `video quality down` line within ~4 s (two 2 s samples, or one severe), naming its
     evidence; the reduced-picture notice at `360p15` and below; no freeze longer than the drop
     itself (`callpeer`'s `freezes`). Lift the throttle: one rung climbed per ~8 s, and a climb that
     fails at once doubles the next one's price (the line says so).

## The call UI: the whole screen, or a bar at the top (2026-10-19)

**The user's verdict** (2026-10-19): *"l'UI de l'appel telephonique (surtout audio seul) est nulle,
inadaptee sur mobile ... Sur un Messenger, soit ca fait toute l'interface, soit ca fait un bandeau
en haut, pas cette espece de modal qui en plus est sur ou sous le reste de l'interface."* And from
the iPhone the same day (CALL-IOS-HANGUP, P1): the docked card's mute, speaker and hang-up sat UNDER
the native glass tab bar - the red glyph visible through the glass, no tap reaching it - so the call
could only be ended from the other phone. A native view is drawn above the whole WebView, so no
z-index can lift a web control over it.

**Two shapes, one flag** (`stores/callView.svelte.ts`, `minimised`):

| Shape | Component | Where it lives | Why it cannot be covered |
|---|---|---|---|
| Full screen: avatar, name, status/timer, 64px controls under the thumb (mute, speaker on the apps, hang-up; decline/accept when ringing), the E2E line, a chevron to minimise | `chat/CallOverlay.svelte` | portalled to the body, `fixed inset-0`, `--z-call`, safe-area padding on all four sides | it joins `coversScreen`, which HIDES the native tab bar and the native glass pieces; `--z-call` is above every sheet, modal, toast and confirmation |
| A slim bar: "Bob · 02:13", a tap returns to the full screen, mute and hang-up on the bar (decline/accept when ringing) | `layout/CallBanner.svelte` | a ROW of the root layout's banner column, in flow, under the status bar | it pushes the page down rather than covering it (the column publishes `--app-banner-height`), and nothing native is drawn above the content's top edge - the glass pieces follow their web twins down |

Every call opens full screen (an incoming ring too, on every route: the compact incoming toast and
its `--z-call-notice` rung are gone). **The system Back, Escape, the chevron and the bar's expand
all MINIMISE through ONE path** - the binder's `dismissFromUi()` (`bindHistoryOverlay`), so a
minimise from the UI leaves a ghost entry the next expand REUSES; a direct `callView.minimise()`
from a button would leave the history stack one entry deeper per cycle (the review of #2138 found it;
`CallOverlay.svelte.test.ts` counts the depth and `history.length` over two cycles). No gesture ends
a call. Measured in Chromium at 390x844 (touch) and 1280x800, on `/legal/privacy`
with a stand-in `CallService` (no local estate, no account): the bar is 52px at the top of the
content under the environment banner, the page starts below it, and `elementFromPoint` at the
centre of each of its three controls lands on that control (44x44 each on touch). A conversation
was NOT rendered under the bar (no signed-in account here) - `ChatArea`'s header is in flow inside
`main`, so it is pushed like any page; **owed: one look on each phone with a conversation open.**

**Who is on the other end** is read from the CALL's conversation (`utils/chat/callPeers.ts`,
`CallService.currentGroupId`), never from the one on screen: once the app can be browsed under the
bar, `currentConvo` is whatever was opened last, and the old overlay would have renamed the call
after it.

**What the surfaces say** is one `CallStatusKind` (`callStatusKind`): `ringing`, `incoming`,
`connecting` (the callee is `incall` from the tap, seconds before any sound), `live` (the timer),
`reconnecting` ("Reconnexion...", `CallService.reconnecting` - the ONE flag the CALL-WIFI resume
writes from signalling lost, peer away and ICE state; the UI only reads it, and only once `connectedAt`
is set), `ended` ("Appel termine ·
02:13").

### Which layer the call is on, and what it may never cover

**The full screen has its own rung, `--z-call` (330), ABOVE the whole overlay stack (200-309, `utils/overlayStack.ts`), confirmations included.**
A call that rings while a "sign out?" or "delete?" confirmation is open must still be answerable;
the confirmation is not lost - minimise the call and it is there, unchanged. Sharing 320 with
`ModalOverlay` (then on a fixed rung of its own) would have left the winner to DOM order, which is exactly the "on or under the rest"
the user reported.

**The PIN lock is never covered, and it is not by a z-index.** `PinModal` is an overlay on the stack (under 310),
below the call - so while it is up (`ChatBackgroundService` -> `callView.setLocked(showPinModal)`)
the full screen STEPS BACK and the call is the top bar, which is in flow and covers nothing; it comes
back when the PIN is entered. A ring on a locked app is still answerable from the bar - the device is
not unlocked by it, and the conversation behind stays sealed.

### The bar is never under a layer (CALL-BAR-COVERED, 2026-10-19)

**Read on both phones (`1.3.0-alpha.2`):** with the new-post composer (a modal, 280) or its camera
(a viewer, 300) open, the bar - a row of the banner column at `--z-banner` (120) - was under that
layer, `elementFromPoint` at its hang-up returned the camera's video, and the call could not be
ended until the layer closed.

**THE RULE: while a call bar is up, nothing that covers the screen covers the bar.** `CallBanner`
sets `data-call-bar` on the root, and `app.css` then:

1. lifts the banner column (`.app-banner-column`) to `--z-call` - above every sheet, modal, viewer
   and confirmation (the full screen, which also takes `--z-call`, is never up at the same time);
2. pushes every covering surface's top inset below the column: the `coversScreen` action marks its
   node `data-covers-screen`, and on such a node `--safe-area-inset-top` reads `--app-cover-top`
   (status bar + `--app-banner-height`, resolved on the root). The surface still fills the screen
   behind the bar; its OWN top controls (the camera's close, a phone-full modal's title) move below
   it, as under a phone's in-call status bar. Every top control reads `--safe-area-inset-top`, never
   `env()`, which is what makes one variable enough;
3. gives the camera TAB (`fullscreen-place-open`, which runs under the status bar) its top padding
   back, or the bar would sit under the notch.

So a NEW covering surface is covered by the rule if it uses `coversScreen` and a rung below
`--z-call`. `styles/callBarLayer.test.ts` fails on a covering file naming a rung at or above
`--z-call`, on a component reading `env(safe-area-inset-top)`, and on any of the three rules gone.
Measured in Chromium at 390x844 (touch) and 1280x800 with a stand-in `CallService` and a stand-in
viewer-rung layer marked `data-covers-screen`: `elementFromPoint` at the centre of each of the bar's
three controls lands on that control, and the layer's top control moves from y = 12 to y = 64 (the
52px bar + its own 12px). With `data-call-bar` removed, the same probe on hang-up lands on the layer.
**Owed: one look on each phone** with the composer and the camera open during a call.

**The OS banner on top of the ring (CALL-OS-BANNER, iPhone, same reading).** In the foreground the
ring is already the whole screen, and an "Appel entrant" OS notification was drawn over it. The local
notification (`useNotifications.notifyIncomingCall`) is now DEFERRED while the page is visible:
posted if the app leaves the screen while the call still rings, dropped when the ring ends; logged
`[NOTIF] incoming call in <group> rings in-app - no OS notification while the app is on screen`.
If a banner still shows in the foreground on the next reading, it is not this path - see
[backlog](../../backlog.d/group-calls-roster-resume-and-ios-ring.md#p3---ios-a-foreground-ring-flashes-the-callkit-banner-over-the-in-app-ring-because-the-server-still-sends-the-voip-push).

### One call screen on every platform (2026-10-23)

**The request** (user): *"la parite, au moins en apparence, sur toutes les plateformes pour les appels. Un affichage plein ecran avec le nom, la photo et les boutons pour decrocher/decliner ... comme une application d'appel (Messenger, WhatsApp)."*

**The audit found the structure already there** (`CallOverlay` is full screen with safe-area padding, name, avatar, decline/accept, mute, hang-up, timer, on web and in both apps, because the apps embed the same frontend). What was missing was the LOOK, and the three surfaces speaking one language:

| Moment | In-app screen (web, Android, iPhone) | Android native ring (CallStyle + full-screen intent) | iPhone native ring |
|---|---|---|---|
| Incoming | name, photo, "Appel audio" / "Appel vidéo" ([2026-11-01](#the-incoming-call-screen-in-canaris-look-owner-2026-11-01)), **Refuser (red, left) - Accepter (green, right)** | the system CallStyle: Decline left, Answer right; on a locked phone `IncomingCallActivity`, the same screen as in-app | generic alert until the native ring (another work package) ships; CallKit's own screen, once it does, is decline left, accept right |
| Outgoing | name, photo, **"Appel..." / "Calling..."** (was "Sonnerie..." / "Ringing..."), mute, hang-up | - | - |
| In call | name, photo, `mm:ss`, mute, camera, speaker (apps only), hang-up | the ongoing CallStyle with the same "Calling..." text while dialling (it reads the same `call_ringing_label`) | - |

What changed: the other person's photo, blown up, blurred and dimmed, is the backdrop of an audio screen (the SAME `Avatar` component, so one cache and one fallback; with no photo it is the dark initials tile; hidden from assistive tech; absent over a video picture). The avatar is larger (128 px, 176 px from `md`), the name is `text-3xl`, and the accept and decline buttons take two tokens, `--color-call-accept` and `--color-call-decline`, fixed in both themes like `cn-scrim`. An incoming ring after a notification tap is the same screen: every call opens full screen, on any route. Calls are 1:1 (a group has no call), so there is no group screen to draw. No control depends on the keyboard, and `motion-safe` gates the ringing halo.

`CallOverlay.svelte.test.ts` ("the screen every platform shows") pins the name, the backdrop, decline-before-accept DOM order, the tokens, "Calling..." and the absence of Accept on an outgoing call.

**Rendered in Chromium** with a stand-in `CallService` on a public route (no estate, no account, so the photo is the initials tile): [incoming at 390x844](assets/call-screen-incoming-390.png), [in call at 390x844](assets/call-screen-live-390.png), [calling at 1280x800](assets/call-screen-calling-1280.png) (the desktop screen is the whole window, as on Messenger web). **Owed to a phone:** a REAL photo behind the blur on the Mi 9T and the iPhone (WebKit's `blur-3xl` on a scaled element is the cost to read), the safe-area on the notch, and the Android speaker button in the screenshot's place.

### The incoming-call screen, in Canari's look (owner, 2026-11-01)

**The request** (owner): *"L'ecran quand on nous appelle est assez moche, avec juste deux gros carres vert et rouge. Refais tout : quelque chose de joli avec ecrit Appel video ou Appel audio, la photo et le nom, dans la belle identite visuelle de Canari."* The squares were Android's locked-phone screen (`IncomingCallActivity`: two flat `Button`s with `setBackgroundColor`); the in-app ring already had round buttons but said only "Appel entrant". Both now draw ONE screen, top to bottom:

| Piece | In-app (`CallOverlay.svelte`, `isIncoming`) | Android locked phone (`IncomingCallActivity.drawScreen`) |
|---|---|---|
| Backdrop | Canari's night gradient `from-cn-ink to-cn-scrim`, the caller's photo blurred over it (as before), a veil, and a `cn-yellow/15` glow behind the face (ring only) | the same gradient (`call_screen_top/bottom`), the ORIGINAL photo blurred by `RenderEffect` (API 31+; the gradient alone below), the same veil and radial yellow glow. The photo is `callScreenPhoto`: the cached avatar FILE decoded uncropped and sampled to the screen's short edge, off the main thread - never the notification icon, which is circle-cropped at icon size and would blur into a disc with transparent corners and upscale the face. With no readable original the icon is the face and there is no backdrop |
| Photo | 144 px (192 from `md`), a `cn-yellow/60` ring, initials tile until/without a photo | 144dp, the same yellow ring, initials (`initialsOf`) until the photo; the Canari mark for a caller this phone never named |
| Halo | two `cn-yellow` halos, `animate-call-halo` and `animate-call-halo-late` (2.4 s, scale 1 -> 1.45, fade; the second 1.2 s behind), `motion-safe` only | the same two halos (`HALO_MS`, `HALO_SCALE`), skipped when the phone's animations are off (`ValueAnimator.areAnimatorsEnabled`) |
| Name, kind | `text-3xl` name, then a pill: `Phone` + "Appel audio" or `Video` + "Appel vidéo" (`call_audio_only_label`, `chat_video_call_label`) | 32sp name, the same pill (`call_screen_kind_audio` / `_video`, app locale) |
| Actions | Refuser (red, `PhoneOff`) left, Accepter (green, `Phone`, or `Video` for a video call) right, 64 px discs, labels under, a coloured shadow | the same order and colours (`call_decline`, `call_accept`), 72dp discs with a ripple, Material glyphs (`ic_call_decline`, `ic_call_answer`, `ic_call_answer_video`), labels under, above the navigation bar's inset |

The Android colours - the white inks over the screen included (`call_on_screen*`, `call_pill_*`, `call_ripple`) - are `res/values/colors.xml` entries that name their `app.css` twin; the screen is dark in both themes, like `cn-scrim`, so they have no night variant. The ring's `call-status` line is gone (the kind pill replaces it, and the live region still announces "Appel entrant"), so `call_incoming_video_label` was deleted; `IncomingCallActivity.intentFor` now takes `hasVideo` instead of the notification's body text. The CallStyle notification itself is the system's and was not touched; the iPhone's lock screen is CallKit's and cannot be drawn.

`CallOverlay.svelte.test.ts` ("the incoming-call screen") pins the audio and video subtitles and glyphs, the name after the photo, the initials fallback, the halo and glow on a ring only, and that Accept and Decline call `acceptCall` and `endCall`. **Rendered in Chromium** at 390x844 with a stand-in `CallService` (no account, so the initials tile): [audio](assets/call-screen-incoming-390.png), [video](assets/call-screen-incoming-video-390.png); light and dark render the same, by design. **Owed to a phone:** the locked-phone ring on the Mi 9T (photo, blur, halo, both buttons, the gesture-bar inset, a caller never named), and the in-app ring on the iPhone 12 (a real photo behind the blur, the halo's cost in WebKit, the notch).

### Ringing, announcing, hearing

- **The ring is an `alertdialog` with focus on Accept** (`preventScroll`); once answered it is a
  plain `dialog`. ONE `role="status"` region, outside the full screen so it survives a minimise,
  announces each state change - "Appel connecte" rather than the timer, which would speak every second.
- **A refused voice says so.** A WebView may refuse `play()` without a gesture (`NotAllowedError`);
  the voice usually arrives seconds after the last tap. `utils/callVoice.ts` tells that refusal from
  any other failure, the screen and the bar say "Toucher pour entendre", and the NEXT pointer event
  anywhere (or the Accept tap, which primes the sink) starts it. Logged: `[Call] WARN voice refused
  without a gesture (<why>) - waiting for a tap`.
- **A second call while one is up is answered BUSY** (a typed frame, never a hangup, which would reach
  the whole conversation); see [the call record](#the-call-record-one-writer-a-typed-reason-2026-10-27).
  Logged: `[Call] invite <callId> in <groupId> meets state=... call=...`
  (`CallService.p2p.test.ts`, "a second call while one is up").
- **The 64px controls are size-checked on the RENDERED screen**, not by `iconButtonScale.test.ts`:
  they are drawn by a snippet that markup scan cannot see through. `CallOverlay.svelte.test.ts`
  holds every button of the ring and of the call to `ui-icon-button` or `size-16`; the bar's buttons
  are plain markup and stay under the scan.

### The caller's ringback (2026-10-31)

**Before it, the caller heard nothing** between the dial tap and the answer: the screen said
"Appel..." and no sound said the other phone rang (read in `CallService` and `CallOverlay`: no
element, no tone on the `calling` side). The owner asked for one *"mieux qu'une tonalite de
telephone, dans le style d'un canari qui chante"*.

- **The sound.** `RINGBACK_PHRASE` in [soundPalette.ts](../../../../frontend/src/lib/utils/soundPalette.ts):
  a soft roll of six quick rising syllables (1350 -> 1810 Hz) and two slower falling whistles
  (2150 -> 1600 Hz, a faint octave partial), below the notification trills so it never gets shrill
  over a minute of ringing. Rendered by `bun tools/notification-sounds/render.mjs` into
  `frontend/static/sounds/canari_ringback.wav`: ONE loop of exactly `RINGBACK_PERIOD_S` = 4 s (the
  phrase, its small room, then silence - 1.2 s of phrase, its room fading under it, then about 2 s of
pause, a phone's rhythm),
  loudest peak -14 dBFS, 11 dB under the notifications. `--check` covers it like the three channel
  sounds (`notificationSoundsDrift.test.ts`).
- **What drives it: state, not a timer.** `CallService.ringingOut` is written by `syncRingingOut(why)`
  from three facts - the caller's ring window is open (set in `armRingTimer('calling')`, i.e. once
  the invite has left), nobody answered (`peerArrived`), and the state is still `calling`. It moves
  at the invite, at `PeerReady` (answered), at `endCall` (declined, busy, cancelled, not answered,
  setup failed - the outcome is the reason) and at any state change (the backstop). Each move is
  logged: `[Call] ringback starts - the invite left (call=...)`, `[Call] ringback stops - the call
  ends (outcome=declined) (call=...)`. Never `true` on the callee: only the caller opens that window.
- **What plays it.** `CallOverlay` mounts a second hidden `<audio>` beside the voice sink and hands it
  to [callRingback.ts](../../../../frontend/src/lib/utils/callRingback.ts): `start` / `stop` follow
  `ringingOut`; the element's own `loop` repeats the file. `prime` - a muted play paused at once -
  runs inside the dialling tap (the overlay mounts within it) - NOT on Android, whose WebView plays
  without a gesture and where a muted play before the microphone is held would open a MEDIA-usage
  stream on the loudspeaker - so the `play()` seconds later is not
  refused by a WebView's gesture rule; a refusal still says `[Call] WARN ringback refused without a
  gesture`. Logged: `ringback primed`, `ringback playing (...)`, `ringback stopped (...)`.
- **The output.** The microphone is held BEFORE the invite (`setupMedia`), so on Android the
  ongoing-call service already holds the call's communication route when the ringback starts, and
  the WebView plays in communication mode: earpiece, or the speaker / headset the route says. On the
  iPhone the ringback element takes the same label-matched `setSinkId` as the voice. It is an output
  only: never added to a peer connection, and it stops at the pairing, before any media can flow.
- **Pinned by** `CallService.p2p.test.ts` ("the caller's ringback and the app's sound gate": start at
  the invite; stop on answer, decline, busy, cancel, setup failure, window closed; never on the
  callee) and `callRingback.test.ts` (loop, start, stop, a stop racing a pending `play()`, prime).
- **Owed on the bench phones:** heard on the Mi 9T and the iPhone 12 placing a call: (1) it starts
  within a second of "Appel...", (2) it comes out of the EARPIECE at a comfortable level and moves to
  the loudspeaker with the speaker button, (3) it stops the instant the other side answers or
  declines, (4) `adb shell dumpsys audio` during the ring shows the ringback's track with usage
  `VOICE_COMMUNICATION` (if it reads `MEDIA`, it is on the media volume through the speaker, and the
  route must be applied to it natively), (5) the callee hears nothing of it.

### The incoming ring: Canari's own (owner, 2026-11-01)

**The decision.** Canari rings with its own tone, "C1" - two canaries, the second a third below,
resolving on a chord, one 5 s loop - chosen by the owner from five rendered candidates. It is defined
once (`RING_PHRASE`, [sounds](../sounds.md#the-incoming-ring---c1-owners-choice-2026-11-01)) and
rendered by `tools/notification-sounds/render.mjs` for every surface:

| Surface | What rings | Where |
| --- | --- | --- |
| Android, app closed or locked (the native ring) | the CallStyle ring on channel `canari_calls_v3`, `FLAG_INSISTENT`, so the channel's sound loops | `res/raw/canari_ring.wav` |
| Android, app ON SCREEN (the page's incoming screen) | `CallRingPlayer.kt`: a looping `MediaPlayer`, `USAGE_NOTIFICATION_RINGTONE`, transient audio focus; off screen it hands the call to the native ring above | the same file |
| iPhone, CallKit (VoIP push or FCM ring) | `CXProviderConfiguration.ringtoneSound` | `gen/apple/CallSounds/canari_ring_callkit.wav` (25 s, CallKit repeats it) |
| iPhone open app, web, desktop | the shared tone output, the file looped by its `AudioBufferSourceNode` at -9 dB (`RING_IN_APP_GAIN`) | `static/sounds/canari_ring.wav` |

**The Android channel moved to a new id.** A channel's sound is immutable once created, so
`canari_calls` (the system default ringtone) is deleted at startup and `canari_calls_v2` is created
with the ring, the bypass-DND request, the ringtone usage and the vibration pattern
(`IncomingRing.VIBRATION_PATTERN`). The user can still choose another sound in its settings.
**What the user set on the old channel is read and logged before the delete**
(`supersededCallsChannel`: `importance=... canBypassDnd=... shouldVibrate=... silent=...
lockscreenVisibility=... showBadge=...`): the IMPORTANCE, the vibration, the lock-screen visibility
and the badge are carried (`IncomingRing.inheritedImportance` - a channel turned off, `NONE`, stays
off; a fresh install gets `HIGH`), and a sound the user set to None STAYS None. **"Override Do Not
Disturb" cannot be carried**: only the user grants it. When the old channel had it, native records
the ask; once the user is in (logged in and past the PIN - never on the login screen) the page reads
it (`canariCall.isDndRegrantOwed()`) and shows a toast (`call_dnd_regrant_message`, fr+en) whose
button opens the channel's settings (`openCallChannelSettings()`). Only the user's ANSWER clears it
(`dndRegrantAnswered('settings' | 'dismissed')`, the button or the close button) - or the new
channel already overriding Do Not Disturb, granted by hand, which drops the ask unasked. A toast that
only timed out may never have been seen, and is shown again at the next LAUNCH, never on every page
load (`IncomingRing.dndAsk`, pinned by `IncomingRingTest.kt`).
`IncomingRingTest.kt` holds the ids and the inheritance; `notificationChannels.test.ts`,
`callsCompiled.test.ts` and `androidCallRing.test.ts` hold the Kotlin, the TypeScript twin and the
file together.

**The in-app ring is no longer a media-volume beep** (the owner's first production call,
2026-10-30: WebAudio tones on the MEDIA stream, silent with the media volume down, loud in silent
mode, one vibration). [callRing.ts](../../../../frontend/src/lib/utils/callRing.ts) owns it, driven
by `ChatBackgroundService` from the incoming state:
- **Android** rings NATIVELY through the bridge, `canariCall.ringStart(json)` - `{callId, groupId,
  callerId, hasVideo, appSounds}` - and `ringStop(callId, reason)`
  ([CallBridge.kt](../../../../frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/CallBridge.kt)):
  the RINGTONE stream at the ringer volume, with transient audio focus (`AUDIOFOCUS_GAIN_TRANSIENT`
  with the ringtone attributes, so music pauses; abandoned at the stop), the phone's state honoured as
  the system ring does (`IncomingRing.plan`: silent rings nothing, vibrate only vibrates, ANOTHER CALL
  in progress - `audio.mode != MODE_NORMAL` - only vibrates), a vibration that REPEATS until the ring
  stops. The app's own "sounds" setting off leaves the vibration. It does NOT read the calls
  channel's importance: a user who turned the channel down still hears the open app ring, as the
  dialler's own incoming screen does. Its state is a fact of the process
  (`CallRingPlayer.ringingCallId`), so `CallSoundHold` posts a banner silent while it rings. While it
  rings the activity keeps the screen on (`FLAG_KEEP_SCREEN_ON`), so the screen goes off only by the
  user's hand.
- **ONE ring per call, and a closed call never rings again: [RingSequencer](../../../../frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/call/RingSequencer.kt).**
  The in-app player and the native CallStyle ring share ONE state, every transition under its lock
  (review of #2877, which found every defect between two states that used to be kept apart):
  - a start is refused off screen (`start refused`, which also refuses one that raced `onStop`) and
    the native ring is posted instead, from a worker thread - the post reads the caller's name and
    fetches the photo (Keystore, HTTP), so never on the main thread; a throw there is caught at the top
    of the thread and logged at ERROR (the claim is already released), never a dead process
    mid-ring;
  - the in-app start takes the call from a native ring IN THE SAME CRITICAL SECTION as the cancel,
    and the native post claims the call and calls `notify` in ONE critical section
    (`claimNative`): a `call_ring` post landing after the in-app ring started is refused (`native
    ring REFUSED: ... rings in the app`), never left as a second ring; the photo's re-post too;
  - a call is CLOSED - and refused by both rings from then on - when it is ANSWERED on the native ring
    (`CallRingAnswer.takeAnswer`), ENDED (`call_ring_end`, a decline, the 60 s timeout, the MLS
    end, the page's `ringStop`) or SILENCED (the power button). Before, answering on the native ring
    rang the app: the resume's `canari:foreground` restarted the page's ring after the answer. The
    same set refuses a stale incoming state after Doze and a late FCM redelivery;
  - the second call silences the first - releasing its audio focus - before it plays.
- A build without the bridge rings NOTHING in the open app and says so at error level
  (`console.error`, `[Call] this Android build has no canariCall bridge`): the server's `call_ring`
  still rings it natively, and a media-volume beep in its place would only hide the defect.
- **Everywhere else** the tone output plays the file, looped by the node itself (no timer); `stop()`
  ends it, which suspends the output as any tone does. The file is decoded once per page by an
  `OfflineAudioContext`, which opens no device.
- **Leaving the screen** releases the output, and what rings then is per platform:
  - **Android, Home or another app**: `MainActivity.onStop` -> `RingSequencer.leftScreen` stops the
    player and posts the native CallStyle ring from the facts `ringStart` carried - it loops on the
    channel, with Answer, Decline and the lock-screen screen, until answered, declined or ended.
    Before this a Home press during the ring left the call SILENT with no notification at all:
    Android's WebView never reports `hidden`, so the page's deferred notice never posts there.
  - **Android, the power button** (decided in the third review of #2877, matching the system
    dialler): `onStop` finds the display not interactive (`PowerManager.isInteractive`) and silences
    the RINGER, not the call. The call is `SILENCED` - it never rings again, neither in the app nor
    natively - and keeps a SILENT native notification (`setSilent`, no `FLAG_INSISTENT`, NO
    full-screen intent, so the classic Answer / Decline layout rather than CallStyle, which Android
    refuses without one): the locked phone shows the call and can answer or decline it from the lock
    screen. Back on screen the page shows it, answerable, silent.
  - **iPhone (open app), web, desktop**: the tone output closes and `notifyIncomingCall`'s deferred
    notice posts ONE OS notification - ONE sound. A minimised desktop window or a background browser
    tab used to keep hearing the repeating 2.4 s beep (a `setInterval` re-opened the output); it now
    hears that one notification. On the iPhone, a VoIP push arriving while the app is backgrounded
    still rings CallKit.
  Coming back while the call still rings starts the in-app ring again (on Android after cancelling
  the native ring of that call) - unless the return is the ANSWER on the native ring: the page sees
  the pending accept (`hasPendingCallAccept`) and does not ask, and native refuses it anyway
  (`ANSWERED`). A page loaded afresh (`pageLoaded`) closes a ring left by the page before.
- Logged: `[Call] in-app ring of <id> on the native ringtone (...)`, `... plays on the tone output`,
  `... stops (<reason>)`, `... not restarted - it was answered on the native ring`.
- Logged natively: `CallRingPlayer: start: call=... ringerMode=... audioMode=... -> sound=... vibrate=...`,
  `play: transient audio focus granted`, `play: the Canari ring plays on the ringtone stream, looped`,
  `start refused`, `native ring of call=... posted from a worker (..., silent=...)`, `native ring
  refused: call=... is ANSWERED`, `native ring REFUSED: ... rings in the app`, `closed: call=... ENDED
  - ...`, `stop: ... audio focus abandoned`. **Levels**: the refusals the design expects - a start off
  screen, the restart after a power-button silence or after an answer on the native ring, a
  redelivery of either - are INFO; a native post overlapping the in-app ring, an ENDED call asked to
  ring again, and a post that fails are WARN (ERROR for the failure itself);
  on the iPhone `[CanariCallKit] ringtone set to canari_ring_callkit.wav`. A photo fetch that fails
  on the network is a WARN; any other throw there (a fetch on the main thread) is an ERROR.
- Pinned by `RingSequencerTest.kt` (the plain JVM, the screen injected and every effect recorded in
  order: one ring at a time, the off-screen refusal, the hand-over and the return, a late native post
  refused, the power button, the answer, every end, the second call's stop before its play, a failed
  post releasing its claim), `callRing.test.ts` (native vs tone output, the facts handed to native,
  the loop, the stop releasing the output, a stop before the decode, the sounds setting, the restart
  on return through `canari:foreground` on Android and visibility on the web, NO restart after an
  answer on the native ring, the bridge-less Android build ringing nothing), `androidCallRing.test.ts`
  (only the wiring the JVM cannot see: each Android caller reaching the sequencer with its fact, the
  channel inheritance), `IncomingRingTest.kt`, `CallSoundHoldTest.kt` and
  `androidCallServiceManifest.test.ts` (the nine bridge methods).

**Verified by compiling, never by running:** the app's Kotlin, by the `Compile Android app` job of
`ci.yml` on this pull request (and by hand, `:app:compileArm64DebugKotlin`). **The Objective-C and
the CallKit bundle are NOT compiled by a pull request**: `ios.yml` runs only from a release, so the
first pre-release carrying this is their first compile (RING-0 below).

**What remains.** The iPhone's OPEN app still rings on the tone output, i.e. WebKit's media session:
the ring/silent switch and the media volume apply, not the ringer's. Lifted by a native player
behind a bridge on iOS like Android's, or by CallKit for every call (owed,
[the call in the background](#the-call-in-the-background-2026-10-19)).

**Readings owed on the bench phones:**

| Row | What to see |
| --- | --- |
| RING-0, the first pre-release | `ios.yml` builds green (the first compile of the `canari_push.mm` change), and the archive's `CpResource` lines list `canari_ring_callkit.wav` in the app |
| RING-1, Mi 9T, app KILLED | a call rings with the Canari ring (not the system ringtone), looping until answered or the 60 s window |
| RING-2, Mi 9T, app OPEN | the in-app screen rings with the Canari ring at the RINGER volume (media volume at 0 does not silence it), music pauses under it; silent mode rings nothing, vibrate mode vibrates repeatedly; during a phone call it only vibrates; logcat `CallRingPlayer: start` / `stop` |
| RING-2b, Mi 9T, Home during the ring | the player stops and the CallStyle ring takes over at once (one ring, never two); back in the app the in-app ring resumes and the notification goes; Answer on the CallStyle ring joins with NO ring in the app (`native ring REFUSED`/`start REFUSED: ... is ANSWERED`) |
| RING-2c, Mi 9T, power button during the ring | the ring and the vibration stop, no full-screen re-ring; the LOCK SCREEN shows the call silently with Answer and Decline, and Answer joins; screen back on and unlocked: the call is on the page, answerable, silent |
| RING-3, Mi 9T, settings | Settings -> Apps -> Canari -> Notifications: one calls channel, its sound "canari_ring", the old `canari_calls` entry gone, the importance the old one had; picking another sound there is honoured; with DND granted on the old channel before the upgrade, the toast appears after the PIN (not on the login screen) and its button opens the channel; closing it, it is not asked again; granting it by hand first, it is never shown |
| RING-4, iPhone 12, CallKit | a VoIP-pushed call on a locked phone rings with the Canari ring, not the system tone; no `[CanariCallKit] ERROR canari_ring_callkit.wav is not in the bundle` in the device log |

### The app's other sounds during a call (2026-10-31)

**Read on a production call** (owner's log): a native banner sounded for a message during an outgoing
ring; a message landing in the open conversation trilled while a call rang; a read trill played in
the call's own conversation. **Rule: from the ring (out or in) to the end, the app plays nothing but
the call. Messages still arrive and are shown; only their sound goes.**

| Sound | How it is silenced during a call |
|---|---|
| Message / mention / send / read trills (`useMessaging` arrival, `ChatBackgroundService` read watermark, `onReadStateAdvanced`) | `toneOutput.playTone` asks [callSoundGate.ts](../../../../frontend/src/lib/utils/callSoundGate.ts) and plays nothing. Each is counted (one `Log.d` line per tone, which the in-app log does not record); the count is told once on the gate's release line, `[AUDIO] the call released the app's sound (...) - N tone(s) silenced during the call`. The incoming ring passes `purpose: 'call'` and is exempt |
| Voice notes, audio attachments, videos, reels, lives, the reel review | `playbackArbiter`: a media playing WITH sound is paused when the gate is taken, and one that starts with sound during the call is paused on its `play`. Muted ones (the ambient feed) play on, until unmuted (`volumechange` pauses them). Nothing resumes on the call's end - the reader presses play. The reel review is now registered, so it also follows "one media at a time" and the pause on leaving the screen |
| Browser notification (web, desktop browser) | raised with `silent: true` |
| Android message, mention, reaction notifications (FCM push AND the WebSocket path, one builder) and social / form notifications | posted `setSilent(true)` - shown, not dropped - while [CallSoundHold](../../../../frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/push/CallSoundHold.kt) holds: `CallForegroundService.running` (the caller from the held microphone on, the callee from the answer) or a native ring up (`RingSequencer.nativeCount`), or the open app ringing (`CallRingPlayer.ringingCallId`). All are state of the process, dead with it. Logged `a call holds the sound -> posted silent` |
| iOS banners drawn by the notification service extension | `content.sound = nil` while `CXCallObserver` lists a call not ended (the CallKit ring, a call answered on it, a cellular call). In the foreground the app already presents no banner at all |

**The one gate.** Each `CallService` states its `callState` under its holder id; the gate is held while
any holder is `calling`, `incoming` or `incall` and released at `ended` / `idle`, or when a replaced
service is retired (`retireFromPageRing`). Logged once per change, through `Log.i` (`Log.d` writes
`console.debug`, which the in-app log never records - the line was unreadable on a device until
2026-11-01): `[AUDIO] a call holds the app's sound (...)` / `the call released the app's sound (...)`. Since 2026-11-01 the
Android in-app ring before the answer holds it too: `CallRingPlayer.ringingCallId` is the third fact of
`CallSoundHold.held` ([the incoming ring](#the-incoming-ring-canaris-own-owner-2026-11-01)), so a
banner in the seconds between the invite and the answer is posted silent. Pinned by `callSoundGate.test.ts`,
`toneOutput.test.ts`, `playbackArbiter.test.ts`, the p2p block above and `CallSoundHoldTest.kt`.

**What is NOT covered, and what would lift it:**
- **iOS, a call CallKit does not know** (every outgoing call, an in-app ring, a call after the
  handover ended its CallKit session): the extension cannot see it. Lifted by CallKit for every call
  (owed, [the call in the background](#the-call-in-the-background-2026-10-19)); an app-group flag was
  refused because a crash mid-call would leave every later banner silent.
- **Desktop Tauri** notifications (`notify-rust`): unmeasured, not gated.

**Owed on the bench phones:** during a Mi 9T call (ringing out, then live) a message from a third
account arrives shown and SILENT (`dumpsys notification` shows it; no sound), and a voice note or a
reel cannot play aloud; on the iPhone 12, a message arriving during a CallKit-answered call is
delivered without sound (`[CanariNSE] a call is up - delivered without sound`).

## The call in the background (2026-10-19)

**The timer is a function of timestamps**: `CallService.connectedAt` (first `connected`, not the
tap) and `endedAt`, read by `utils/callClock.ts`; the 1 s interval and a `visibilitychange` only
REPAINT it. A throttled or frozen page is right on its first frame back.

**One audio sink for the whole call.** It used to live in each of the old overlay's two views, so
minimising destroyed the element playing the voice and built another. `CallOverlay` is mounted for
the whole call and holds the only `<audio>`; every `<video>` is muted.

**What the web can and cannot do** (what each engine does is unmeasured; the native half is a
work packages WP-C-BG-A and WP-C-BG-I below, built in `v1.3.1`, their readings owed in
[the readings owed](../../plan.md#readings-owed)):

| Concern | Web (done) | Native (owed) |
|---|---|---|
| The OS knows a call is up | Media Session: title = the peer, `hangup` / `togglemicrophone` handlers, `setMicrophoneActive` (Chromium) - `utils/callMediaSession.ts`, each action in its own `try`, each refusal logged | Android: BUILT, [below](#wp-c-bg-a---the-android-ongoing-call-service-2026-10-20) (a `microphone` foreground service, not `phoneCall`); iOS CallKit for EVERY call (owed) |
| The microphone in the background | nothing can hold it: Android 9+ gives a backgrounded app silence; WKWebView stops capture when hidden | Android: the foreground service (BUILT); iOS: an `AVAudioSession` call session (owed) |
| Audio route (speaker, earpiece, Bluetooth) | iOS only: the loudspeaker by label-matched `setSinkId`, best effort, `WARN` when none is listed; the earpiece is the call's DEFAULT output (WebKit lists no such device), asked as `setSinkId('')` or nothing at all (`callAudioRoute.ts`) | Android: `AudioManager.setCommunicationDevice` in the service (BUILT); iOS: `AVAudioSession` (owed) |
| Screen wake lock | **deliberately none for audio**: a phone call lets the screen go dark in the pocket; a lock would light it. **A video call holds one** while either picture is on screen (`ScreenWakeLock` of `live/liveDevice.ts`, tag `CALL-WAKE`), taken again on every return to the foreground | iOS: `UIApplication.idleTimerDisabled` through `canariIdleTimer`, a set of owners shared with a live (BUILT 2026-11-08, [above](#the-screen-stays-on-during-an-iphone-video-call-2026-11-08)): WKWebView refuses the wake lock |
| Diagnosis | `[Call] app hidden` / `visible`, with `state=`, `mic=live/os-muted` and `voice=playing` or `paused`, `the system took the microphone`, `the voice was paused while hidden - starting it again` | - |
| The partner is told | `MicSuspended { suspended }` over the relay, sent by the side whose OS took its microphone; a notice on both screens and in the live region, a toast on the way back ([below](#wp-c-bg-i---the-iphones-microphone-in-the-background-2026-10-20)) | - |

**Read on both phones since** ([device readings](../../device-readings-2026-10.md)): the Mi 9T loses its
call socket and all audio 5 s into a lock (CALL-LOCK-ANDROID, WP-C-BG-A); the iPhone keeps the call
and loses only its microphone - next section.

## WP-C-BG-I - the iPhone's microphone in the background (2026-10-20)

**What was measured first** (`v1.3.1-alpha.4`, TestFlight build 100300104, iPhone 12 on iOS 27.0.1,
Mi 9T caller, same Wi-Fi; the Mi 9T's `getStats()` every 5 s over CDP, the iPhone's app state through
WDA every 15 s). The iPhone was locked by WDA for 3 min 20 s mid-call:

| Observable | During the lock |
| --- | --- |
| The iPhone's process | the SAME pid before and after, WDA app state `3` (running in the background) at every poll, never `2` (suspended) |
| The iPhone's WebRTC stack | ALIVE: its RTCP receiver reports kept reaching the Mi 9T (`remote-inbound-rtp` round-trip measurements 4 -> 39, the iPhone's `remote-outbound-rtp` reports 3 -> 42), so it was receiving the Mi 9T's audio and answering for it |
| The iPhone's microphone | GONE within 3 s: the Mi 9T's inbound audio packets froze at 1020 and did not move for the whole lock (its concealed samples climbing by 240 000 every 5 s) |
| On unlock | packets again within 10 s (1020 -> 1614), audio level back |

That is the alpha.3 reading (`WARN the system took the microphone (track muted)`) with its cause
separated: **nothing is suspended, CallKit or not; only the capture is muted.** WKWebView mutes a
page's microphone when the app is hidden **unless `UIBackgroundModes` contains `audio`** - stated by
WebKit's media-capture maintainer ([WebKit bug 226620](https://bugs.webkit.org/show_bug.cgi?id=226620),
comment 3) and reported fixed by exactly that on iOS 17.5
([Apple forums 689182](https://developer.apple.com/forums/thread/689182)). WebKit configures the audio
session itself while it captures (`playAndRecord`), so no native `AVAudioSession` code is written:
none was shown to be missing.

**What was built:**

- **The `audio` mode**, first patched into every PRE-RELEASE iPhone build by `ios.yml`, and **in the
  committed `Info.plist` since the flip (2026-10-22)**: the patch is deleted. A mode declared and
  unused is what App Review refused once (2.5.4), so `callsCompiled.test.ts` asserts the committed
  mode follows `CALLS_COMPILED` and that no build step writes it.
- **CallKit is NOT the fix for this.** The process was never suspended, so a CallKit report would buy
  nothing the measurement shows missing; reporting every call to CallKit stays with the `voip` revival
  (it is mandatory for a VoIP push, which the in-app call does not use).
- **The partner is told, whatever the cause** (Siri, another app's call, a build without the mode):
  `CallService.watchSystemMicrophone` listens to the capture track's `mute` / `unmute` (moved there
  from `CallOverlay`, which only logged them) and sends `MicSuspended { suspended }` over the relay;
  only the sender knows, and silence, a lost path and a quiet room look the same from the other end.
  The partner's full screen, its top bar and the live region read *"Le téléphone de X a coupé son
  micro"* while it lasts; the local screen reads *"Votre téléphone a coupé votre micro"*, and because
  that screen was hidden while it lasted, a toast says for how long on the way back
  (`call_mic_was_suspended`, measured on `performance.now()`, a clock no network time can move).
  The notice shows, and is announced, only while the call is LIVE - one rule, `callMicNotice`, read
  by the full screen, the bar and the live region alike. When it ends the live region says the
  other party is heard again ONCE, or nothing for this device's own (the toast says it), and never
  falls back to "connected". A `PeerAway` clears the partner's report (no fresh evidence), and each
  pairing (`PeerReady`, first, replaced or resumed) re-announces a microphone still held, so a
  `false` lost with a dropped socket cannot leave the notice stuck. Server half: [call-service](../../services/call-service.md#signal-frames).

**Owed on hardware** (a pre-release carrying this, both phones; the steps are
[CALL-L1](../../device-verification.md#call-l1-a-11-dev-call-between-the-two-bench-phones---owed-on-both)
row 12): the `UIBackgroundModes of the built app:` line of the iOS job lists `audio`; the
iPhone locked 60 s and backgrounded 60 s mid-call - the Mi 9T's inbound audio packets keep rising,
the iPhone logs NO `the system took the microphone`, and the Mi 9T's voice is heard on the locked
iPhone. Three more, because the mode is APP-WIDE and the signal is new: whether a reel and a voice
message now keep PLAYING locked or in the background (a behaviour change to accept or refuse); an
audio route change (AirPods, a wired headset) and a short interruption mid-call, measured for a
`mute`/`unmute` FLICKER - each one would put a false notice on the partner's screen, and no debounce
is written before that rate is read; and a call accepted from the lock screen (the track handed over
already muted). If the mode does not keep the capture, the next candidate is WebKit's own policy,
read from the iPhone's syslog (`pymobiledevice3 syslog live`, `mediaserverd` / `WebKit` lines) - not a
native audio session written blind.

### WP-C-BG-A - the Android ongoing-call service (2026-10-20)

**Why.** Read on the Mi 9T (`1.3.1-alpha.3`, [readings](../../device-readings-2026-10.md), CALL-L1
row 11): locked 40 s or sent HOME 40 s, the call socket was reset 5 s in and both directions of audio
stopped, while the page's JavaScript KEPT RUNNING (a `connection failed` every 4 s in the
background). The process was not frozen, it was cut off from the network and the microphone - what
Android does to a process with nothing in the foreground. A foreground service is the platform's
answer, and the one every calling app holds.

**What is built:**

| Piece | Where | What it does |
|---|---|---|
| The service | `CallForegroundService.kt` | type `microphone`; the ONGOING `CallStyle.forOngoingCall` notification (the peer's name, a chronometer from `CallService.connectedAt`, the system's own hang-up button, a tap brings the task forward with a launcher intent - never a deep link); the audio MODE set only when nobody set it before, and never restored from a saved value (see "The mode has another owner" below); a PARTIAL wake lock released by every end path, acquired for a 4 h period and renewed while the call is up (see "Every end path"); silent channel `canari_call_ongoing`, created on the first call so a build that places none never shows it |
| The route | `CallAudio` in the same file, choice in `call/OngoingCall.kt` (`pickCallOutput`) | speaker on: the loudspeaker; off: the most personal output present - hearing aid, BLE then SCO headset, wired, USB, earpiece - re-chosen when a device comes or goes, logged only when the choice changes. API 28-30: `isSpeakerphoneOn` only (no Bluetooth SCO). Replaces the label-matched `setSinkId` on Android, which found no labelled output on the Mi 9T |
| The transition table | `call/OngoingCall.kt` (`decide`) | start / update / stop / hang-up against the CALL ID in the foreground (null when none); every command is logged with its effect. A start of the running call is a refresh; a start of ANOTHER call while one runs takes the foreground over and logs an ERROR (the earlier call's stop was lost); an update or a stop of a call that is not the running one is an earlier call's command landing late, or one in flight when the service had left - EXPECTED, logged at INFO with that cause; a stop naming no call (the page gone, a new page) stops whatever runs; the notification's hang-up makes the service LEAVE THE FOREGROUND ITSELF and then tells the page, which ends the call - the service's end never waits on a page being there |
| The bridge | `CallBridge.kt` (`window.canariCall`: `start(json)`, `update(json)` - the description plus the `callId` the page draws per call -, `stop(callId, reason)`, `pageLoaded()`) and one DOM event up, `canari:call-native` (`started`, `failed` with a `code` - `off-screen` or `refused` -, `stopped`, `hangup`, `mute`, `foreground`), every one naming its `callId`; the page DROPS an event of another call | registered by `MainActivity` ONLY when the service is in the merged manifest. `start` is refused BEFORE it is attempted when the activity is not RESUMED (`off-screen`) or `RECORD_AUDIO` is not granted (`refused`) - the two preconditions of a microphone service, known here, never learnt from a crash. The start is a PLAIN `startService` (legal: the app is on screen), and the service calls `startForeground` in `onStartCommand`: a refusal is then a logged exception and a `failed` event, where after `startForegroundService` a service stopping without `startForeground` is counted as a crash of the process. A `SecurityException` or `ForegroundServiceStartNotAllowedException` met while the app is NOT on screen (HOME pressed between the bridge's check and `startForeground` on the main thread) is `off-screen`, not `refused` (`classifyStartRefusal`). Every `stopSelf` names its `startId`, so a start delivered before a preceding stop was handled is not destroyed with it |
| The page's side | `lib/mobile/androidCallService.ts`, opened by `CallOverlay` once per call | `ongoingCallSpec` turns the call's status kind into the description (a Paraglide word, never the running timer); `start` once the call HOLDS the microphone and is the caller's `ringing` or the callee's `connecting` - seconds after the tap, so on screen with the grant answered; `update` only on a change; `stop` at `ended`. An `off-screen` refusal is a WARN and is asked ONCE more, with the call's current description, when native sends `foreground` (the activity resumed with that refusal pending) - an EVENT, never a clock; a second refusal, or any `refused`, is an ERROR and final for the call. A build without the bridge logs `ERROR this Android build has no ongoing-call service` once per call. The speaker toggle is shown on Android only when the bridge exists - the route IS the service's - and is DISABLED, labelled "output unavailable for now", while a start waits for `foreground` and once the service is refused or gone for the call |
| Teardown | `MainActivity.onDestroy`, `onTaskRemoved`, `onBackPressed`, `+layout.svelte` | a destroyed activity (its WebView is destroyed with it, and the call) stops the service; a swipe from Recents stops it; a page that LOADS calls `pageLoaded()` once (see "Every end path"); Back at the root moves the task to the background on every API level (owner, 2026-11-14, [mobile](../mobile.md#back-at-a-root-tab-goes-to-the-background-owner-2026-11-14)); during a call on API 28-30 the call branch logs it first |

**The mode has another owner (review F1).** Chromium's `AudioManagerAndroid` may set
`MODE_IN_COMMUNICATION` itself when the page opens a capture for a call, and put the mode back when
the capture closes. The service starts AFTER the capture (`micHeld`), so a mode SAVED by the service
would usually already be `MODE_IN_COMMUNICATION`, and "restoring" it after Chromium had put
`MODE_NORMAL` back would leave the process stuck in communication mode. So `CallAudio` never saves
and restores: if the mode already reads `MODE_IN_COMMUNICATION` it is left to its owner (logged
`mode already MODE_IN_COMMUNICATION ... left to its owner`); only otherwise does the service set it,
and only then does it reset it at the end - to `MODE_NORMAL`, and only if it still reads
`MODE_IN_COMMUNICATION`. The OUTPUT (`setCommunicationDevice`, cleared at the end) is the service's
alone. Which branch the WebView actually takes is not read yet: `dumpsys audio` during AND after a
call is in the owed list below. (Read in Chromium's source, 2026-11-21: `MakeAudioInputStream` sets the mode on the FIRST input
stream that carries an effect - echo cancellation ON - and `ReleaseInputStream` restores it after the
LAST one. A voice note recorded during a call asks the call's own constraints for that reason, and a
voice note outside a call asks no effect at all, so it never sets the mode:
[sounds](../sounds.md#a-voice-note-is-a-recording-not-a-call-owner-2026-11-20).)

**Every end path, and none waits on the page (review F2, F6).** A page reload mid-call (the app's own
`window.location.reload` sites, a renderer that crashed and came back) leaves a page with no call
and no listener. So: the notification's hang-up leaves the foreground in the SERVICE and only then
tells the page (with no page attached it logs a WARN and the leaving is the whole answer); and the
root layout calls `releaseCallServiceOfPreviousPage` once per page load on Android, whose
`pageLoaded()` stops a service still running (an orphan of the page before) and says nothing when
none runs, so an ordinary boot is silent. A stop the page asked for, or caused by the page going
(`stopForPageGone`, logged at INFO), sends no `stopped` back - the page knows, or is gone; `stopped`
is reserved for an exit the page did not cause. The wake lock is released by `leave()` on every one
of those paths. Nothing bounds a call's length - the server's 4 h is a Redis room-binding TTL and a
counting cap (`MAX_COUNTED_CALL_SEC`), not a hang-up - so 4 h is only the EXPECTED horizon: the lock
is acquired for 4 h (an acquire with no timeout is what Android's lint names a leak) and RENEWED for
another 4 h, logged at INFO, while the call is still in the foreground. No clock ends a call.

**A refusal for being off screen is answered by the next resume, whatever thread met it.** The
bridge's check runs on a binder thread, `onResume` on the main thread; unlocked, the bridge could
read "not on screen", the activity resume and find nothing pending, and the refusal then be recorded
with no resume left to answer it. `OffScreenGate` (`call/OngoingCall.kt`) holds the pending call id
under one lock, with the reports made inside it and `isInForeground` written before the gate is
asked: every interleaving ends in exactly one of "the start goes ahead" or "`failed` then
`foreground`" - which a 20 000-iteration two-thread test in `OngoingCallTest.kt` asserts.

**Started at `ringing`, not at `incall`** - a deviation from the backlog's wording, for a platform
rule: Android grants a microphone service only to an app that is on screen (`startForeground` with a
while-in-use type throws from the background on API 34+), and a caller who dials then pockets the
phone while it rings would be refused at `incall`.

**`microphone`, not `phoneCall`.** `phoneCall` is for calls placed through Telecom's
`ConnectionService`; Android 14 starts it only for the default dialer or an app holding
`MANAGE_OWN_CALLS` (a self-managed `ConnectionService`). This app has neither, and Android's own
list of `microphone` uses names "communication apps". Moving to `phoneCall` means a self-managed
`ConnectionService`, a larger piece of work with its own Play declaration.

**In the main manifest since the flip (2026-10-22).** The service, `FOREGROUND_SERVICE` and
`FOREGROUND_SERVICE_MICROPHONE` were a `src/calls/AndroidManifest.xml` overlay merged by gradle on
`VITE_DEPLOY_ENVIRONMENT=development`; the overlay and that gradle code are deleted and every build
carries the declaration. `androidCallServiceManifest.test.ts` asserts the main manifest
declares it exactly when `CALLS_COMPILED` is true (not with the native ring's
`CALLS_NATIVE_RING_COMPILED`: an in-app call needs it); `android.yml` reads the BUILT manifests
against the same constant. `CALLS_COMPILED` is true since the flip.

**Google Play.** Since API 34 every foreground service declares a type, and Play asks the developer
to declare each foreground-service permission in the Play Console (App content, "Foreground service
permissions"): per permission, which feature uses it, a description, and a video showing it in use.
**The owner FILLED that declaration on 2026-10-21** (`FOREGROUND_SERVICE_MICROPHONE`, in-app 1:1
calls); what Play's review answers is not known yet. Written before it was filled, and kept for the
record - **two things were unknown:** whether an upload to the
`internal` track (where every pre-release goes, `android.yml`) is refused while the declaration is
missing, and what the review says of `microphone` for in-app calls. **The first pre-release carrying
this is where it shows** - if the Play step of `android.yml` is refused, the GitHub release APK is
still built.

**What was BUILT is checked too.** `android.yml` reads the merged manifest of BOTH artifacts after
the build (the AAB's protobuf manifest through `unzip | grep -a`, its strings are plain UTF-8; the
APK's binary XML through `aapt2 dump xmltree`) and FAILS when `FOREGROUND_SERVICE_MICROPHONE` or
`CallForegroundService` is present while `CALLS_COMPILED` is false - or absent while it is true. `RECORD_AUDIO` is the anchor: a dump that lost it is reported unread, never a pass,
and `CALLS_COMPILED` is parsed as the one exported boolean - anything else fails the step. Since the
flip the declaration is in `src/main/AndroidManifest.xml` and gradle merges nothing, so a stable and a
pre-release carry it alike.

**Pinned by** `androidCallService.test.ts` (start/update/stop with the call id, the one
`foreground`-driven second ask after an `off-screen` refusal and nothing after a second, no stop
after the notification's hang-up, an event of another call dropped, the route's availability, the
page-load release, no bridge), `androidCallServiceManifest.test.ts` (the declaration, the gating,
the workflow step, both sides of the bridge named alike - methods, codes, the `callId` field -, the
plain `startService`, the resume hook) and `OngoingCallTest.kt` (`decide` by call id,
`classifyStartRefusal`, `OffScreenGate` and its race, the spec validation, `pickCallOutput`).
**What none of them proves:** that Android keeps this process's network and microphone with the
service up, that the WebView is not frozen, that Chromium does not override the mode or the output.

**Owed on the Mi 9T** (a build with the service: the next pre-release, or a local debug build -
installing one over a release-signed install costs the enrolment), in a call with the iPhone or a
desktop peer (`callpeer.mjs`): (1) lock 40 s, (2) HOME 40 s - each: the other side keeps hearing the
Mi 9T and the Mi 9T keeps hearing it, no `closed code=1006` and no server `held dead`; (3) the
notification shows the name and a running timer, its hang-up ends the call on both ends; (4) Back
at the root during a call keeps it; (5) speaker / earpiece from the call screen, read with
`adb shell dumpsys audio` (mode `MODE_IN_COMMUNICATION`, the communication device, and WHO set the
mode - Chromium may set it too); (6) `adb shell dumpsys activity services fr.emse.canari` shows the
service `isForeground=true` with `foregroundServiceType=0x80` during the call and gone after;
(7) `adb shell dumpsys audio` AFTER the hang-up: mode `MODE_NORMAL` and no communication device -
the reading that settles the mode's owner (F1 above); (8) reload the page mid-call (any
`window.location.reload` site), then press the notification's hang-up: the service leaves
(`pageLoaded` should already have stopped it - the log says which), nothing stays in the shade;
(9) the FIRST-EVER call on a fresh install, through the microphone permission prompt: the service
starts once the grant is answered, or is refused `off-screen` and started on the `foreground` event -
never neither; (10) swipe the app from Recents mid-call: the notification goes, the peer sees the
call end; (11) connect and disconnect a Bluetooth and a wired headset mid-call: the output follows,
logged once per change; (12) notifications DENIED for the app: the service still holds the call
(Android 13+ hides the notification from the shade, not the service) - read `dumpsys activity
services`. **The API 28-30 paths have NO bench device** - the Back `moveTaskToBack` and the
`isSpeakerphoneOn` route are compiled and unread; the Mi 9T reads `ro.build.version.sdk` = 36
(Android 16, read 2026-10-20), so it exercises only the API 31+ paths.
Log lines to read: `CallFgService`, `CallAudio`, `CallBridge` in `logcat`; `[Call] ongoing-call
service ...` in the app log.

#### A call behaves like a phone call (2026-10-30, after the owner's first production call)

The owner's first production 1:1 audio call (Pixel 6a) worked, and was not a phone call: it started
on the LOUDSPEAKER (the log: `speaker=true` at `connecting` and `live` - `CallOverlay` started every
call there), the screen stayed lit against the cheek, the notification had no photo, and music kept
playing. What changed:

| Defect | Fix | Where |
|---|---|---|
| Every call started on the loudspeaker, and `pickCallOutput` never reads the headsets with the speaker on | The voice STARTS where `callStartsOnSpeaker(video)` says: a VIDEO call on the loudspeaker, an AUDIO call on the earpiece - or a connected headset, which `pickCallOutput` already prefers off the speaker. Decided when the call first holds the microphone (`CallService.hasVideo` is set before the stream is published), moved to the loudspeaker if video shows later; the user's tap on the toggle wins for the rest of the call | `androidCallService.ts`, `CallOverlay.svelte` |
| The screen stayed on against the cheek | Android: `PROXIMITY_SCREEN_OFF_WAKE_LOCK` held while the output `CallAudio` APPLIED is the earpiece (`holdsProximityScreenOff`), released with `RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY` on a move to the speaker or a headset and on every end path; a device without the sensor says so once. iPhone: `UIDevice.proximityMonitoringEnabled` through the `canariProximity` message handler (`canari_ios.mm`), set while the call holds the microphone on the receiver (`iosCallProximity.ts`) | `CallForegroundService.kt`, `canari_ios.mm` |
| No photo on the ongoing notification | The `CallStyle` person carries the peer's photo: `peerUserId` crosses the bridge, `CanariFirebaseMessagingService.callAvatar` - the SAME `fetchAvatar` every message notification uses (push-secret route, 24 h cache, remembered absence) - runs off the main thread, and the notification is re-posted when it lands; it is never held for the picture | `CallForegroundService.kt` |
| Music kept playing | `CallAudio.open` requests `AUDIOFOCUS_GAIN_TRANSIENT` with `USAGE_VOICE_COMMUNICATION`; `close` abandons it. A refusal (a phone call holds the focus) STARTS THE CALL HELD (below) | `CallForegroundService.kt` |
| No mute on the notification | A mute / unmute action (`notif_action_call_mute` / `_unmute`, the app's language) sends `ToggleMute` -> `ForwardMute` -> a `mute` event; the page toggles its microphone and its next `update` carries `muted`, so the label shows the CALL's state, never the one a press assumed | `OngoingCall.kt`, `androidCallService.ts` |

**What the review of #2723 added (2026-10-30).**
- **A headset beats the speaker DEFAULT.** The page sends `speakerChosen` (the user's tap, or only
  the call's default); `pickCallOutput` prefers a connected headset over a default loudspeaker,
  never over a tapped one. A video that shows mid-call moves the default to the loudspeaker
  (`nextSpeakerDefault`), and never back. **The toggle shows the route APPLIED** (follow-up): the
  service emits an `output` event (`speaker` true / false, absent when the platform routes) each
  time it applies one, and the overlay shows that over what it asked - so a loudspeaker default that
  yielded to a headset reads "earpiece" and the first tap is the loudspeaker, audibly.
- **The proximity lock follows the screen** (Android): held only with the voice on the earpiece AND
  the app on screen (`MainActivity` resume / pause re-decide it), renewed from a WANTED field, not
  from `isHeld` - a lock that timed out at the renewal mark is re-taken.
- **The iPhone arms the sensor on the RECEIVER route only**: the page asks, and native checks
  `AVAudioSession.currentRoute.outputs` for `Receiver` on every ask and route change, logging the
  port types (`outputs=[...] receiver=...`) - a route change that moved neither the ports nor the
  state writes no line (iOS posts several per switch) - AirPods or a speaker the page did not choose keep the
  screen lit. Every page boot posts `false` once (`releaseIosProximityOfPreviousPage`), so a reload
  or a WebContent kill mid-call never leaves the sensor armed. The navigation delegate is wry's, so
  no native hook on the WebContent kill was added.
- **A focus loss HOLDS the microphone, never hangs up** (D056, decided by the lead on 2026-11-12
  under the owner's delegation; reversible). Before, a loss was only logged, and a cellular call
  ringing in left the member's voice running to the peer under it. Now `LOSS_TRANSIENT` (a phone
  call) and `LOSS` (an app taking the focus for good) emit `focus`/`lost` once
  (`call/CallFocusHold.kt`, a pure class held by `CallFocusHoldTest`); the page
  (`CallService.onAudioFocus`) disables every capture track whatever the member's own mute, shows
  "Votre téléphone a coupé votre micro" and tells the peer `MicSuspended` - the same state, strings
  and frame the OS's own microphone hold uses, with the two sources counted apart so neither clears
  the other. The `GAIN` after a transient loss emits `focus`/`gained`: the tracks follow the
  member's OWN mute again (muted before stays muted; a mute tap during the loss is what comes
  back), the toast says how long they could not be heard. `LOSS_TRANSIENT_CAN_DUCK` changes nothing.
  Rejected: hanging up on `LOSS` (only the member ends a call) and muting both ways (the member may
  want to hear the peer say "I'll wait"). Every change is logged natively; the page writes ONE WARN
  per loss (`CallService`), the bridge line is plain.
- **A permanent `LOSS` is never followed by a GAIN** (Android's contract; review of #3395): a video
  started in another app would hold the microphone for the rest of the call. The way back is
  ASKING: a mute control's tap while held (`CallService.muteButtonTap` -> the session's `askFocus` ->
  `CallBridge.askFocus` -> `CallServiceCommand.AskFocus` -> `CallAudio.askFocus`), and the app
  coming back on screen (the service's screen listener). A grant is `focus`/`gained`; a refusal (a
  phone call still holds the focus) is `focus`/`refused`, the hold stays and the member reads
  "Une autre application garde le son". A call not held asks nothing.
- **A focus REFUSED at the call's start holds the call, and the focus's return releases it**
  (2026-11-23, review of #4012). A cellular call already in progress keeps the focus, so no `LOSS`
  ever arrives and the microphone used to run under the phone call. `CallAudio.open` hands the
  request's answer to `CallFocusHold.onOpen`: anything but `GRANTED` holds and emits `focus`/`lost`
  (reason `refused at the call's start`) before any GAIN, with ONE log line per outcome. The request
  accepts DELAYED gain (`setAcceptsDelayedFocusGain(true)`): while Telecom holds the voice-call
  focus AOSP neither grants nor queues an ordinary request, so without it no GAIN would ever come
  and only a tap could release the hold (and `onResume` can run before Telecom abandons). The
  delayed answer `AUDIOFOCUS_REQUEST_DELAYED` counts as not granted, and the GAIN Telecom's abandon
  delivers - every `GAIN*` code maps to `GAIN` in `focusListener` - releases the hold with no tap.
  The ask paths above still release it too. Tests: `CallFocusHoldTest`
  (`aFocusRefusedAtTheStartIsReleasedByTheDelayedGain`, the ask path, the held -> no-step branch)
  and `androidCallService.test.ts` (the page receives `lost` before any GAIN). **Both readings are
  CLOSED, not owed** (owner, 2026-11-24, [decisions](../../decisions/owner-decisions-of-2026-11-24.md)): (1) a
  Canari call started during a cellular call (the peer sees the microphone cut) and (2) the microphone
  coming back by itself when the cellular call ends need a SIM, and the bench Mi 9T has none; the
  focus hold and the audio slot are covered by `CallFocusHoldTest` and `CallAudioSlotTest`.
- **A call that REPLACES another in the service TAKES ITS AUDIO OVER** (2026-11-23, review of
  #4012). A start of another call while one held the foreground (`CallServiceEffect.Replace`, the
  earlier call's stop never arrived) used to keep the `CallAudio` labelled with the OLD call id: its
  `focus` events (a loss, the delayed GAIN, the hold at the start) reached the new call's page under
  that id and were dropped, so a cellular call ending during the replacing call never gave the
  microphone back. Now the service opens, hands over and closes its audio through ONE path,
  `CallAudioSlot` (`call/CallAudioSlot.kt`, pure). A replacement is a HANDOVER
  (`CallAudio.handOver`), never a close and a reopen: the voice is live, and closing would dip the
  mode (`MODE_NORMAL` then `MODE_IN_COMMUNICATION`), clear the communication device (a Bluetooth SCO
  link drops for a second or two) and abandon the focus (paused music blips back). The audio keeps
  all three, takes the new id, and re-sends under it what the new page has not heard: the hold
  (`focus`/`lost`, reason `held when the call was handed over`) and the output in use. `release`
  closes it exactly once. A closed audio (`CallAudioLife`) refuses a device callback or a focus
  change the main looper still delivers, with ONE accusing line each, and a close with nothing to
  close is accused too. Tests: `CallAudioSlotTest` (the same object relabelled, nothing closed; one
  close; late callbacks refused). **READ on the Mi 9T, `1.8.0-alpha.6` (2026-11-24, [readings](../../device-verification.md#the-readings-of-2026-11-24-180-alpha6-mi-9t-the-replace-call-handover-the-voice-note-permission-prompt-the-keyboard-gif-in-the-comment-box-the-composer-and-a-refusing-field)): PASS.** A second `start` sent to the bridge while a call held the foreground logs `audio hands over from call=<old> to call=<new> - mode, output and focus kept` and NO `released:` line; one focus entry for the app stays and the mode stays `MODE_IN_COMMUNICATION` through the handover; the later stop closes the audio exactly once and leaves no focus entry. Taken without a Bluetooth headset or a cellular call (the bench has no SIM, [decisions](../../decisions/owner-decisions-of-2026-11-24.md)): the cellular half is the closed reading above.
- **EVERY mute control shows the call MUTED while held** - the in-app button, the minimised bar, the
  ongoing notification and the OS media controls all read `micShownMuted` (`isMuted ||
  audioFocusHeld`, `useCallModel`), and all tap through ONE function, `CallService.muteButtonTap`:
  while held and not muted by the member, ONE tap asks the focus again and leaves the member's own
  mute alone (flipping it would leave them muted once the focus came back, re-review of #3395);
  otherwise it is the member's toggle, which also asks while held.
- **A hold never outlives its service or its call.** A session whose service Android stops
  (`stopped`) while the call goes on, or whose surface closes while the service still runs, hands
  the call `released`, which ends the hold like a gain. A hold that ends WITH the call - a hang-up
  from the notification, or the page stopping the service once the call is over - hands nothing:
  the call's own end clears its hold, and a `released` then would enable the tracks, send
  `MicSuspended: false` and toast during the ended summary. A `focus` event reaching a session whose
  service is not started is dropped, `onAudioFocus` ignores any state with no live call (no capture,
  or the ended summary), and a new capture starts unheld.
- The mute action draws a microphone, struck while muted.

**The native incoming ring (item 4 of the study) was NOT in this change**: it shipped with Canari's
own ring ([the incoming ring](#the-incoming-ring-canaris-own-owner-2026-11-01)), and the caller's
ringback before it ([the caller's ringback](#the-callers-ringback-2026-10-31)).

**What a gate holds, and what nothing does.** `CallForegroundService.kt`, `CallBridge.kt` and
`CanariFirebaseMessagingService.kt` are COMPILED by CI's `compile-android-app` job
(`:app:compileArm64DebugKotlin`, since 2026-10-30, [cicd](../../cicd.md)) and tested by nothing:
`android-tests` runs only the pure packages (`call/`, `push/`, `gesture/`, `share/`), which is
where `OngoingCallTest` holds `pickCallOutput`, `holdsProximityScreenOff` and the spec,
`CallFocusHoldTest` the focus hold, and `CallAudioSlotTest` the audio's open, handover and close. The compile was also run by hand for the focus hold
(2026-11-12, BUILD SUCCESSFUL); the Objective-C of
`canari_ios.mm` by nothing until the iOS CI job. **Owed on BOTH phones**: (A) an audio call starts on the EARPIECE - `CallAudio
voice -> EARPIECE (call started)` in `logcat`, `[Call] voice starts on the earpiece` in the app log;
a video call on the loudspeaker; (B) a wired, then a Bluetooth headset connected BEFORE the call:
the voice starts there, a VIDEO call's too; (C) the screen goes dark at the cheek on the earpiece and stays lit on the
speaker and in another app - Android `proximity screen-off held`, iPhone `call proximity (...): page=1 outputs=[Receiver] receiver=1 now=1`;
(D) the caller's photo on the ongoing notification (`caller photo drawn on the call notification`),
and the name alone for an account with none; (E) music playing before the call pauses for it and
resumes after (`audio focus taken`); (F) the notification's mute: the peer stops hearing, the call
screen shows muted, the action reads "Réactiver le micro", a second press undoes it; (G) Android
only, a cellular call rung into a Canari call: CLOSED, not owed (owner, 2026-11-24, [decisions](../../decisions/owner-decisions-of-2026-11-24.md)):
the bench Mi 9T has no SIM, and `CallFocusHoldTest` and `CallAudioSlotTest` cover the hold and its release.

**Four log lines the same call's log misread, fixed with it.** (1) `audio_level_in` read `0.000` on
4 ticks of 5 while 32-41 kbps of voice arrived: it was the INSTANTANEOUS `audioLevel`, one sample
per 10 s tick, and the listening side is silent most of the time. `[CALL_REPORT]` now writes the RMS
level OVER THE INTERVAL, `sqrt(dTotalAudioEnergy / dTotalSamplesDuration)` (both directions, `-`
when the engine counts nothing); whether the Android WebView fills those counters is part of the
next phone reading. (2) The ICE line listed the first TWO urls, and TURN is last: it now lists
every url (no query). (3) The E2E success line said `no media around the transform`, which reads
as a failure; it says `PASS - all media went through the E2E transform`. (4) An answered call
ended `outcome=answered-or-unrung`; with no typed outcome the line now names which: `answered`, or
`unrung` for a ring that never left.

## "It stays a long time on encryption before the call" (owner, Android 1.5.3, 2026-10-31)

Nine calls in the owner's log. **The encryption is not slow**: `exportSecret` takes 20-60 ms. What
the owner saw, and what was serial:

- **The label.** `CallOverlay` showed "Vérification du chiffrement..." whenever `e2eProven` was
  false - so through the WHOLE ring, 6-57 s of a person not answering yet. **Fixed:** the line is
  chosen by `callE2eLine(kind, proven)` (`utils/callStatusText.ts`): nothing while `incoming` or
  `ringing` (the status alone), the check from `connecting` on, the shield once proven; the ended
  summary keeps an earned shield and starts no check. Tests per state: `callE2eLine.test.ts`,
  `CallOverlay.svelte.test.ts` ("the encryption line").
- **The callee's answer was strictly serial**: room-token, then an AWAITED "answered" MLS notice
  (0.3-0.7 s), then the ICE servers (up to 764 ms), then `getUserMedia`, then the keys, then the
  socket and the join - 1.2-2.6 s. **Fixed (`acceptCall`):** the token, the ICE servers, the
  microphone and the keys run side by side (`Promise.all`), each logged with its own duration
  (`[Call] setup step <name>: N ms`), then the join. What each depended on, checked: the token is
  where the server refuses, so the notice and the ring-end leave only once it is in hand (a refused
  answer still tells nobody); the ICE servers need only membership (`getIceServers` in
  `calls.service.ts`), and `fetchIceServers` now RETURNS the withheld-relay code instead of setting
  it, so an answer landing after its call ended leaves nothing for the next one; a microphone granted
  beside a refused token is released by `setupMedia`'s own `assertSetupLive`; keys derived for a
  call that ended are zeroed by `setupEncryption`, and the worker dies with the call. **A cost taken
  knowingly (review F7 of #2830):** an answer the server REFUSES (a block set during the ring, a
  closed window) may still light the microphone for a moment, or show the system's permission
  prompt on a first call, before the refusal ends it. A refusal of an answer is rare; every answer
  pays the serial wait. A step stopped because a sibling step failed logs `setup step <name>
  abandoned after N ms (the call ended)`; only the step that failed says `failed`.
- **The "answered" notice is no longer awaited** (`announceAnswered`). Its only reader is a SIBLING
  device of the callee still ringing the same call (`handleCallSignal`, `callMsg.answered`), whose
  ring stops when it lands; nothing on the caller or in the call record waits for it, and the
  server's ring-end (`'answered'`) stops the system surfaces on its own path. So the guarantee it
  carries is kept (it leaves after the token, and still stops the siblings), and only the wait is
  gone. A notice that fails is said at ERROR (`answered notice for <call> not sent - our other
  devices keep ringing until their window closes`). **Not done: prefetching during the ring.** The
  ICE servers would mint a TURN credential per ringing device per ring, declined calls included, and
  a fetch that failed early in a 60 s ring would fail an answer made on a link that works by then;
  in parallel with the token the fetch costs nothing extra.
- **The caller built its peer connection only at `PeerReady`.** It is now built right after the
  join and BEFORE the ring (`initPeerConnection({ awaitingPeer: true })`), with
  `iceCandidatePoolSize: 1`: the engine gathers host, srflx and relay candidates through the ring
  and surfaces them at the first `setLocalDescription`. Nothing that needs the peer runs while it
  waits (`pcAwaitingPeer`): no offer (`offerIfNeeded` returns), no report tick, no E2E path check,
  no video ladder. The transforms are attached in the task that creates each sender, as for every
  build. `PeerReady` ADOPTS it (`adoptRingPeerConnection`): the report and the ladder start, and the
  offer is queued. **Every exit of a ring closes it**: `endCall` closes it at once, not after the
  1.5 s summary (`closeRingPeerConnection` - it holds a TURN allocation for a call nobody answered),
  and `cleanup` closes it on every other path; tested per exit in `CallService.p2p.test.ts` ("the
  peer connection built during the ring is closed on every exit": hang-up, window closed, declined,
  busy, a refused seat, a refused ring, a hang-up during the build). A camera turned on or off
  during the ring acts on it as on any peer connection, and the offer at the adoption carries it.
  **A signalling loss DURING the ring records no outage baseline** (`onPairBroken` skips a peer
  connection still awaiting its peer, and the adoption clears `packetsAtLoss`; review F6 of #2830):
  a baseline read from a connection with no media outlived the ring, so a later outage whose path
  still read `connected` while carrying nothing was never restarted. Tested in
  `CallService.p2p.test.ts` ("a signalling loss during the ring leaves no baseline").
- **`setup_ms` counted the human.** It ran from the tap, so a 40 s ring read as a 40 s setup. Split
  into `ring_ms` (ring start to the answer - on the caller from the moment the ring LEFT, the
  server's fan-out answered, so its own setup before that is not counted as the human's; on the
  callee from its page starting to ring) and `connect_ms` (the answer to the first E2E proof),
  in `[CALL_REPORT]` and on two lines of their own (`[Call] answered (...) ring_ms=N`, `[Call] E2E
  proven ... (connect_ms=N)`); the observables are in
  [calls-revival-plan](calls-revival-plan.md#6-observability---a-call-report-that-carries-evidence).
- **Noise, same log.** `[Call] no Media Session API` was logged 313 times in 46 s of an outgoing
  video ring: the parent re-derives `participants` on every change of the conversations map, so
  `primary` was a NEW object many times a second and the Media Session `$effect` (and the Android
  ongoing-call publish) re-ran with it. They now read `peerTitle` / `peerUserId`, strings a
  re-derivation leaves equal; and `callMediaSession.ts` says each refusal once per call (emptied by
  `clearCallMediaSession`). The reachability probes that kept running after the app paused, and the
  stall counter reading "3/2", are [offline-and-weak-network](../offline-and-weak-network.md#21-no-probe-while-the-app-is-off-screen-and-a-stall-count-that-stops-at-its-limit-2026-10-31).

**Expected callee saving:** the serial 1.2-2.6 s becomes roughly the LONGEST of its four steps
(token ~one round trip, ICE up to 764 ms, the microphone, the keys 20-60 ms) plus the join, and the
0.3-0.7 s notice leaves the path entirely - an estimate of 0.6-1.5 s saved per answer, until the
phones measure it. **Owed (bench phones, Mi 9T and iPhone 12, on a pre-release carrying this):**
`connect_ms` per direction against the log's 1.2-2.6 s; the five `setup step` lines of the callee,
the longest named; on the caller, `ice gathering=` at the adoption line (`complete` or `gathering`
means the pool worked), and a ring cancelled before the answer showing `closing the peer connection
built during the ring` with no `[CALL_REPORT]`; the ring showing no encryption line; one `no Media
Session API` line per call at most.

## Responsibilities

- WebRTC audio/video calls within MLS groups (E2E encrypted).
- CallKit integration on iOS (native incoming call UI, app killed).
- Full-screen intent + ringing on Android.
- Room token management via [`chat-delivery-service`](../../services/chat-delivery.md#calls).
- SFU relay via [`call-service`](../../services/call-service.md) (WebSocket signaling + media forwarding).
- Sibling device detection (call on another device → hide incoming UI).

## Architecture

```
Caller                                Callee
  |                                      |
  | 1. Click call button                 |
  | 2. POST /api/calls/initiate          |
  |    ← roomId + roomToken              |
  |                                      |
  | 3. MLS send: SystemMsg               |
  |    { call_invite, callId, hasVideo }  |
  |    (SILENT push - no generic notif)  |
  | 4. POST /api/calls/ring              |
  |    → backend fans out ring signal     |
  |                                      |
  |                           5. FCM/APNs push arrives
  |                              → ring signal triggers:
  |                                - Android: CallStyle notification
  |                                - iOS: CallKit incoming call
  |                                |
  |                           6. User answers
  |                              → MLS send: SystemMsg { call_answered }
  |                              → POST /api/calls/ring-end (answered)
  |                              |
  | 7. Both connect WebSocket            |
  |    → call-service:3004/ws            |
  |    → Join { room_id, room_token }    |
  |    → WebRTC negotiation              |
  |    → E2E-encrypted media flows        |
  |                                      |
  | 8. Hangup:                           |
  |    → MLS send: SystemMsg { call_hangup }
  |    → POST /api/calls/ring-end (ended)
  |    → close WebSocket                  |
```

## Call signaling (MLS)

Call signaling is carried inside MLS ciphertext for E2E privacy. System messages are sent **silently** (no generic notification):

| SystemMsg event | Sent by | Purpose |
|---|---|---|
| `call_invite` | Caller | Invite group members to a call (`callId`, `hasVideo`) |
| `call_answered` | Callee | Accept the call |
| `call_hangup` | Any participant | End the call |

The separate `POST /api/calls/ring` and `POST /api/calls/ring-end` endpoints handle the push notification layer (the backend cannot read MLS, so the caller's client explicitly tells it to ring other devices). Both are membership-gated.

## Call flow states

| State | Description |
|---|---|
| `idle` | No active call |
| `outgoing` | Call initiated, waiting for callee |
| `incoming` | Receiving a call (ringing UI) |
| `active` | Call connected, media flowing |
| `ended` | Call terminated |

## iOS CallKit integration

When the app is killed, CallKit is the only way to show an incoming call UI. The flow:

1. Caller's client → `POST /api/calls/ring`
2. Backend sends **direct APNs VoIP push** to iOS devices with a `voipToken` (ES256 JWT, topic `<bundle>.voip`), ids only, while the ring is live.
3. `PKPushRegistry` delivers the VoIP push → `CanariReportVoipCall` reports a CallKit call. The design, the rules and what is owed: [the native ring on the iPhone](#the-native-ring-on-the-iphone---pushkit-and-callkit-wp-c6-owner-2026-10-22).
4. User answers → writes `pending_call_accept.json` (group, call, caller, video) → fires accept deep link.
5. App unlocks → TS store drains `pendingCallAccept` → `CallService.answerFromSystemSurface` joins on those facts once the socket is up, with no invite awaited ([an answer from the ring joins on the ring's facts](#an-answer-from-the-ring-joins-on-the-rings-facts-2026-10-30)).
6. CallKit session ended on `didBecomeActive` (handed over to in-app WebRTC).

VoIP push tokens are persisted to `voip_token.txt` and registered via `/api/mls/push/register` (`voipToken` field).

## Android incoming call

`CanariFirebaseMessagingService` handles `call_ring` data pushes:

- Channel `canari_calls_v3` (IMPORTANCE_HIGH, `USAGE_NOTIFICATION_RINGTONE`, `setBypassDnd`), sounding Canari's ring `res/raw/canari_ring.wav` ([the incoming ring](#the-incoming-ring-canaris-own-owner-2026-11-01))
- `NotificationCompat.CallStyle.forIncomingCall` (API 31+)
- Full-screen intent (`USE_FULL_SCREEN_INTENT`) = `IncomingCallActivity`, a screen that asks - never the answer itself
- `FLAG_INSISTENT` looping ringtone
- 60 s timeout (`setTimeoutAfter`)
- Answer = deep link carrying group, call, video and caller (after the keyguard, from the call screen); Decline = the ring stops and the in-app hangup (`DECLINED`) reaches the caller ([the decline reaches the caller](#a-decline-on-the-ring-reaches-the-caller-2026-10-30))
- Caller named from `display_names.json`, photo from the avatar cache first, the network on a miss ([the native ring ships](#the-native-ring-ships-in-152-owner-2026-10-30))
- An app in front stands back only while its page holds the gateway socket (`foregroundPageRings`); at the PIN gate it rings ([an open app at the PIN gate](#an-open-app-at-the-pin-gate-rang-nothing-153-2026-10-31))

## Ring-end (stop ringing)

`POST /api/calls/ring-end` with reason (`answered` / `cancelled` / `ended`) is sent to **all** members including the caller's own devices. Both platforms also arm a local 60 s timeout for the NATIVE ring; **the iOS generic FCM alert has none** - a delivered banner stays until it is removed, which `call_ring_end` does best effort (by `canariCallId`) and app activation does (`CanariPushCancelMessageNotifications` clears every chat-deep-linked banner).

Ordering: `call_ring_end` must be processed **before** the foreground guard - a stale ring must clear even if the user opened the app.

## Sibling device awareness

`GET /api/calls/sibling-status` checks if another device of the same user is already in a call. Used to suppress incoming call UI on inactive devices.

## Key components

| Component | Role |
|---|---|
| `components/chat/CallOverlay.svelte` | The full-screen call (incoming, outgoing, in call, ended) and the call's one audio sink; mounted for the whole call |
| `components/layout/CallBanner.svelte` | The minimised call: a row of the root layout's banner column |
| `composables/useCallModel.svelte.ts` | The service's stores as runes, the status kind and the duration, for both; the local camera TRACK and the peer's live, unmuted video track |
| `stores/callView.svelte.ts` | `minimised`, and `callStatusKind` |

(Corrected 2026-10-15: this table named `CallUI`, `IncomingCallOverlay`, `CallButton` and
`CallDuration`, none of which exists.)

## Key services

| Service | Role |
|---|---|
| `CallService.ts` | WebRTC peer connection management, media capture, SFU signaling, ring/hangup push triggers |
| `workers/encryption.worker.ts` | E2E frame transform (AES-GCM, MLS-derived key); names a plaintext audio payload that is not Opus, per side, and proves a double encryption ([above](#audio-quality-measured-2026-10-19)); a VP8 frame behind its clear payload header, bound as additional data ([video](#video-lot-2-2026-10-20---vp8-behind-a-clear-header-held-by-every-transceiver)) |
| `utils/callVideoFrame.ts`, `utils/callVideo.ts` | The clear prefix of a video frame and the VP8 codec filter; the camera's constraints, its bitrate cap and `preferVp8` - imported by the rig, never copied |
| `utils/opusPacket.ts` | `isValidOpusPacket` - RFC 6716 section 3.4 rules R1-R7, the worker's witness |
| `utils/callE2eReport.ts` | the E2E worker report as one log line, and the engine facts it is read against ([above](#the-mi-9t-logged-no-worker-line-at-all-131-alpha2---the-worker-is-now-asked)) |
| `utils/callAudio.ts`, `utils/callPresence.ts`, `utils/callFailure.ts` | Sender audio parameters, presence, the typed initiate failure |
| `utils/chat/callSystemMessages.ts` | The ONE writer of a call's timeline record (started row, then final: duration or typed outcome) |

## API endpoints (chat-delivery-service)

| Method | Path | Description |
|---|---|---|
| POST | `/api/calls/initiate` | 403 `CALLS_DISABLED` when the [kill switch](#the-servers-kill-switch-and-the-metered-turn-budget-b12-b7-2026-10-21) is `off` (as are `room-token`, `ring` and `ice-servers`). Verify membership, bind the new room ID to the group (Redis `call:room:<id>`), return a room token + room ID + `ringTimeoutMs`. **Not LiveKit** - the SFU is the in-repo Rust `call-service`; the token is an HS256 JWT signed with `CALL_ROOM_SECRET` (`room_id`, `sub`, `group_id`), valid 5 minutes |
| GET | `/api/calls/room-token` | Get room token for recipient: 403 for a room bound to another group, 410 for an unknown/expired room or after the ring window |
| GET | `/api/calls/ice-servers` | Get ICE server configuration (Cloudflare TURN). STUN only with a typed `turn: { status: 'unavailable', code }` (`TURN_BUDGET_REACHED`, `TURN_METER_UNAVAILABLE`) once Cloudflare's metered egress for the month reaches the budget, or when the meter cannot be read |
| POST | `/api/calls/presence` | Report device presence in call |
| GET | `/api/calls/sibling-status` | Check sibling device call status |
| POST | `/api/calls/ring` | 403 `CALLS_VIDEO_DISABLED` for a video ring when the mode is `audio`. Fan out incoming-call ring to the group members whose [call permission](#the-call-permission---its-own-setting-per-conversation-decided-2026-10-18) allows it |
| PATCH | `/api/mls/groups/:groupId/calls` | Set the caller's call permission for one conversation (`{ allowed: boolean }`) |
| POST | `/api/calls/ring-end` | Stop the ring everywhere |

## See also

- [`services/call-service.md`](../../services/call-service.md) - SFU WebRTC relay
- [`services/chat-delivery.md#calls`](../../services/chat-delivery.md#calls) - Backend call endpoints
- [`protocols/mls-protocol.md`](../../protocols/mls-protocol.md) - E2E encryption for call signaling
- [`live.md`](live.md) - the livestream plan, built on this SFU once calls are revived

## The SFU runs six webrtc majors it has never placed a call on (2026-08-27)

Re-rated P1 -> P3 on 2026-10-01 and kept there when calls were revived (`1.5.0`): production's 1:1 calls are peer to peer through Cloudflare TURN, and the School drops the UDP the SFU needs, so no production call reaches this code; it becomes P1 the day the School opens UDP to it. The open line is in [backlog](../../backlog.d/group-calls-roster-resume-and-ios-ring.md#p3---the-sfu-runs-six-webrtc-majors-it-has-never-placed-a-call-on-2026-08-27-re-read-2026-11-11-video-through-the-sfu-is-what-is-left).

`apps/call-service` was brought back to compiling on 2026-08-27 after two Dependabot majors (`webrtc` 0.11 -> 0.17, `axum` 0.7 -> 0.8) had merged through a CI hole (closed: the crate is in the Rust matrix now). Verified: it builds, clippy is clean under `--all-features`, its ten unit tests pass. Not one of those ten runs the ICE stack. **Since 2026-10-09 `apps/call-service/tests/relay_path.rs` does, in CI**: two relay-only peers through an in-process TURN server carry a data-channel message and an SRTP packet ([cicd](../../cicd.md)). It places no call through the SFU and no browser peer - a green gate is not a working system.

Six majors of webrtc-rs is a different library. One change is known because it broke the build: `RTCIceServer::credential_type` is gone and its rule moved inside the crate - `RTCIceServer::urls()` returns `ErrNoTurnCredentials` for a `turn:`/`turns:` URL with an empty username or credential, where 0.11 accepted it. A misconfigured TURN entry used to degrade quietly and now fails the WHOLE ICE configuration for that peer connection; `build_rtc_ice_server` warns and names the offending server. The changes that did not break the build cannot be enumerated from a diff: the crate reworked ICE gathering, DTLS and the RTP/RTCP interceptor chain. The next bump (0.20) is a port, not a bump (see the port section below, and `.github/scripts/lib/ceiling.sh`).

**The call is placed in CI since 2026-11-01 (owner decision D3)**: two headless Chromes running
the app's E2E worker, relay-only through a throwaway coturn, call each other through the SFU on
every change that touches it, and the job passes only on audio frames decrypted under the other
browser's key ([call-service](../../services/call-service.md#the-end-to-end-call-in-ci)). It answers
the audio half below on 0.17 with no upgrade, the renegotiation path included; video, the PLI relay,
Cloudflare's TURN and a phone are still outside it.

**What settles it is one call**: two peers, audio and video, over the SFU, with TURN configured as production configures it (prod HAS it and has never used it) - the relay path, because that is where `ErrNoTurnCredentials` sits and a STUN-only test never touches it. Watch the peer connection reaching `connected`, the terminal ICE line the crate already logs, and whether renegotiation still lands (`main.rs` has a renegotiation path no test covers). It is taken BY HAND, with no call runner written (decided 2026-09-06): `CALLS_ENABLED` is flipped in the LOCAL tree only and put back. The twenty CALL rows (rung 15) stay NEVER RUN, deliberately - calls are UNVERIFIED on this build, not broken.

## The webrtc 0.20 port, measured 2026-09-15

Dependabot #431 offers `webrtc`
0.17.2 -> 0.20.5 and has sat red since 2026-09-07. The ceiling refuses it for the relay-path call,
which is correct, but that refusal said by omission that the bump would otherwise be mechanical, and
it would not. Reproduced locally (`cargo check` with `webrtc = "0.20.5"`, manifest restored
afterwards): **26 errors, with the imports not even resolving.** The crate's root went from about
twenty public modules to FIVE - `data_channel`, `media_stream`, `peer_connection`, `rtp_transceiver`,
`runtime`, plus `error` - so all nineteen of `main.rs`'s `use webrtc::...` lines break: `webrtc::api`,
`webrtc::ice`, `webrtc::ice_transport`, `webrtc::interceptor`, `webrtc::rtcp` and `webrtc::track` no
longer exist.

**0.20 is webrtc-rs re-founded as a thin async layer over the Sans-I/O [`rtc`](https://docs.rs/rtc)
crate**, and the shape of the port is visible from its own documentation:

| 0.17, what this SFU uses | 0.20 |
| --- | --- |
| `APIBuilder` + `MediaEngine` + `SettingEngine` + interceptor `Registry` | one `PeerConnectionBuilder` |
| `RTCPeerConnection`, a struct | `PeerConnection`, a TRAIT, driven by a background `PeerConnectionDriver` |
| `pc.on_track(Box::new(...))` and the other `on_*` closures | a `PeerConnectionEventHandler` trait you implement, async methods |
| `webrtc::track::track_local` / `track_remote` | `media_stream::track_local` / `track_remote` |
| tokio assumed | a `Runtime` trait; `runtime-tokio` is a default cargo FEATURE |

Three names have no same-named replacement at all: `RTCRtpSender` (now the `RtpSender` trait),
`RTPCodecType`, and `TrackLocalWriter`. `RTCPeerConnection` loses `close()` and `add_ice_candidate()`
from its inherent surface. The rest of the types survive by name but move, mostly re-exported from
`peer_connection` out of `rtc`.

**This changes the ORDER of what is owed, not the verdict.** The call is still the gate, because a
ported SFU that compiles is exactly the same nothing the current one is - six majors unplaced becomes
nine majors unplaced. But whoever writes rung 15 CALL to retire the refusal should know they are
retiring it against a crate this service has to be rewritten onto first, and should consider whether
the port and the call belong in the same piece of work. (The refusal itself left the ceiling on 2026-10-09, retired by `relay_path.rs`; the by-hand call stays owed.) The refusal text in
`.github/scripts/lib/ceiling.sh` now says both.

### The call key follows the group's epoch (2026-12-10)

Group call keys are the MLS exporter at ONE epoch (`mls-webrtc-media-group-v1`, context
`<callId>|<user>`). Derived once at setup, they left two holes: a member admitted at E+1 cannot derive
the epoch-E keys (it joined and heard nothing), and a member REMOVED during the call kept the very key
the call went on sealing under (a forward-secrecy gap). Now every participant derives again at each
epoch move, with the same label and context, entirely in the WASM/MLS layer (`exportSecret`); no key
leaves the device and only `keyFingerprint` reaches a log. 1:1 calls are out of scope: they keep the
`v2` label and per-direction keys, and carry no key id.

- **The key id is in the frame.** `callKeyId(epoch)` is the low 16 bits of the epoch, written in the
  FIRST TWO BYTES OF THE 12-BYTE IV (`utils/callFrameAad.ts`, `writeKeyId`/`readKeyId`), leaving 80
  random bits. The IV is authenticated by AES-GCM, so a flipped id opens nothing; the frame length
  and layout are unchanged. A receiver picks the generation by the id and NEVER by trial decryption.
- **The trigger** (`utils/callKeyRollover.ts`, started by `CallService.startKeyEpochWatch`) ARMS
  `whenGroupFrameApplied`, THEN runs the roll's ONE-EXPORT probe on EVERY wake (never a read of
  `getEpoch`, a JS cache that can lag native state on Tauri: gating on it missed a removal the native
  group had already processed, and the member went on sealing under the key the removed one holds).
  The export's own epoch decides, and it rolls when that differs from the held one: exactly one
  rollover per epoch moved, none for a plain message (which costs one export). Derivation
  (`deriveGroupCallKeysAt`, `deriveSenderKeyAt`) reads the epoch before and after its exports and
  derives again only if a commit was observed between, so the keys of one set are of one epoch.
  **The epoch is PROVED, not inferred** (2026-12-10, review of #4741): `exportSecretAtEpoch` returns
  `{secret, epoch}` from ONE group state (one WASM call, one Tauri command under one manager lock),
  the key id derives from THAT epoch, and a set is retried only when its exports OBSERVABLY disagree.
  The roster is read before and after the derivation (`deriveGroupCallKeysForRoster`) and the set is
  derived again if it changed.
- **A failed roll never leaves sealing under a stale key.** The watch keeps looping; a failed roll is
  reported (`onRollFailed`), `CallService.holdSending` posts `holdSend` (the worker drops its send
  key and every outgoing frame, receive keys kept), logs at ERROR, toasts once and rejects the legs
  waiting on `rollWaits`. The next wake retries, and a roll that lands resumes sending. A roll and
  its answer carry a `rollId`, so a `keyError` of another command is never read as this roll's.
  **Whether the group moved is decided by the EXPORT's epoch, never `getEpoch`, in BOTH directions** (a
  JS cache on Tauri that can lag or read empty: a cache that lags never HIDES a move the export
  proves, and one that disagrees never forces a roll the export denies): ONE export (this device's own key, not one per member) proves the
  epoch first, and keys at the epoch the worker already holds mean nothing is derived further or
  posted (no roll, no hold). Said once per distinct `getEpoch` reading, and at WARN only for a real
  defect (no entry, i.e. 0, or a reading ABOVE the proven epoch); a reading below the held epoch is
  an ordinary refresh in flight, debug only. Never a memo of the cache's answer, which could hide a
  real move. Unless sending is withdrawn: then that same-epoch
  set IS the roll that restores it, and the worker reinstalls ONLY the send key (same id: no
  receive key touched, no `previous` faked, no peer reported as never switched). `holdSend` keeps the
  send DIGEST, and a same-id restore carrying another key is refused (`keyError`, ERROR in the page). A worker re-keyed while held gets `holdSend` queued right behind
  `setGroupKeys`, before any frame can be sealed.
  **A hold is retried by the next wake** (the loop calls the roll on every wake, and the roll restores
  a withdrawn send key even at the held epoch): a probe that failed during a lagging-cache wake
  would otherwise leave sending held for the rest of the call. One attempt per wake, so a refusal
  that repeats (a digest refusal) never spins, and is said at ERROR ONCE per distinct cause (like the
  toast), with the count of later refusals said when a roll lands or the call ends.
  A quiet group has no further event to retry on, so after a failed roll nothing re-arms until
  the group's next frame, drain or catch-up: it FAILS CLOSED (muted, with the toast), never open.
  A tap-to-retry on the toast is not built (the toast carries no action).
- **Wake sources** (`whenGroupMayHaveMoved`): a frame applied, a drain (skipped when already
  drained) and a catch-up pass, the same things `callGroupCurrent.ts` races.
- **The switch is one worker command**, `rollGroupKeys {keyId, send, receive[]}`, applied in post
  order: the sender seals under the new key from that command on (its key and id are read together
  before the first await, so a frame never mixes generations). The whole set is imported before any is
  applied, all or nothing; a roll to the key id already current is refused with `keyError`.
- **The overlap ends by an event.** Per sender the worker holds the current key and at most one
  previous. The FIRST frame of that sender opening under its current key retires the previous key
  (`previousKeyRetired`); a straggler under the retired id is counted (`lateRetired`) and dropped. A peer that never switched
  (a second roll while its previous key was still held) is logged `peerNeverSwitched` and its
  abandoned id is counted apart (`neverSwitched`), never as a late straggler.
  No timer. What it would mean if wrong: a sender that never switches keeps being heard under the
  previous key and nothing is lost; one whose first new frame is lost merely keeps the previous key
  a frame longer. An unknown id is refused loudly (`unknownKeyId`, ids only, WARN); a peer whose
  frames only ever carry unknown ids (never a known one) surfaces as `undecryptable` after the usual
  threshold instead of being skipped forever.
- **A proven move withdraws the send key BEFORE the derivation.** As soon as the probe proves the
  group moved, the page posts `holdSend` (and raises `sendHeld`), then derives the N+1 set: no frame
  is sealed under the old key while the derivation runs. The `rollGroupKeys` command installs the new
  send key and so releases the hold; an early return leaves `sendHeld` raised, so the next wake's
  same-epoch roll restores sending. This hold is no failure: no ERROR, no toast (those are for a
  failed roll, `sendHeldReported`).
- **The EPOCH is the discriminator, and the probe decides on it alone - an ASSUMPTION, [open](../../open-questions.md#is-the-mls-epoch-a-complete-discriminator-for-a-calls-media-key).**
  The probe's export names its own epoch; the keys roll when it differs from the held one (or
  sending is withdrawn). A same-epoch-different-secret state was never shown reachable: an external
  rejoin or a re-add Welcome is a NEW commit, so a new epoch and a new key id, and the 16-bit key id
  only wraps after 65 536 epochs inside one call. What is NOT proven: a device that merged a commit
  the server never stored could rejoin at the same epoch NUMBER with another secret. Comparing secret
  bytes and replacing in place under the same id was tried and REVERTED, for a reason that holds
  either way: it defeats the worker's stale-receive-key guard. An `ensureReceiveKey` exported under
  the old secret that lands after the replace is accepted under the SAME id, overwrites the peer's
  current key, and nothing ever rolls again (the peer is silent until the next epoch). Under
  distinct ids that late key is the typed `staleKeyId` instead.
- **A failed export is typed at the throw, from a fact, and a removal is read from the
  conversation row first.** The page asks (`whyLeftGroup`, never the error message), in this order:
  (1) the conversation row is retired as removed (the chat notifier's `isConversationRemoved`),
  WHATEVER the MLS state: a row retired on a server refusal or an outbound refusal (`recordEviction`
  misses), by discovery's `markRemoved` or by a self-leave is the removal even while the group state
  is still held and active (a later Welcome is a new join, a later call: this one has ended);
  (2) `isGroupActive` false (the Remove commit applied, the state still held); (3) a throwing read
  (an unheld group) with the row NOT retired is a repair in flight (fork recovery, a re-admission
  awaiting its Welcome): `CallKeyExportError`, sending withdrawn, rejoined by the next group event.
  No removal path drops the state first as a rule, and not every one writes the row, so two wakes are
  kept, each covering what the other cannot (both start at `setupGroupEncryption`, BEFORE the first
  roll, and stop at cleanup):
  - `conversationRetiredEvents.ts` (`retireConversation` announces): a retired row is KEPT, so the
    wake covers it and no follower hears of it. Only a WAKE: the call re-reads the row and never
    trusts the announcement.
  - the group follower `removed` (`groupFollowers.ts`): the purge paths (a `groupDeleted` from a
    sibling device, `purgeLocalConversationRecord`, `purgeOrphanGroup`, a dismissed discovery
    entry, the end of a self-leave) DELETE the row and write no `removed`, so there is no durable
    fact a late reader could consult; the subscription taken at the setup start is what covers the
    setup window. This one is decisive by itself (the conversation was deleted from this device).
  A missing row alone stays non-decisive (a distribution group, a cold start before rows load). A
  row retired BEFORE the setup began, with the state held, wakes nothing (the listener hears only
  what happens after it subscribed), so the setup reads the row once when the watch starts; a
  retirement DURING the setup does wake the listener. A removal ends the call locally (`leaveRemovedCall`: ERROR, toast
  `call_group_membership_lost`, no hangup notice, no call record written into the conversation the
  device left; nothing for a call already showing its ended summary). The toast says "removed from
  this conversation", slightly off for a self-leave. Anything else is `CallKeyExportError`: sending
  stays withdrawn (fail-closed) and the ERROR line names what clears it, `clearedBy` = the next
  group event, never a clock. A repair drop is rejoined: the rejoin's external join
  (`noteGroupCommitSettled`) or Welcome frame wakes the watch, which restores sending. The session
  ending ends the watch, and the call with it.
- **A stale receive key is typed, not a failure.** `addReceiveKey` for a key id other than the call's
  current one (derived for a generation a rollover has replaced or is replacing) is answered with the
  typed `staleKeyId` (never a prose `keyError`): the leg joins `rollWaits`, derives again after the
  roll, and the stale key is never stored (the page records a late key in `keys.receive` only once
  the worker answered `peerKeyReady`). `addReceiveKey` also works during a send hold: receiving
  needs no send key, only a keyed call.
- **The one remaining window** is commit-delivery skew: a sender that already processed the commit
  seals under key E+1 before a receiver has, and the receiver refuses those frames as an unknown id
  until its own rollover installs the key (the same event that wakes it). It is bounded by the commit's
  delivery, not by a clock, and nothing is retried.
- **A member admitted at E+1** is keyed at E+1 on its first derivation (after its Welcome) and gets
  the same key as the others (`callKeys.test.ts`). A late participant keyed across a rollover waits on
  the next rollover (`rollWaits`) instead of installing a key of the wrong generation
  (a key id other than the send key's is answered `staleKeyId` and routed to the roll waiters).
- **Forward secrecy.** A removed member is absent from the new set: the worker drops its keys at the
  roll, and no new frame is sealed under a key it holds.
- **Compatibility: v1.10.0 and alpha.2 builds are REFUSED, not shimmed.** They seal with a random
  12-byte IV and one fixed key, so they cannot share a call with this wire. The client's
  `GROUP_CALL_VERSION` is now 2 (mesh with epoch-keyed media) and the server's
  `GROUP_CALL_MESH_VERSION` is 2: a version-1 build is refused a room token and is never rung
  (`GROUP_CALL_CLIENT_TOO_OLD`). The SFU version moved from 2 to 3 to keep the scale ordered
  (0 none, 2 mesh, 3 SFU; 1 retired). Group calls stay OFF in production (`group_calls_mode`).
- **Deploy order gate for `group_calls_mode`.** The mesh opens ONLY after the server carrying mesh
  version 2 is deployed on that estate. A version-2 client meeting the OLD server (the stores ship
  before production's server deploys) is read there as SFU version 2: with the mode on `mesh` and
  `call_relay` set it would be signed a relay token and the client fails loudly with
  `RoomTokenModeUnsupportedError`. Before flipping, count what the fleet declares:
  `SELECT "groupCallVersion", count(*) FROM push_token GROUP BY 1;` (0 none, 2 mesh, 3 SFU; a `1`
  is a retired build and is refused). Production has group calls off today.
- **Pinned by** `encryption.worker.test.ts` (roll switches the sender id, old and new ids open, unknown
  id refused, retire on first current frame, removed peer dropped, flipped id refused, rollover
  refusals), `callKeyRollover.test.ts` (exactly one roll per epoch move) and `callKeys.test.ts`.

### A call is not sealed behind its own membership commit (2026-12-10)

Found while reading the dev reproduction of a re-added member not ringing (1.10.1-alpha.2, three
browser seats, 30 runs). **The reproduced 8 of 16 were dialled by the PEER, not by the client doing
the add**, so they are the member-admitted-during-a-call case
([2026-12-17: the call can be joined from the conversation](#the-relay-states-an-emptied-group-room-and-an-ongoing-group-call-is-joined-2026-12-17)), which
this change does NOT fix. What it closes is a separate, real ordering gap on the ADDING client:

`epochSendBarrier` orders a send against a commit only from the moment the commit holds the MLS
mutex, and an invitation spends seconds before that (device reads, KeyPackages, premise checks). A
call dialled by the same client in that window sealed its invite at the epoch before the add, where
the invitee is not a member. A test shows it (`CallService.p2p.test.ts`).

- **The dialog does not lie about the state.** The invitee is shown as joining (`pendingInvites`,
  `joiningRows`) until the invitation ends; the call ignored that state, not the panel.
- **An ordering, not a delay.** `utils/chat/ownMembershipCommit.ts`: the invitation gesture
  (`processBulkAddition`, lowered once the Welcomes are delivered and in a `finally`; and a follower
  tab's delegated invite) raises a per-group hold; `CallService.startCall` awaits it BEFORE the server
  initiate, so the ring and the invite both see the new roster and epoch. A hangup during the wait
  abandons the setup at once (`assertSetupLive`); a decline or an ordinary message never waits.
- No key material, and nothing inside `BaseMlsService`, is touched.
- **An add whose outcome is unknown** (`CommitOutcomeUnknownError`) lowers the hold when the gesture
  returns; the group then takes no send until the kept commit is resolved (the unresolved-commit gate
  of `runCommitTransaction`), which a call signal meets like any send. Not separately tested here.
- **Still open:** a REMOVE is not held (a call during this client's own Remove still seals at the old
  epoch, harmless for the removed member, who is meant to miss it); a dialler genuinely behind the
  commit; a dial from another tab than the one holding the invitation; and a FOLLOWER tab's wait is
  as long as the leader's answer, unbounded while the leader sits at the PIN gate (the hangup still
  works, so the person is never trapped).
