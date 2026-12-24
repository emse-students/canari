# Calls: group calls past the mesh, the relay legs

Part of the [calls module](calls.md). The relay carries a group call whose size exceeds the mesh cap (or any group
call when the server setting says so). **The relay never sees a clear frame**: each client keeps its per-sender keys
and transforms ([keys](calls-group-mesh.md#one-key-per-sender)) and learns the sender of every forwarded track from
its stream id or its pull attribution. Server half of call-service:
[a relayed group call](../../services/call-service.md#a-relayed-group-call-sfu-mode). Status: built behind
`call_relay = none` in production and `groupCallVersion` 1; what is left (the announcement, `groupCallVersion` 2, the
scheduled probe through the proxy, the bench reading) is in the
[backlog entry](../../backlog.d/group-calls-roster-resume-and-ios-ring.md#p2---group-calls-what-is-left-after-the-mesh-client-half-and-the-sfu-leg-module).

## The setting and who is put on the relay

`platform_config.call_relay` (`none` | `call-service` | `cloudflare`, core migrations 023 and 026, `/admin/platform`,
published by `GET /api/version` as `calls.relay`), read by chat-delivery at a group call's `initiate`, never cached
(`utils/call-relay.ts`). With `none` the mesh and its past-the-cap refusal stand. With a relay, **a group call goes
through it FROM THE START** (interim, reversible, until a mid-call switch D1 exists): its binding and every room token
say `mode: "sfu"` or `mode: "cloudflare"` and carry the cap `RELAY_SEATS` = 8 (the same number whichever relay).
call-service refuses a `Join` in another mode than the token signs and never seats a `cloudflare` token. The client reads
the mode from the token (`utils/callRoomToken.ts`, `roomTokenMode`), never from the setting; a build declaring
`groupCallVersion` 2 speaks BOTH flavours.

**A build without the relay leg is never put on it**: the leg is a capability, `groupCallVersion` 2
(`GROUP_CALL_SFU_VERSION`; 1 is the mesh alone). With a relay set, a CALLER declaring less than 2 gets a MESH call and
chat-delivery logs `stays on the mesh although call_relay=... - the caller's build has no SFU leg`; a relayed room's
token is refused (`GROUP_CALL_CLIENT_TOO_OLD`) to a build below 2 and its ring reaches only devices at 2 or more.
`callRelaysAgree.test.ts` holds the CHECK and the lists together; the dev seed writes `none` until the app's leg ships.

**No fallback**: `cloudflare` on a server without the Realtime app's pair (`CLOUDFLARE_SFU_APP_ID`,
`CLOUDFLARE_SFU_APP_SECRET`, read at each use by `utils/cloudflare-sfu-app.ts`, the ONE reader) refuses the group call
at `initiate`: 503 `GROUP_CALL_RELAY_UNAVAILABLE`, `reason: "unconfigured"`, an ERROR naming the missing half (never the
value), no room bound, never a mesh in its place (which would hide the broken setting behind calls that work for three
and fail for five). Worded `call_group_relay_unavailable`.

## The call-service SFU leg (client)

`services/callSfuLeg.ts`, `CallSfuLeg`: ONE peer connection to the relay beside the mesh's per-participant `CallLeg`.
Built as a module and NOT yet wired into `CallService` (`groupCallVersion` stays 1).

- This device's tracks go out on SEND-ONLY transceivers, each sender's encrypt transform attached in the task that
  created it (`open`, synchronous, [the bypass rule](calls-e2e-bypass-and-media-diagnostics.md#the-chromium-bypass));
  the client offers once, on `Joined`; the SFU renegotiates as participants publish and the leg answers. A forwarded
  track's both transforms are attached in the task `ontrack` fires in, BEFORE it reaches the screen: the receiver
  opening the frames of the sender its stream id names (lowercased; the SFU's `forwarded_stream_id`), the
  transceiver's own sender armed. **A forwarded track naming no sender, or this device's user, ends the leg**
  (`CallSfuTrackUnattributedError`): no key may be chosen for it.
- **Glare, decided by a fact**: an SFU offer crossing the client's own cannot be applied by the relay (it refuses an
  offer while its own is out), so the leg is the POLITE side: it rolls its offer back, answers the relay's, and offers
  again once `stable` for its transceivers still unplaced (`mid === null`). No timer. An answer in any state but
  `have-local-offer` answers no offer of ours and is dropped with a line.
- Frames are handled one at a time in arrival order (a promise chain; candidates before any remote description wait
  and are flushed after it). A step the engine refuses ends the leg with `CallSfuNegotiationError` (its `step`), once.
- `Joined { others }` is handed to the owner (`onJoined`), `null` from a relay older than the field (never read as an
  empty room).
- **A forwarded track going away is reported** (`onRemoteTrackGone(peer, track)`), once per `onRemoteTrack`: when the
  relay drops a publisher's track the browser MUTES it and fires `removetrack` on its stream, `ended` never fires, so
  the leg listens to `removetrack`. webrtc-rs may reuse a freed transceiver for a later publisher (`ontrack` fires
  again with the SAME track under a new stream id): the old attribution is reported gone BEFORE the new one arrives
  (one tile per track). A throw from either screen hook is logged at error and leaves the leg standing.
- A `failed` connection ends the leg (`CallSfuConnectionFailedError` through `onFailed`).
- **What the leg does NOT own**: the worker and its keys, the transform attach, the VP8 hold, the camera refusal, the
  microphone switch and the socket stay `CallService`'s, reached through `CallSfuLegHooks`. The leg imports only
  relative modules with no session behind them, so the CI page bundles it as is.
- The room's mode is read from its token: `sfu` when signed `mode: "sfu"`, `p2p` without the claim; a well-formed mode
  this build does not speak THROWS `RoomTokenModeUnsupportedError`, a non-string one `RoomTokenUnreadableError`.
- Proven by `callSfuLeg.test.ts`, `callRoomToken.test.ts`, and the CI's 5-party relayed call
  (`apps/call-service/e2e/group-page.ts`, its hooks the page's own transforms: all 20 directed legs proven, the sixth
  user `room-full`, the negative leg refused).
- What the `CallService` wiring owes: `roomTokenMode` picks the leg (`sfu` joins with `sfuJoinFrame` and routes
  `Joined`/`Offer`/`Answer`/`IceCandidate` to `CallSfuLeg.handle`, `Refused` staying the socket's); the transform hooks
  need the forwarded track's sender and the SFU connection's epoch passed per call; `onJoined(others)` feeds the
  empty-room rule; tiles come from `onRemoteTrack(peer, ...)` and go with `onRemoteTrackGone`; only then is
  `groupCallVersion` 2 declared.

## The Cloudflare relay: the server proxy (WP-GC3)

`cloudflare` re-creates the CHECK of migration 023 wider (core migration 026). Cloudflare Realtime's raw SFU is driven by
its sessions/tracks API with the app secret, which authorises EVERY session of the app, so the secret never leaves
chat-delivery and each request is checked against what this server knows. Media never crosses chat-delivery: only SDP,
whose frames the clients' transforms encrypt before Cloudflare sees them (probe Q4,
[revival plan](calls-revival-plan.md#14-probes-of-2026-10-16-clients)). Code: `services/cloudflare-sfu.service.ts`,
`controllers/cloudflare-sfu.controller.ts`, under `/api/calls/sfu/` (nginx's `/api/calls/` location authenticates it).

| Route | Cloudflare call | The checks |
| --- | --- | --- |
| `POST calls/sfu/session` `{ roomId, roomToken }` | `POST sessions/new` | the room token verifies and signs `mode: cloudflare` for THIS user and room (`CallsService.admitToCloudflareRoom`, issued after every call gate); calls open; still a member. The seat is claimed ATOMICALLY (a Lua script on `call:room:<id>:cf:seats`, `userId -> sessionId`): past the cap the seats are read-repaired ONCE and the claim retried, then 409 `GROUP_CALL_ROOM_FULL`; a second device of a seated user REPLACES its seat and the replaced session is EVICTED. Answers `{ sessionId, others }` |
| `POST calls/sfu/tracks` `{ roomId, sessionId, sessionDescription?, tracks }` | `POST sessions/<id>/tracks/new` | `sessionId` is the caller's own seat; a `local` track needs the offer and is recorded as pullable (`call:room:<id>:cf:tracks:<session>`) unless Cloudflare refused it; a `remote` track must name ANOTHER session seated in this room and a track it pushed. Only the fields Cloudflare reads are forwarded |
| `PUT calls/sfu/renegotiate` | `PUT sessions/<id>/renegotiate` | own seat |
| `GET calls/sfu/roster?roomId=` | `GET sessions/<id>` per other seat | the caller holds a seat; the other seats are read-repaired; answers the OTHER seats, the tracks each pushed, and `others` |
| `POST calls/sfu/leave` `{ roomId, sessionId }` | `GET sessions/<id>` per other seat | releases the seat only if it still holds THIS session (a replaced device's late leave unseats nobody), drops its tracks, read-repairs the others; answers `{ others }`. Not gated on membership (a member removed mid-call can still leave) |

Every later step re-reads the room's binding (gone: 410; carried by another relay: 403), the kill switch and the
membership (`CallsService.assertCloudflareParticipant`). Every key of the relay expires with the room's binding. A
non-2xx, an `errorCode`, an unreadable body or no answer within the TURN call's bound is a 502
`GROUP_CALL_RELAY_UNAVAILABLE`, `reason: "upstream"`, ERROR; a per-track `errorCode` is handed back and logged WARN. The
proxy pushes nothing to the other participants: the client announces its session over the conversation's own channel and
the others pull through `roster` and `tracks`, each pull authorised against the seat ledger.

**A seat's liveness is Cloudflare's, read at the moment it matters.** Neither a client heartbeat nor a timer (a liveness
clock must be written by the thing whose liveness it measures, and a timer makes correctness a matter of timing).
Cloudflare's `GET sessions/<id>` lists each track with a `status` written from that session's OWN media (a track receiving
no packets for 30 s is collected). So `roster`, a `leave` that released the caller's own seat, and a refused `session`
claim READ-REPAIR the ledger (`CloudflareSfuService.pruneSeats`): another seat is released (the same conditional script as
a leave) when its holder is no longer an admitted member (`CallsService.cloudflareRoomMembers`; its session is also
EVICTED at Cloudflare) or when Cloudflare proves its session over (`sessionLivenessOf`: a 404/410, or the session pushed
tracks and EVERY one is `inactive` or no longer listed). A seat nothing proves over is KEPT: a session not yet pushing is
live, one whose pushed track is still `initializing` is live (the ledger records a push as soon as `tracks/new` answers),
and an answer that proves nothing (5xx, `errorCode`, none) keeps the seat with a WARN naming it (a destructive repair is
gated on knowing the state is broken). One `try` per seat. Cost: one `GET` per other seat per `roster`, at most seven. A
`leave` read-repairs only when it released the caller's OWN seat (else any signed-in user could spend the room's Cloudflare
budget in a loop). **A replaced device is evicted, not only unseated**: the proxy closes all its not-yet-`inactive` tracks
at Cloudflare (`tracks/close`, `force: true`) and deletes its pushed-tracks key; the replacement never waits on it, a
refused close is ERROR.

**The client contract this liveness rests on**: a seated client keeps every pushed sender SENDING (mute with
`track.enabled = false`, never `replaceTrack(null)` nor `recvonly`/`inactive`, else Cloudflare collects the track after 30 s
and the seat is pruned as a dead phone's); iOS stopping the microphone in the background is a departure after 30 s (the
client re-opens a session when it comes back); `roster` polling is bounded (read on an announcement or a join, never a short
loop).

Pinned by `cloudflare-sfu.service.spec.ts` (the API calls and their secret, the cap, the replacement and its eviction, every
pull refusal, the forwarded fields, each upstream failure typed, the roster, the leave, every read-repair),
`cloudflare-sfu.redis.spec.ts` (the two seat scripts against a real Redis in CI's `boot-nest-apps`: twenty users racing for
two seats seat exactly two), `calls.service.spec.ts`, `callRelaysAgree.test.ts`. Owed: the scheduled SFU probe through the
proxy; what Cloudflare answers for a session closed long ago (404 is the documented reading); a five-way call on dev.

## The Cloudflare leg of the app and its wiring in `CallService`

`services/callCloudflareLeg.ts` (`CallCloudflareLeg`) is `CallSfuLeg`'s sibling for `mode: "cloudflare"`, sharing
`CallSfuLegHooks` (minus the socket); `utils/callCloudflareApi.ts` is the HTTP side (`createCallCloudflareApi(roomId,
roomToken)`, a refusal thrown as `ApiRefusalError`, its code from the body). Wired for the `cloudflare` flavour, dark
(`groupCallVersion` still 1, so the server never signs it for this build).

- **Seat, push, pull.** `join()`: `session` (the seat; `others` to `onJoined`), one offer with the send-only transceivers
  pushed as `<kind>-<n>` (`tracks`, `location: local`), the answer applied, then a pull of what `roster` lists.
  `syncRoster()` pulls what is not held and reports gone the tracks of a seat that left or was replaced (a new session id for
  the same user). It never runs on a timer: the owner calls it on a join or an announcement.
- **Attribution is a fact held before the track exists**: the leg asks for (session, track name), Cloudflare names each pulled
  track's `mid`, `ontrack` fires inside `setRemoteDescription` and the transceiver's `mid` names the sender whose frames the
  RECEIVER transform opens. Two participants push the same names (`audio-0`), so the answer's tracks are matched to the request
  BY POSITION and the name is checked: a mismatch ends the leg (`CallCloudflareStepError`, step `pull`); a pulled transceiver no
  request named ends it (`CallCloudflareTrackUnattributedError`). **Owed: a dev reading that Cloudflare lists a pull's tracks in
  request order** (the check turns a wrong guess into a loud failure, never a mis-keyed track).
- **Failure ends the leg, once, through `onFailed`** (a refused seat, a pushed track refused, a `failed` connection, a refused
  renegotiation). A pulled track Cloudflare refuses is ERROR and asked again at the owner's next `syncRoster`. A departure is a
  SEAT replaced or released, never a track retracted.
- **`CallService` wiring**: `adoptCallKind` reads `roomTokenMode` next to the seat cap into `roomMode` (a mode on a call with
  no seat cap, an unreadable mode, and `sfu` are each a typed `CallE2eSetupError`). Both ends enter through `joinRoom`: `p2p`
  is `connectSignalling`, `cloudflare` is `joinRelayRoom` (owns NO socket). `services/callRelayRoom.ts` (`CallRelayRoom`)
  holds the leg, one `MediaStream` per participant (the tiles) and the room's E2E evidence; `CallService` holds one nullable
  `relay`. The transform attach takes a `CallTransformScope` (tag, epoch, receive peer) that a mesh `CallLeg` satisfies and
  the room builds for its one connection. Evidence (`noteE2eEvidence`, `syncE2eProven`, `onUndecryptable`) reads the room when
  the frame's epoch is its own (proven once its worker saw a frame encrypted AND one decrypted; the key-mismatch notice is
  withheld when another receiver decrypted). Seat count: `onJoined(others)` seats this device in `CallRoomOccupancy`, every
  roster read restates the count (`restated`; the relay has no `Peer*` frames); `cleanup` gives the seat back (`leave()`, not
  awaited, its rejection logged; it closes the leg, AWAITS a seat claim in flight and releases a session id that arrives late;
  a join that finds the leg ended keeps the id for that release). A refusal code is worded (`GROUP_CALL_ROOM_FULL`,
  `GROUP_CALL_RELAY_UNAVAILABLE` in `describeCallFailure`), never its message.
- **Known gap before the flip**: NOTHING calls `syncRoster` yet, so the seat count is the join's only and a hangup after others
  joined wrongly says `roomEmpty`; the SFU flavour, a camera turned on mid-call and the video-quality ladder on a relay call,
  and every reading, are not in this step.
- Pinned by `callCloudflareLeg.test.ts` (transform in the creating task, seat then push, pull and attribution, two participants
  with the same names, no double pull, a replaced device, the unattributed track, the position check - FAILS without it, a
  refused push or seat, a failed connection, leave), `callCloudflareApi.test.ts`, `callRelayRoom.test.ts`,
  `callRoomOccupancy.test.ts`, `callFailure.test.ts`, `CallService.p2p.test.ts` (the SFU and mode refusals).
