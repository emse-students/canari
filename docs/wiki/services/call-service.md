# call-service

## Purpose

The call signalling and relay service (Rust, Axum, webrtc-rs, port 3004). It seats participants in a
call room over a WebSocket and either forwards their signalling to each other (**p2p** mode: a 1:1 call
or a mesh of up to 4) or forwards their encrypted media (**sfu** mode: a relayed group call). It never
decrypts media (the clients' MLS-keyed transforms do) and it issues no room tokens (chat-delivery
does).

Neighbouring pages: [peer-to-peer rooms, the mesh and release hand-off](call-service-p2p.md), [the call
record](call-service-record.md), [chat-delivery calls](chat-delivery-internal.md) (tokens, ring), the
client side in [calls](../frontend/modules/calls.md).

## Where it lives

| What | Where |
| --- | --- |
| Entry, socket loop, frames, SFU rooms, ICE, ledger | `apps/call-service/src/main.rs` |
| p2p seats, pairing, mesh routing, hand-off | `apps/call-service/src/p2p.rs` |
| SFU seat cap (`SfuSeats`) | `apps/call-service/src/sfu_seats.rs` |
| Upgrade origin check | `apps/call-service/src/origin.rs` |
| Drain on SIGTERM | `apps/call-service/src/drain.rs` |
| Rate-limited log lines | `apps/call-service/src/log_repeat.rs` |
| Tests | `apps/call-service/tests/p2p_signalling.rs` (real binary, real sockets), `tests/relay_path.rs` (in-process TURN relay path), `#[cfg(test)]` modules |
| Browser end-to-end call | `apps/call-service/e2e/` (`run.mjs`, `page.ts`, `group-page.ts`, `common.ts`) |
| Client | `frontend/src/lib/services/CallService.ts`, `callSfuLeg.ts`, `utils/callKeys.ts`, `workers/encryption.worker.ts` |

Routes: `GET /ws` (the socket) and `GET /api/health` (`200 ok`).

## How it works today

### The socket

1. **Origin.** An `Origin` header that is present must equal an entry of `ALLOW_ORIGIN` (exact match) or
   the upgrade is `403`; no `Origin` is accepted. `*` or an unset variable is no list and admits no
   page. A refusal is logged with the origin, once per distinct value and then at each power of ten
   (`[ws] upgrade REFUSED: origin "..."`).
2. **Token.** Cookie `canari_ws_token`, else the `?token=` query parameter (Tauri mobile). ES256 against
   core-service's public key (`ACCESS_TOKEN_PUBLIC_KEY`; HS256 under `JWT_SECRET` only inside the rolling window, [access tokens](../access-token-keys.md)); only an access token passes (`decode_access_claims` refuses a `type` of `refresh`).
   The user id is the `sub`.
3. **Limits.** 64 KiB per message and per frame (`MAX_SIGNAL_MESSAGE_BYTES`; either over ends the
   socket); more than 50 text frames in a one-second window ends the socket `rate-limited`.
4. **Keepalive.** A Ping every `CALL_KEEPALIVE_MS` (10 s); any frame from the peer resets the count and
   two unanswered pings end the socket `keepalive-lost` ([details](call-service-p2p.md#keepalive-resume-and-a-network-blip)).

The socket's peer id is `{user_id}:{uuid}`: one socket, not one user.

### Signal frames

JSON, `#[serde(tag = "type")]` on `SignalMessage`.

| Frame | Direction | Meaning |
| --- | --- | --- |
| `Join { room_id, room_token, mode? }` | client to server | Take a seat. `mode` is `"p2p"` or `"sfu"` (absent is `"sfu"`). `room_token` is a room JWT (HS256, `CALL_ROOM_SECRET`) whose `room_id` and `sub` must match the Join and the socket's user |
| `Joined { room_id, resume_token?, others? }` | server to client | Seated. `others` is the number of seats other users hold (an away seat counts). `resume_token` is sent in p2p only |
| `PeerReady { initiator, resumed?, peer? }` | server to client | p2p: a pair formed; `initiator` offers, the other side is polite |
| `PeerLeft { peer? }`, `PeerAway { peer?, disposition? }` | server to client | p2p: that party left, or its socket dropped and its seat waits for a resume. Without `peer`, this device was replaced by a sibling |
| `Refused { reason }` | server to client | `room-full`, `group-mismatch`, `seats-mismatch`, `seats-refused`, `mode-mismatch`, `room-unavailable` (SFU, poisoned seat lock), `token-refused` (p2p, bad token), `call-over` (a resume that finds no seat) |
| `Offer`, `Answer { sdp }`, `IceCandidate { candidate }` | both ways | SDP and trickle ICE. In an SFU room the server is the other end; in p2p it is relayed verbatim |
| `IceRestartRequest`, `MicSuspended { suspended }` | client to server to partner | p2p only, relayed verbatim (a restart request from the polite side; the OS took or gave back the microphone) |
| `to` / `from` on `Offer`, `Answer`, `IceCandidate`, `IceRestartRequest`, `MicSuspended` | p2p | Mesh addressing: the client names `to`, the server clears it and stamps `from` with the sender's USER id |

`SignalMessage::kind()` names a frame for a log line without its payload.

### A relayed group call (sfu mode)

Join: authorize the token, take a seat, evict the user's other device in the room (one SFU participant
per user), create an `RTCPeerConnection`, subscribe it to the room's existing tracks (a keyframe burst
is requested for each video track), answer `Joined`, then the client's `Offer` is answered and ICE runs.
Code: `handle_signal` in `main.rs`.

- **Seats.** The token's `max_seats` (absent is 2) must be in `2..=8` (`MAX_SFU_SEATS`), else
  `Refused { seats-refused }`. The seat is reserved in one synchronous step while the room map entry is
  held (`state.rooms.entry`, then `SfuSeats::reserve`); the user past the cap gets `room-full`, a token
  with another cap than the room's `seats-mismatch`. A seat is released only by the peer holding it
  (`SfuSeats::release`), and the room is removed under the same entry lock (`remove_if`).
- **Mode.** A token carrying `mode` (`sfu` or `p2p`) is refused (`mode-mismatch`) for a Join in the other
  mode; so is an SFU Join carrying a p2p resume token (a token with a `seat` claim).
- **Forwarded tracks.** The loop copies RTP from the publisher's track to each subscriber's
  (`write_rtp`) and never reads the payload. A track forwarded from peer `<user_id>:<device>` gets the
  stream id `<user_id>` (`forwarded_stream_id`); a receiver reads it as `streams[0].id`.
- **A late joiner** receives every forwarded track: the SFU renegotiates the tracks its answer could
  not place right after the answer (`unnegotiated_tracks`).
- **A departed publisher's tracks leave** (`drop_publisher_tracks`: removed from the room, `remove_track`
  from every other peer, each renegotiated). `on_track` registers and forwards under one hold of the
  tracks lock and only while its publisher is seated (`publish_if_present`).
- **Renegotiation** is debounced per peer by a generation counter (300 ms, so audio and video are one
  offer). One owed while the connection is not `stable` is recorded (`renegotiate_pending`) and offered
  when it returns to `stable` (`renegotiate_if_owed`).
- **Video keyframes.** The relay cannot see inside frames, so a subscriber's RTCP PLI/FIR is relayed to
  the publisher, a new subscriber of a running video track triggers a burst (0, 300, 800, 1500 ms), and
  a 3 s timer sends one PLI per video track only when no PLI was relayed within the period (`last_pli`).
- **What chooses the relay** is `platform_config.call_relay` (`none`, `call-service`, `cloudflare`),
  read by chat-delivery at a group call's `initiate`; `cloudflare` never reaches this service
  ([core-service](core-service.md#platform-configuration)).

### Rooms

SFU rooms are in `AppState.rooms`, p2p rooms in `AppState.p2p_rooms`; a room id lives in one mode. A
room is created by its first Join and removed with its last seat. A reaper runs every 5 minutes and
removes an SFU room idle for more than 30 minutes (disposition `room-reaped`).

### ICE and TURN

Credentials are resolved once per peer connection (`resolve_ice_servers`), not at startup, so a process
that never saw a call logs nothing about ICE:

1. Cloudflare TURN (`CLOUDFLARE_CALLS_API_TOKEN` and `CLOUDFLARE_TURN_KEY_ID`, TTL
   `CLOUDFLARE_TURN_TTL_SECONDS`, default 3600). Only TURN/UDP on standard ports is kept
   (`ice_url_blocked_for_sfu` drops `turns:`, `transport=tcp`, ports 53, 80 and 443).
2. Else `TURN_URL` (comma-separated) with `TURN_USERNAME` and `TURN_CREDENTIAL`, both required: a
   `TURN_URL` without them is ignored and logged at ERROR.
3. Else Google STUN only (warned).

With any TURN server the peer connection's ICE policy is `relay`.

## Rules in force

- **A room token is always required, and `CALL_ROOM_SECRET` is mandatory at boot** because an empty
  secret once disabled room access control; the process refuses to start without it.
- **Every path that drops a peer calls `RTCPeerConnection::close()` first** (hangup, sibling eviction,
  reaper) because webrtc-rs holds the ICE agent and its TURN allocation until told to let go, and a
  relay allocation left running is billed against the TURN budget.
- **No map guard is held across an await** because a shard guard held across an await can deadlock a
  task taking the same shard on that worker; handlers clone the `Arc` out first.
- **The relay never opens media**: RTP is forwarded opaque because the E2E transforms are in the
  clients and the service holds no key.
- **No log line carries an SDP or a candidate string, and none is written per candidate** because a
  call gathers dozens and a per-candidate line buries the few that answer a question.
- **A socket upgrade names an allowed origin** because every client of this socket is a page (the app's
  WebView included); an entry missing from the list costs that client its calls.
- **A numeric environment value that does not parse is logged and the default kept** (`CALL_KEEPALIVE_MS`,
  `CALL_P2P_SEAT_GRACE_SEC`, `CLOUDFLARE_TURN_TTL_SECONDS`) because a silent default hides a
  misconfiguration.
- **A failed ICE acquisition accuses** (`[ICE]` lines at warn or error) because a relay path that is
  quietly absent is found from a user saying a call did not connect.

## The end-to-end call in CI

The CI job `test-call-service-e2e` ([cicd](../cicd.md#package-1-opening-a-pull-request-ciyml)) runs the
real service and real browsers, so the relay path is proven by a call rather than a compile.

```sh
bun apps/call-service/e2e/run.mjs --turn "turn:<ip>:3478?transport=udp" --turn-user e2e --turn-credential <pw>
bun apps/call-service/e2e/run.mjs                 # a dev box, no TURN: host candidates
bun apps/call-service/e2e/run.mjs --scenario mesh # or sfu-group (default: pair)
```

| Part | What it is |
| --- | --- |
| Service | the crate's binary on `PORT=0` (port read from its `listening on` line), random `JWT_SECRET` and `CALL_ROOM_SECRET`, `TURN_*` set, Cloudflare variables empty |
| Browsers | headless Chromes (`tools/headless-chrome/chrome.mjs`) with a fake microphone, relay-only when a TURN server is given |
| E2E transform | the app's `encryption.worker.ts` built from source, keyed with stand-in keys (not an MLS export) |
| Signalling | the service's real protocol from `page.ts` (pair, sfu-group) and `group-page.ts` (mesh, sfu-group) |
| Stand-ins | the tokens (minted by the driver, not by chat-delivery), no ring |

The job also starts a throwaway coturn on the runner's own address; its readiness is read from the
kernel (`ss -lun`), never from a coturn log line.

**`pair`** (two browsers through the SFU) passes only on proof: each worker decrypted at least `--frames`
(250) audio frames under the other's key with no failure, the sender encrypted as many, with TURN both
selected pairs are `relay` and the SFU logged `SFU using TURN_URL env`; then the SFU's own record shows
`ice connected` and `track published` for both and two `session end ... disposition=client-close` lines
with a numeric `connected_ms`.

### The mesh scenario

`--scenario mesh`: one p2p room whose tokens sign `max_seats: 3`, three browsers, one peer connection per
other participant, keys derived per sender by the app's `deriveGroupCallKeys` (label
`mls-webrtc-media-group-v1`). It passes only if every one of the 6 directed legs opened at least
`--frames` frames (the worker's `byPeer` report counts each sender apart), then: a fourth user is
answered `Refused { room-full }`; one receiver key replaced by random bytes fails that leg and only
that leg (the negative); the record shows three `session start ... mode=p2p seats=3` and three
`session end ... disposition=client-close` with numeric `paired_ms`.

### The relayed group scenario

`--scenario sfu-group`: five browsers in one SFU room (`max_seats: 5`, `mode: "sfu"`), negotiated by the
app's own `callSfuLeg.ts`. It passes only if every one of the 20 directed legs opened at least
`--frames` frames under that sender's key, a sixth user is `room-full`, the negative holds, and the SFU
record shows `ice connected` and an audio `track published` for all five.

### Rules of the harness

- **No clock decides a verdict**: every wait is raced against a proof of failure (a process exit, a page
  or worker error, `Refused`, a closed socket, `ice Failed` for the room, a refused TURN allocation,
  250 packets with 0 decrypted, a non-relay pair under TURN) because a wait bounded by a clock passes
  or fails on speed; a run where nothing happens is bounded only by the job's `timeout-minutes`.
- **The transform is assigned in the task that created the sender**, and in `ontrack` for a transceiver
  the SFU's offer created, because Chromium short-circuits a transform assigned one task late
  ([durable-rules](../durable-rules-services-calls-presence-sessions.md)).
- **A leg's proof is per sender** because a total would hide one dead leg behind the others.
- **The TURN password is masked and coturn's log is printed `always()`** because a run cancelled by the
  timeout needs it most.

Not covered: video and the PLI relay, Cloudflare's TURN, a phone ([realtime-media-feasibility](../infrastructure/realtime-media-feasibility.md)).

## Environment variables

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `ACCESS_TOKEN_PUBLIC_KEY` | yes once the window is closed | - | core-service's ES256 public key (SPKI DER, base64). With no key and no open window the service REFUSES TO START ([access tokens](../access-token-keys.md)) |
| `ACCESS_TOKEN_LEGACY_HS256_UNTIL` | no | - | `open`, or unix seconds until which an HS256 access token is still verified with `JWT_SECRET` (the rolling migration) |
| `JWT_SECRET` | while the window is open | - | HS256 secret of the legacy access tokens only |
| `CALL_ROOM_SECRET` | yes | - | Signs and checks room tokens and resume tokens; unset or empty, the service refuses to start |
| `ALLOW_ORIGIN` | yes | - | Comma-separated origins a socket upgrade may name (the value chat-gateway reads); unset or `*`, every upgrade naming an origin is refused, logged at ERROR |
| `PORT` | no | `3004` | Listen port (`0` for the tests) |
| `CALL_P2P_SEAT_GRACE_SEC` | no | `60` | How long an absent p2p seat waits for its device |
| `CALL_KEEPALIVE_MS` | no | `10000` | Ping period (set only by tests) |
| `CLOUDFLARE_CALLS_API_TOKEN`, `CLOUDFLARE_TURN_KEY_ID` | no | - | Cloudflare TURN credentials |
| `CLOUDFLARE_TURN_TTL_SECONDS` | no | `3600` | TURN credential lifetime |
| `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL` | no | - | Static TURN when Cloudflare is not configured; no default credential |

## How to verify

- `cd apps/call-service && cargo test` (unit tests, `tests/p2p_signalling.rs`, `tests/relay_path.rs`).
- `bun apps/call-service/e2e/run.mjs` and the `mesh` and `sfu-group` scenarios (needs Chrome).
- `GET /api/health` answers `ok`; `Call service listening on <addr>` is the readiness line.

## See also

- [call-service-p2p](call-service-p2p.md), [call-service-record](call-service-record.md)
- [chat-delivery calls](chat-delivery-internal.md), [calls module](../frontend/modules/calls.md), [MLS protocol](../protocols/mls-protocol.md)
- [group-calls decision](../decisions/group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md)
