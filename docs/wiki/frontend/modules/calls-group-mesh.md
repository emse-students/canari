# Calls: group calls, the mesh

Part of the [calls module](calls.md). Rings, empty rooms and joining an ongoing call:
[group call rings and rooms](calls-group-rings-and-rooms.md). Calls past the mesh cap (a relay):
[the relay legs](calls-group-relay.md). Decision record:
[group calls P2P mesh](../../decisions/group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md).

## The model (owner decision D-A, 2026-10-31)

A group call is a mesh of the 1:1 peer connections ([the 1:1 flow](calls-p2p-flow.md)), one per other
participant, up to **4 participants in audio and 3 in video**; beyond that a relay SFU carries it (the numbers
come from the Q3 mesh probe, [revival plan section 14](calls-revival-plan.md#14-probes-of-2026-10-16-clients):
every receiver costs the SENDER one more encode, a Mi 9T encoding 720p for two receivers dipped to 18-23 fps,
audio is capped at 48 kbit/s a peer, `AUDIO_BITRATE_VOICE`). Owner, 2026-11-01: past the cap EVERYONE moves to
the relay SFU mid-call, transforms in the path throughout (D1); both relays are kept, Cloudflare Realtime
serving now and the Rust `call-service` kept working for the day the School opens UDP, one server-side setting
picks (D2); `call-service` is proven by an encrypted end-to-end call in CI (D3,
[built](../../services/call-service.md#the-end-to-end-call-in-ci)); direct peer to peer keeps no IP masking (D4).

## One key per sender

A mesh carries N senders, so the 1:1 per-DIRECTION keys cannot name them. A group call exports ONE key per
participant from the conversation's MLS group under the label `mls-webrtc-media-group-v1`, context
`<callId>|<userId lowercased>` (`utils/callKeys.ts`, `deriveGroupCallKeys`, `deriveSenderKey`). Every participant
derives the same N keys; each device encrypts with its own and holds one receive key per other participant.

- **The worker** (`workers/encryption.worker.ts`) holds one send key and a MAP of receive keys: `setGroupKeys`
  replaces all at once (`keyReady`), `addReceiveKey` adds one (`peerKeyReady`, awaited before that participant's
  peer connection is made: "key the worker before the first track" per peer), `dropReceiveKey` removes one. Each
  RECEIVER transform is told whose frames it carries (`CallTransformOptions.peer`); a frame of a participant the
  worker holds no key for is dropped and counted (`droppedNoKey`, with side and participant), never forwarded. A
  receive key equal to the send key, or two participants posted one receive key, is refused. The worker's
  `report` counts each participant's receiver frames apart (`byPeer`: opened, failed, `droppedNoKey`; `''` is the
  1:1 slot) so one leg that never opens is not hidden behind the others' totals (the CI mesh call judges every
  directed leg on it, [the mesh scenario](../../services/call-service.md#the-mesh-scenario)).
- **Key commands apply in the order posted**: the handler runs every command on one promise chain (a
  `setGroupKeys` then `addReceiveKey` cannot finish out of order; a `dropReceiveKey` cannot be undone by an add's
  import). Participant ids are lowercased in the worker as in the derivation; a drop without a participant is a
  `keyError`.
- **The 1:1 call is NOT the N=2 case, on purpose**: it keeps the v2 label and role contexts and its `setKeys`
  command, so a 1:1 call between clients of before and after group calls derives the same two keys and no shim is
  needed. A group call is offered only to clients carrying the group label (the server's `groupCallVersion`). The
  two labels never meet (`callKeys.test.ts`).
- **What it does not prove**: every member can export every member's key (the exporter secret is the group's), so
  a frame opening under Bob's key was sealed by A MEMBER. The screen's claim stays "end-to-end encrypted" (nobody
  outside the conversation), never "this exact member".
- **The epoch**: a live group call rolls its keys on every epoch move
  ([rollover](calls-group-key-rollover.md)); the worker's `undecryptable` report names the participant whose
  frames never opened.
- **One device per user** (decided 2026-11-13, reversible, [open question](../../open-questions.md#a-group-call-holds-one-device-per-user-decided-2026-11-13-reversible)):
  keys are per USER, so two devices would share a key and a nonce space. A user holds ONE seat; the second
  device's join REPLACES the first. Wire and client side [below](#one-device-per-user-the-wire).

## The server half (switch `group_calls_mode`)

- **Always open since 2026-12-27.** The switch `platform_config.group_calls_mode` (`off` | `mesh`, core migration 022)
  was `mesh` in production from 2026-12-14 and was removed after four stables: a conversation of more than two admitted
  members is a group call on the mesh (`resolveGroupCallPath`, `utils/group-call-version.ts` for the caps and versions),
  `calls_mode = off` still closes every call first. `GET /api/version` publishes `calls.groupMode` as the constant `mesh`
  for older clients ([legacy](../../legacy-compatibility.md#the-group-calls-field-of-apiversion-published-as-a-constant-2026-12-27)),
  `403 GROUP_CALLS_DISABLED` is no longer raised (the code stays in the refusal contract for old servers), and the dead column
  waits for [its held drop](../../backlog.d/drop-group-calls-mode-column.md).
- **The seat cap is signed into the room token.** `initiate` takes `video`; a group call's binding holds
  `maxSeats` (4 audio, 3 video) and every token of that room carries `max_seats`, enforced by call-service
  ([the mesh](../../services/call-service-p2p.md#the-mesh)). The kind is fixed at `initiate` and bound with the cap:
  a ring announcing another kind is refused (403, before any window opens), so an audio room never carries video
  (an audio group call offers no camera later, interim), and `initiate` applies `calls_mode = audio` to a video
  ask. A group `room-token` checks the review cohort against every participant. A `ring-end` naming no room of its
  conversation stops only its sender's devices, at WARN. A 1:1 call carries no claim.
- **Past the cap (interim, reversible)**: the 5th participant of audio or 4th of video is refused by call-service
  (`Refused { room-full }`, `call_room_full`); superseded by D1 once the relay is wired.
- **Old clients are never offered a group call.** A build declares `groupCallVersion` (1 = mesh) on every push
  registration (`push_token."groupCallVersion"`, chat-delivery migration 050) and on a group call's `initiate`
  and `room-token`. A group call rings only devices at `>= 1` (`[ring] ... skipped=N device(s) whose build
  predates group calls`), a token request without it is refused `403 GROUP_CALL_CLIENT_TOO_OLD` (an old build
  would join as a 1:1 call with the 1:1 keys and break every other leg). The in-app ring is kept from old builds
  by its own message kind (below).
- **A block in a group call (WP-C11, decided 2026-11-13, reversible): ONE BLOCK DROPS THAT MEMBER, NEVER THE CALL.**
  Every member, the caller excepted, who stands in a block with another admitted member is not rung and gets no
  token (`USER_BLOCKED`, the neutral sentence): a mesh pairs everyone with everyone and each leg exposes both
  addresses, so two people who blocked each other are never put in one call, and the caller is the one kept. One
  query per ring or token over the whole member set (`blocksAmong`). The review cohort's boundary still refuses the
  whole call. A 1:1 call keeps `refuseIfBlocked`.
- **Refusal and the end of a group call (WP-C11, decided 2026-11-13, reversible)**: one decline does not end the
  call; it ends for a participant when the last other participant has left. A member's `ring-end` stops THAT
  member's devices only and does not mark the ring ended; only the caller's ends the ring for everyone. A group
  call keeps the 60 s ring window to join (interim).
- Pinned by `calls.service.spec.ts` (`group calls (WP-GC2)`), `push.controller.wake.spec.ts`,
  `callFailure.test.ts`, the core-service platform and version specs.

## The client half

Start controls of a GROUP conversation show whenever calls are open
(`groupCallsAvailable`, `groupCallVideoAvailable`, `utils/callsAvailability.ts`).

- **One service, one leg per other participant.** Everything that belonged to "the" peer connection (perfect
  negotiation, ICE restarts, the E2E evidence and path check, the `[CALL_REPORT]` ticks, the camera transceiver and
  its ladder) lives on a `CallLeg` (`services/callLeg.ts`) keyed by peer. A 1:1 call is ONE leg keyed `''`
  (`ONE_TO_ONE_LEG`) whose log lines and wire are byte for byte the pre-group ones (`leg.tag` empty, no frame
  carries `to`); a group call is one leg per participant keyed by the lowercased user id (the relay's seat id is
  `<userId>:<uuid>`, `peerUserOf`).
- **The kind is the room token's** (`utils/callRoomToken.ts`, `roomTokenSeats`): a token carrying `max_seats` is a
  group call; an answer whose token disagrees with the kind its invite rang as is refused, typed
  (`CallE2eSetupError`), never carried on the wrong keys.
- **Routing.** `PeerReady { peer }` opens (or with a new seat rebuilds) that participant's leg; every frame is
  addressed `to: leg.peerId` and a relayed frame is routed by the `from` the relay stamped (a frame from a seat
  with no leg is dropped at WARN). `PeerAway { peer }` pauses only that leg, `PeerLeft { peer }` closes only that
  leg (`closeLeg`), a `PeerLeft` naming nobody is this device's seat taken by a sibling (the call ends here). A leg
  whose media never connects closes alone (`failLeg`); in 1:1 that is the call failing.
- **Keys**: setup reads the MLS TREE (`getGroupMemberIdentities`), finds this user as the leaf carrying this
  device, derives the send key and one receive key per other member, handed to the worker in ONE `setGroupKeys`
  before any transform. Every leg's transforms are assigned in the task that created them; a receiver's options
  carry `peer`, each leg has its own `epoch`, so counts and the bypass check (`e2eBypassedSides`) are judged PER
  LEG. A participant who joined after the derivation is keyed before its leg exists (`ensureReceiveKey`). The
  screen's shield (`e2eProven`) shows only while EVERY negotiating leg is proven.
- **An old build never rings for a group call**: every MLS signal of a group call travels as `AppMessage` kind
  `group_call = 15` (`asGroupCallSignal`), not `call`: an older build decodes an unknown kind as none and drops
  it (`codec.call.test.ts` proves it by decoding with `canari.proto` minus that field). This build declares
  `groupCallVersion: 1` (the native apps only refresh tokens, which leaves the column alone).
- **WP-C11 on the client**: a member's decline or busy answer ends nothing (a device in another call sends no busy
  to a group invite). A ringing member's ring stops on the CALLER's unanswered end only (`groupHangupEnds`); the
  record writer ignores a declined or outcome-less group hangup (`groupHangupEndsRecord`, `proto/codec.ts`). The
  caller sends no ring-end while connected legs remain. When the last other participant leaves the call ends
  (`closeLeg` -> `endCall(true)`, hangup with no unanswered outcome, `roomEmpty` when the relay names no other
  seat). A member whose ring window closes while others talk writes its own missed record (`ringOutIncoming`). **A
  ringing member's decline is a `group_call` frame** (the member has no room token yet, so `sendCallSignal` takes
  the kind from the invite, `incomingKind`; sent as `call` it ended the whole call as a 1:1 hangup).
- **A replaced device's stream is unpublished at once** (a second `PeerReady` for the same participant rebuilds
  the leg and takes the old stream off `remoteStreams`).
- **Sound and picture**: every leg's audio is mixed into ONE stream (`remoteAudioMix`) played by the call's one
  sink; the microphone switch holds one sender per leg (the RNNoise choice reaches every participant);
  `CallOverlay` draws one `CallGroupTile` per leg (photo, name, picture when that camera sends, the
  microphone-held badge); an AUDIO group call has no camera control.
- Pinned by `CallService.p2p.test.ts` (`a group call, client side (WP-GC2)`), `codec.call.test.ts`,
  `callRoomToken.test.ts`, `callsAvailability.test.ts`, `CallOverlay.svelte.test.ts`,
  `PushNotificationService.test.ts`.

## One device per user: the wire

Pinned in call-service (`apps/call-service/src/p2p.rs`). A user holds ONE seat; a second device's `Join` takes it,
in a 1:1 room as in a mesh. When bob's second device joins a call with alice and carol:

| Who | Receives | Means |
|---|---|---|
| bob's replaced device | `PeerLeft` with NO `peer`, then nothing | this device is out; its later frames reach nobody |
| bob's new device | `Joined`, then one `PeerReady { peer, initiator: false }` per PRESENT participant (no `resumed`), and `PeerAway { peer }` per away one | build every leg from nothing; it arrived LAST, so it is the polite side of every pair |
| alice, carol (present) | exactly ONE `PeerReady { peer: "bob", resumed absent }` each, no `PeerLeft`, no `PeerAway` | drop the leg held for `bob` and build one anew; the call goes on |
| a participant AWAY then | nothing; on its resume `PeerReady { peer: "bob" }` WITHOUT `resumed` (and `resumed: true` for the others) | the same rule: its leg to the old device is rebuilt |

- **`peer` is always a USER id**, never a device or seat id (the same before and after the replacement; `from` on
  every relayed frame is the sender's user id).
- **`resumed` absent is the whole signal**: whatever leg the client holds for that `peer` is dropped and a new one
  built. There is no "replaced" flag; `resumed: true` is only sent for a pair the same two devices formed before;
  a departure is a `PeerLeft { peer }` first.
- **Roles may flip** (the new seat is last in arrival order): the role is read from this `PeerReady`, never kept.
- **No stale frame after the announcement**: call-service hands every relayed frame on UNDER the room's lock
  (`P2pRoom::relay`), the lock the replacement and its `PeerReady` take. That guarantee runs ONE way, toward the
  participants: the new seat routes `to: "bob"` before its own `Joined`/`PeerReady` are handed on, so the new
  device MUST drop a frame from a `peer` it holds no leg for yet, and survive one the new leg cannot use (an answer
  while `stable` and polite, a candidate of the old ICE session) as a logged, ignored error, never a failed leg.
- **Client**: no new branch was needed: `legForPeerReady` finds the leg held for that user and `onPeerReady` (a live
  peer connection, no `resumed`) closes it, resets the negotiation, takes the old stream off `remoteStreams` and
  builds a new connection with the role this `PeerReady` states; the others' legs are untouched. The replaced
  device's own `PeerLeft` naming nobody ends its call (`onPeerLeft`).
- Pinned by `tests/p2p_signalling.rs` (`a_second_device_in_a_mesh_replaces_the_first_with_one_peer_ready_per_participant`,
  `a_participant_away_during_a_replacement_resumes_into_a_fresh_pair_with_the_new_device`,
  `a_second_device_replaces_the_first_and_both_ends_are_told`), the `p2p.rs` unit tests,
  `CallService.p2p.test.ts` (`a participant's second device replaces the first on the relay's wire`). Owed: a
  participant switching phone to desktop mid-call, the two others keep hearing them.
