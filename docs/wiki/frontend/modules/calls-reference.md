# Calls: architecture, signalling, endpoints and the SFU notes

Part of the [calls module](calls.md).

## Responsibilities

- WebRTC audio/video calls within MLS groups (E2E encrypted); CallKit on iOS (native incoming UI, app killed); full-screen intent and
  ringing on Android; room-token management via [`chat-delivery-service`](../../services/chat-delivery-internal.md#calls-callscontrollerts);
  the SFU relay via [`call-service`](../../services/call-service.md) (WebSocket signalling and media forwarding); sibling-device
  detection (a call on another device hides the incoming UI).

## Flow

1. The caller taps call: `POST /api/calls/initiate` returns `roomId` + `roomToken`.
2. MLS send of a silent SystemMsg `call_invite` (`callId`, `hasVideo`; no generic notification).
3. `POST /api/calls/ring`: the backend fans out the ring (FCM `call_ring` for Android's CallStyle, APNs VoIP for CallKit).
4. The callee answers: MLS `call_answered`, `POST /api/calls/ring-end` (`answered`).
5. Both connect to `call-service` (`/ws`), `Join { room_id, room_token }`, WebRTC negotiation, E2E-encrypted media.
6. Hangup: MLS `call_hangup`, `ring-end` (`ended`), close the socket.

Call signalling is inside MLS ciphertext; the separate `ring` and `ring-end` endpoints are the push layer (the backend cannot read MLS,
so the caller's client tells it to ring other devices); both are membership-gated. SystemMsg events: `call_invite` (caller),
`call_answered` (callee), `call_hangup` (any participant). Client states: `idle`, `outgoing`, `incoming`, `active`, `ended`
(`CallService` itself uses `calling`, `incoming`, `incall`, `ended`, `idle`).

- **iOS CallKit**: with the app killed, CallKit is the only incoming UI. The backend sends a **direct APNs VoIP push** to devices with a
  `voipToken` (ES256 JWT, topic `<bundle>.voip`, ids only, while the ring is live); `PKPushRegistry` delivers it and
  `CanariReportVoipCall` reports a CallKit call ([native ring](calls-native-ring.md)); answering writes `pending_call_accept.json` and
  fires the accept deep link; the app drains `pendingCallAccept` and `CallService.answerFromSystemSurface` joins on those facts
  ([answer from the ring](calls-answer-from-ring.md)); the CallKit session ends on `didBecomeActive`. VoIP tokens persist in
  `voip_token.txt` and register via `/api/mls/push/register` (`voipToken`).
- **Android incoming call** (`CanariFirebaseMessagingService`, `call_ring` data push): channel `canari_calls_v3` (HIGH,
  `USAGE_NOTIFICATION_RINGTONE`, `setBypassDnd`, Canari's ring), `CallStyle.forIncomingCall` (API 31+), a full-screen intent to
  `IncomingCallActivity` (a screen that asks, never the answer itself), `FLAG_INSISTENT`, a 60 s `setTimeoutAfter`; Answer is a deep
  link carrying group, call, video and caller; Decline stops the ring and the in-app hangup (`DECLINED`) reaches the caller
  ([decline](calls-answer-from-ring.md)); the caller named from `display_names.json`, photo from the avatar cache first; an app in
  front stands back only while its page holds the gateway socket (`foregroundPageRings`), at the PIN gate it rings.
- **Ring-end**: `POST /api/calls/ring-end` (`answered` / `cancelled` / `ended`) goes to ALL members including the caller's own devices.
  Both platforms arm a local 60 s timeout for the NATIVE ring; **the iOS generic FCM alert has none** (a delivered banner stays until
  removed: `call_ring_end` does it best effort by `canariCallId`, app activation clears every chat-deep-linked banner,
  `CanariPushCancelMessageNotifications`). `call_ring_end` must be processed BEFORE the foreground guard: a stale ring clears even if
  the user opened the app.
- **Sibling devices**: `GET /api/calls/sibling-status` says whether another device of the same user is in a call, to suppress the
  incoming UI on inactive devices.

## Key components and services

| Piece | Role |
|---|---|
| `components/chat/CallOverlay.svelte` | the full-screen call (incoming, outgoing, in call, ended) and the call's one audio sink; mounted for the whole call |
| `components/layout/CallBanner.svelte` | the minimised call: a row of the root layout's banner column |
| `composables/useCallModel.svelte.ts` | the service's stores as runes, status kind and duration; the local camera track and the peer's live unmuted video track |
| `stores/callView.svelte.ts` | `minimised`, `callStatusKind` |
| `CallService.ts` | WebRTC peer connection, media capture, SFU signalling, ring/hangup push triggers |
| `workers/encryption.worker.ts` | E2E frame transform (AES-GCM, MLS-derived key); names a plaintext audio payload that is not Opus, per side, and proves a double encryption ([diagnostics](calls-e2e-bypass-and-media-diagnostics.md)); a VP8 frame behind its clear payload header, bound as additional data ([video](calls-video.md)) |
| `utils/callVideoFrame.ts`, `utils/callVideo.ts` | the clear prefix of a video frame, the VP8 codec filter, the camera constraints, its bitrate cap, `preferVp8` (imported by the rig, never copied) |
| `utils/opusPacket.ts` | `isValidOpusPacket` (RFC 6716 section 3.4 rules R1-R7), the worker's witness |
| `utils/callE2eReport.ts` | the E2E worker report as one log line and the engine facts it is read against |
| `utils/callAudio.ts`, `callPresence.ts`, `callFailure.ts` | sender audio parameters, presence, the typed initiate failure |
| `utils/chat/callSystemMessages.ts` | the ONE writer of a call's timeline record ([call record](calls-call-record.md)) |

## API endpoints (chat-delivery-service)

| Method | Path | Description |
|---|---|---|
| POST | `/api/calls/initiate` | 403 `CALLS_DISABLED` when the [kill switch](calls-kill-switch-and-turn-budget.md) is `off` (as are `room-token`, `ring`, `ice-servers`). Verifies membership, binds the new room ID to the group (Redis `call:room:<id>`), returns a room token, room ID and `ringTimeoutMs`. **Not LiveKit**: the SFU is the in-repo Rust `call-service`; the token is an HS256 JWT signed with `CALL_ROOM_SECRET` (`room_id`, `sub`, `group_id`), valid 5 minutes |
| GET | `/api/calls/room-token` | the recipient's room token: 403 for a room bound to another group, 410 for an unknown or expired room or after the ring window |
| GET | `/api/calls/ice-servers` | ICE configuration (Cloudflare TURN). STUN only with a typed `turn: { status: 'unavailable', code }` (`TURN_BUDGET_REACHED`, `TURN_METER_UNAVAILABLE`) once the month's metered egress reaches the budget or the meter cannot be read |
| POST | `/api/calls/presence` | device presence in a call |
| GET | `/api/calls/sibling-status` | sibling device call status |
| POST | `/api/calls/ring` | 403 `CALLS_VIDEO_DISABLED` for a video ring when the mode is `audio`; fans out to the members whose [call permission](calls-resilience-and-permission.md#the-call-permission---its-own-setting-per-conversation) allows it |
| PATCH | `/api/mls/groups/:groupId/calls` | set the caller's call permission for one conversation (`{ allowed: boolean }`) |
| POST | `/api/calls/ring-end` | stop the ring everywhere |

## See also

[call-service](../../services/call-service.md) (SFU relay), [chat-delivery internals](../../services/chat-delivery-internal.md#calls-callscontrollerts),
[MLS protocol](../../protocols/mls-protocol.md), [live](live.md) (the livestream plan, built on this SFU).

## The SFU runs six webrtc majors it has never placed a call on (2026-08-27)

P3 since 2026-10-01 (re-rated from P1 when calls were revived): production's 1:1 calls are peer to peer through Cloudflare TURN and the
School drops the UDP the SFU needs, so no production call reaches this code; it is P1 the day the School opens UDP to it
([backlog](../../backlog.d/group-calls-roster-resume-and-ios-ring.md#p3---the-sfu-runs-six-webrtc-majors-it-has-never-placed-a-call-on-2026-08-27-re-read-2026-11-11-video-through-the-sfu-is-what-is-left)).

`apps/call-service` was brought back to compiling after two Dependabot majors (`webrtc` 0.11 -> 0.17, `axum` 0.7 -> 0.8) merged through
a CI hole (closed: the crate is in the Rust matrix). Its unit tests never ran the ICE stack; **`apps/call-service/tests/relay_path.rs`
does, in CI since 2026-10-09** (two relay-only peers through an in-process TURN server carry a data-channel message and an SRTP packet,
[cicd](../../cicd.md)); it places no call through the SFU and no browser peer. One known break: `RTCIceServer::credential_type` is gone
and `RTCIceServer::urls()` returns `ErrNoTurnCredentials` for a `turn:`/`turns:` URL with an empty username or credential, which 0.11
accepted, so a misconfigured TURN entry now fails the WHOLE ICE configuration for that peer connection (`build_rtc_ice_server` warns and
names the offending server).

**The call is placed in CI since 2026-11-01 (owner decision D3)**: two headless Chromes running the app's E2E worker, relay-only
through a throwaway coturn, call each other through the SFU on every change touching it, and the job passes only on audio frames
decrypted under the other browser's key ([call-service](../../services/call-service.md#the-end-to-end-call-in-ci)); it covers the audio
half on 0.17 including renegotiation; video, the PLI relay, Cloudflare's TURN and a phone are still outside it. A call through the SFU
with TURN configured as production configures it is taken BY HAND if ever needed (no call runner is written, decided 2026-09-06;
`CALLS_ENABLED` flipped in the LOCAL tree only and put back); the twenty CALL rows (rung 15) stay NEVER RUN.

## The webrtc 0.20 port is a rewrite (measured 2026-09-15)

Dependabot's `webrtc` 0.17.2 -> 0.20.5 gave **26 errors, imports not even resolving**: the crate's root went from about twenty public
modules to FIVE (`data_channel`, `media_stream`, `peer_connection`, `rtp_transceiver`, `runtime`, plus `error`), so all nineteen of
`main.rs`'s `use webrtc::...` lines break. 0.20 is webrtc-rs re-founded as a thin async layer over the Sans-I/O `rtc` crate:

| 0.17, what this SFU uses | 0.20 |
| --- | --- |
| `APIBuilder` + `MediaEngine` + `SettingEngine` + interceptor `Registry` | one `PeerConnectionBuilder` |
| `RTCPeerConnection`, a struct | `PeerConnection`, a TRAIT, driven by a background `PeerConnectionDriver` |
| `pc.on_track(Box::new(...))` and the other `on_*` closures | a `PeerConnectionEventHandler` trait, async methods |
| `webrtc::track::track_local` / `track_remote` | `media_stream::track_local` / `track_remote` |
| tokio assumed | a `Runtime` trait; `runtime-tokio` a default cargo FEATURE |

`RTCRtpSender` (now the `RtpSender` trait), `RTPCodecType` and `TrackLocalWriter` have no same-named replacement, and
`RTCPeerConnection` loses `close()` and `add_ice_candidate()`. **This changes the ORDER of what is owed, not the verdict**: a ported SFU
that compiles is the same nothing the current one is; whoever retires the ceiling refusal (`.github/scripts/lib/ceiling.sh`, which says
both) should weigh whether the port and the by-hand call belong in the same piece of work.
