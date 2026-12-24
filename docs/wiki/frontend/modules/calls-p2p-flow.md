# Calls: the 1:1 peer-to-peer flow, its switches and its guards

Part of the [calls module](calls.md). A 1:1 call goes DIRECT between the two clients, Cloudflare TURN is the
last resort, and the host carries only signalling over the 443 it already serves (the School border drops the
host's outbound UDP, so an SFU path can never connect from production; 1:1 calls need nothing from the
school's IT department, [realtime-media-feasibility](../../infrastructure/realtime-media-feasibility.md#8-what-works-with-no-port-opened-by-the-dsi-measured-2026-10-16)).
Server half: [call-service p2p mode](../../services/call-service-p2p.md#peer-to-peer-mode).

## Three findings that still bind the code

1. **A silent push frame carries no `senderName` or `groupName`.** Both are unbounded user text, the payload
   is cleartext to FCM and APNs. A `call_invite` is a silent frame, so a banner takes the name from the
   device's own store or an alert push, **never by restoring the fields**
   ([push-payload](../../../../apps/chat-delivery-service/src/services/push-payload.ts),
   [chat-delivery](../../services/chat-delivery-push-transport.md#one-gateway-one-half-per-platform)).
2. **A ring obeys the conversation's own CALL PERMISSION, not its notification level** (decided 2026-10-18,
   [permission](calls-resilience-and-permission.md#the-call-permission---its-own-setting-per-conversation)).
3. **The network blocker was removed by DESIGN, not by an outbound rule**: the SFU's TURN client (webrtc-rs
   0.17) speaks only UDP 3478 to Cloudflare TURN, which the host cannot send, so the SFU path cannot connect
   from production. Only a group call through the SFU would ever need ONE outbound rule (never granted).

## The build switches (`frontend/src/lib/features.ts`, pinned by `features.test.ts`)

| Constant | Value | Holds |
|---|---|---|
| `CALLS_COMPILED` | `true` | the store binaries' in-app calling WITHOUT the native ring: `audio` background mode, the microphone purpose strings, the Android microphone foreground service |
| `CALLS_NATIVE_RING_COMPILED` | `true` | the NATIVE ring ([native ring](calls-native-ring.md)); never on while `CALLS_COMPILED` is off (asserted) |
| `CALLS_ENABLED` | `CALLS_COMPILED \|\| deployEnvironment() === 'development'` | the in-app call buttons, `startCall`, `handleCallSignal`, the sibling check |
| `CALLS_VIDEO_ENABLED` | `CALLS_ENABLED` | the video-call button and the camera controls; in production behind `calls_mode = audio_video` |

`VITE_DEPLOY_ENVIRONMENT=development` is written by `build.yml` for dev web and by `android.yml` / `ios.yml`
for every pre-release (those pipelines refuse a pre-release whose backend is not `dev.canari-emse.fr`). A
local build sets nothing: set it in `frontend/.env` to call locally.

**`callsCompiled.test.ts` is the one test that makes the switches agree**: the ring's four (Kotlin
`CALLS_ENABLED`, ObjC `kCanariCallsEnabled`, `voip`, `USE_FULL_SCREEN_INTENT`) agree with
`CALLS_NATIVE_RING_COMPILED`; `audio` and the microphone purpose strings (base `Info.plist`, `fr.lproj`,
`en.lproj`, `project.yml`) agree with `CALLS_COMPILED`; the camera string names video calls exactly when a
store binary carries video; no build step (`ios.yml`, gradle) writes a call switch in. It reads text: it
proves what is written, never what runs. (An agreement fails a revival commit only when it forgets one
switch; a hard-coded "off" fails it for doing its job.)

**The Android push lane stays closed to silent frames.** The Kotlin silent-frame guard is `silent &&
isKeyDistribution != true`: flipping the switch must NOT decrypt every silent frame again (every read receipt,
10.7 s of Argon2 each on a Mi 9T) to find the rare silent `call_invite`. Every caller rings through the
cleartext `call_ring` push, sent and awaited BEFORE the MLS invite (a refused ring ends the call), and stops it
with `call_ring_end`. `pushSilentDecrypt.test.ts` fails if the guard reads the switch again.

## The flow

Ring and hangup are MLS `call_invite` / `call_answered` / `call_hangup`, silent, over the chat socket (an OPEN
app rings; a closed one rings through the native ring).

0. `POST /api/calls/initiate` binds the room id to its group in Redis (`call:room:<id>`, TTL = ring window + 4 h
   horizon) and returns `ringTimeoutMs`, THE ring window (`CALL_RING_TIMEOUT_SEC = 60`, chat-delivery
   `calls.service.ts`, the single source), relayed in the invite (`CallMsg.ring_timeout_ms`, a duration: no
   device compares clocks). `GET /calls/room-token` refuses a room bound to another group (403), an unknown or
   expired one (410) and a request outside the window (410): the deadline is enforced there, on one clock.
   **The window OPENS at the caller's `POST /calls/ring`**, sent and awaited BEFORE the invite, so no callee
   can learn of the call before the server would issue it a token, and nothing the caller does first (ICE
   servers, a microphone prompt, key derivation) eats into the callee's 60 s. Only the room's caller may open
   it, once: the deadline is its own key `call:room:<id>:answer_by`, one `SET NX` that expires with the binding
   (a TTL never restarted). A refused ring rings nobody (no invite, no missed call; the caller reads
   `call_setup_failed`). A call hung up while its ring was in flight is not invited, armed or published, and a
   second ring-end follows the completed fan-out. The server's clock starts a little BEFORE the callee's timer
   (the invite's delivery time): an answer in that stretch is told `call_over` (a 410 mapped by
   `describeCallFailure`), never a failure.
1. `GET /api/calls/ice-servers` BEFORE ringing (caller) or joining (callee): a server without TURN credentials
   answers 503 and the call fails there, not after the callee answered. A call failing before its invite
   (initiate refused, no ICE servers, no microphone) writes NO missed-call message.
2. `wss://<origin>/api/call` -> `{ type: 'Join', room_id, room_token, mode: 'p2p' }` -> `Joined`.
3. When both are in, the relay sends `PeerReady { initiator }`: the caller (first in) offers; the callee is the
   POLITE side of perfect negotiation and never opens. `negotiationneeded` drives every offer (a later camera-on
   renegotiates the same way).
4. `Offer` / `Answer` / `IceCandidate` cross the relay verbatim. `iceTransportPolicy: 'all'`
   (`CALL_ICE_TRANSPORT_POLICY`, decided 2026-10-18, not to be re-opened): host, server-reflexive, then the
   Cloudflare relay. Each party can learn the other's public IP, only after the callee answers.
5. On `connected` the client logs `[Call] selected path pair=<local>/<proto>-><remote>/<proto> relayed=yes|no
   [relay_proto=] [rtt_ms=]` (`utils/callStats.ts`, no address), a DIAGNOSTIC written again whenever the
   selected pair changes (`selectedPathToLog`); the TURN budget never reads it. Then a `[CALL_REPORT]` every
   10 s and at the end, with rates, loss, audio levels, the E2E worker's frame counts
   ([revival plan section 6](calls-revival-plan.md#6-observability---a-call-report-that-carries-evidence)).
6. `PeerLeft` (hangup, away seat expired, or this device replaced by a sibling) ends the call; a second
   `PeerReady` rebuilds the peer connection, `PeerReady { resumed: true }` keeps it
   ([blip](calls-resilience-and-permission.md#a-network-blip-does-not-end-the-call)).
7. **The ring window.** Both sides arm a timer of `ringTimeoutMs`. The caller's, if no `PeerReady` came, ends
   the call MISSED (hangup + ring-end `cancelled` + the missed-call line). The callee's only covers a caller
   that vanished silently (the ring stops, nothing is written). What is deterministic is that both read the
   server's one value and a late answer is refused by the server's own deadline. An invite with no window does
   not ring and is logged.

Calls are offered in **direct** conversations only for 1:1: the room seats two users, a third is `Refused {
reason: 'room-full' }`, a token for the same room id signed for ANOTHER group is `Refused { reason:
'group-mismatch' }` before it is seated. (Group calls: [mesh](calls-group-mesh.md).)

**E2E is mandatory, never degraded.** No `RTCRtpScriptTransform` -> `CallE2eUnsupportedError` before any
request, toast `call_e2e_unsupported`. No legacy `createEncodedStreams` path, no `VITE_CALL_E2E_ENCRYPTION`,
no "not encrypted" badge; a transform that fails to attach ends the call. **A RECEIVER transform must be
attached to the receiver of the transceiver `addTrack` created, BEFORE negotiation**: attached in `ontrack`
to an already-running receiver it never saw a frame (the call connects, packets arrive, every sample is
concealed silence; Chrome 155). For a transceiver a RENEGOTIATION created, attaching in `ontrack` decrypts
every frame. `initPeerConnection` does it; an `ontrack` attach logs a WARN. The worker counts a failed decrypt
as `decryptError` only.

## Media keys and what the user is told

- **One key per direction, every frame bound to its kind** (`utils/callKeys.ts`, `utils/callFrameAad.ts`,
  `workers/encryption.worker.ts`). Each end derives from the conversation's CURRENT MLS epoch
  (`setupEncryption`, the caller before the ring, the callee after the answer): `exportSecret(groupId,
  'mls-webrtc-media-v2', '<callId>|<sender role>', 32)`, the role `caller` on the device that rang
  (`startCall`) and `callee` on the one that answered (`acceptCall`), never the relay's `initiator` (a resume
  or a replaced device can change it). The worker imports the send key for `encrypt` ONLY and the receive key
  for `decrypt` ONLY and refuses a pair of EQUAL keys. Every frame's AES-GCM additional data is
  `canari-call-v2|<audio|video>` plus the bytes kept in clear (none for audio, the VP8 payload header for
  video). **The kind is handed to the worker by the page** in each transform's options (`{ side, kind, epoch }`,
  the track's own `kind`), never read off the frame's class name; a transform with no kind forwards nothing
  and says so. So the two directions never share a `(key, nonce)` space, a reflected frame fails, an audio
  frame offered to the video receiver fails, another call's frames fail. **Not covered: replay within one
  direction and kind** (no sequence number is bound; DTLS-SRTP's own replay window below the transform stands
  there). The wire `mls-webrtc-media-v2` + AAD is incompatible with every earlier build; no shim
  ([legacy-compatibility](../../legacy-compatibility.md#nothing-to-remove---a-call-media-frame-is-v2-only-2026-10-21)).
- **The call keys follow the group's epoch**: `CallService` holds the periodic leaf refresh of its call's group
  from leaving `idle` until the call is over
  ([mls-protocol](../../protocols/mls-protocol.md#the-periodic-leaf-refresh)); it holds only THIS device, so
  another device or member can still move the epoch while a call is set up (the class `onUndecryptable`
  reports).
- **F5 - a mismatch the user SEES.** Each receiver transform counts decrypt FAILURES while it has decrypted
  nothing; at `DECRYPT_MISMATCH_FAILURES` (100, about two seconds of audio) the worker posts `undecryptable`
  once (a matching key opens the very first frame, so a working call never reaches it: a proof, not a timer).
  `CallService.onUndecryptable` reads it against THIS peer connection's evidence: no receiver decrypted
  anything (`e2eReceiverSeen`) -> `ERROR E2E key mismatch` and the `call_e2e_key_mismatch` notice, once per
  call; another receiver decrypts -> an ERROR line, no notice; a stale epoch (a replaced device's dead peer
  connection) -> ignored. The call is not ended; the user is told and hangs up. A key AGREEMENT over
  signalling is not built: two exported logs settle it (one side's `send_fp` equals the other's `recv_fp`).
- **A setup never outlives its call**: every await of `startCall`/`acceptCall` is followed by
  `assertSetupLive` (a sequence bumped at each setup and cleanup): a late microphone is stopped, late keys
  zeroed and never posted, no socket or ring follows (`CallSetupAbandonedError`, no toast). The ended summary
  counts as over too (ICE connecting inside it never turns `ended` back into `incall`, which would skip
  `cleanup` and leave the microphone open); the signalling socket checks the same sequence before it opens;
  `cleanup` settles a pending worker-key wait.
- **The key log is a hash**: `media keys derived from MLS (role= send_fp= recv_fp=, sha256)`, the first 4 bytes
  of each key's SHA-256 (`keyFingerprint`), never key bytes (a build before 2026-10-21 printed key bytes:
  never paste its `fp=` line).
- **Who sees what** (register row C21 and the Cloudflare Realtime TURN processor row in the
  [register](../../compliance/register-of-processing.md), `/legal/privacy` "Appels audio et video"): each
  party learns the other's IP only after the callee answers; Cloudflare sees every ANSWERED call (IPs, time) and
  its TURN relays some (IPs, time, volume, never audio); `hasVideo` is read at the ring and passed in the push
  but never stored.

## A call is never placed across a block (WP-C7)

No call crosses a block in either direction, also in an existing conversation: `403 { code: 'USER_BLOCKED' }`.
`initiate` refuses before a room is bound (no ring window, no invite, nothing rings in-app or native); `ring`
refuses again before the fan-out and the answer window (a block set while the caller waits on the first
microphone prompt is caught there, and a refused ring ends the call on the client); `room-token` refuses for a
block set while the call rang (the callee asks for the token BEFORE it sends `call_answered`, so a refused
answer tells nobody it was answered). The client reads `CallInitiateError.code` and says `call_unavailable`,
never who blocked whom ([moderation-and-blocking](../../moderation-and-blocking.md#what-a-block-does-exhaustively)).
A MODIFIED client that sends the MLS `call_invite` itself does not ring the in-app UI either:
`handleCallSignal` asks `isBlockedWith` first, and a failure to ask does not ring (ERROR). Pinned by
`calls.service.spec.ts`, `callFailure.test.ts`, `CallService.callsEnabled.test.ts`, `CallService.p2p.test.ts`.

## The dev estate

The dev TURN secrets (`DEV_CLOUDFLARE_CALLS_API_TOKEN`, `DEV_CLOUDFLARE_TURN_KEY_ID`) exist; `serve-dev.yml` and
`env-manifest.tsv` read them and `docker-compose.dev.yml` hands them to chat-delivery (the secrets alone change
nothing). Unset, dev answers 503 on `/api/calls/ice-servers` and every call fails at step 1, by design, not
as a fallback to STUN only. Dev seeds `calls_mode = audio_video` (`tools/dev-seed/seed.ts`).

## How to verify

`apps/call-service/tests/p2p_signalling.rs` (the real binary over real WebSockets: pairing, roles, verbatim
forwarding, refusal of a third user / another group / a mode mismatch, a socket closed on a frame over 64 KiB)
and `src/p2p.rs`; `calls.service.spec.ts` (a room bound to its group; refusals outside the window);
`CallService.p2p.test.ts` (Join p2p, roles, offers only as initiator, answers as polite, no transform ->
refuse, rebuild on replacement, ring window on both sides, no missed call for a call that never rang);
`encryption.worker.test.ts` (two known-answer vectors, reflection, wrong kind, equal keys), `callKeys.test.ts`.
Bench procedure: [check CALL-L1](../../device-checks-media-calls.md#call-l1-a-11-audio-call-between-the-two-bench-phones).
Owed on a phone: row 0, an idle call across the production path (the keepalive Pong across nginx and the
tunnel, no `held dead`).
