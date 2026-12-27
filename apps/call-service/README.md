# Call Service

Rust Selective Forwarding Unit (SFU) for WebRTC calls. Runs on port **3004**.

## Responsibilities

The call-service forwards encrypted RTP streams between peers in a room:

- Accepts WebSocket connections from call participants.
- Validates room access via short-lived tokens issued by chat-delivery-service.
- Forwards encrypted RTP streams between peers (one peer per user, sibling eviction).
- Relies on Cloudflare TURN for NAT traversal - the SFU itself is relay-only.
- Provides on-demand and periodic keyframe recovery for video tracks (PLI/FIR relay and 3-second coalesce timer).

The SFU does **not** decrypt media: RTP packets are forwarded opaquely. E2E encryption happens at the browser/MLS layer.

## WebSocket Protocol

Clients authenticate via JWT (`canari_ws_token` cookie or `token=` query parameter) and exchange JSON-encoded `SignalMessage` frames:

| Frame | Direction | Description |
|---|---|---|
| `Join { room_id, room_token }` | Client -> Server | Room join with short-lived access token from chat-delivery. |
| `Joined { room_id }` | Server -> Client | Acknowledgment; client ready to send `Offer`. |
| `Offer { sdp }` | Bidirectional | SDP renegotiation offer (sent by server when tracks arrive, by client on join). |
| `Answer { sdp }` | Bidirectional | SDP answer completing negotiation. |
| `IceCandidate { candidate }` | Bidirectional | Trickle ICE candidates. |

## Room Lifecycle

- Rooms are created on first `Join` and destroyed when the last peer leaves.
- Stale rooms (no signal activity > 30 minutes) are cleaned up by a background task every 5 minutes.
- Renegotiation is debounced per-peer (300 ms) to coalesce multiple track additions (audio + video = one offer).

## ICE / TURN Configuration

The SFU fetches short-lived TURN credentials from Cloudflare Calls API on startup, or falls back to static `TURN_URL` / `TURN_USERNAME` / `TURN_CREDENTIAL` for development.

## Startup

```bash
cd apps/call-service
cargo run --release
```

Requires Cloudflare or static TURN configuration. The SFU holds its rooms in process memory and has
no database or Redis dependency of its own.

## The end-to-end call

`e2e/run.mjs` places real encrypted calls through the built binary, with headless Chromes running
the app's E2E worker, relay-only through a TURN server when one is given. `--scenario pair` (the
default) is two browsers through the SFU; `--scenario mesh` is three browsers in a p2p mesh with
one key per sender (WP-GC2), every directed leg proven, a fourth user refused past the cap and a
wrong key shown to fail its leg; `--scenario sfu-group` is five browsers through the SFU with
one key per sender (WP-GC4), every one of the 20 directed legs proven. CI runs all three with a
throwaway coturn on every change to this crate
(owner decision D3, 2026-11-01); the proofs they require are in
[the wiki](../../docs/wiki/services/call-service.md#the-end-to-end-call-in-ci).

```bash
cargo build && bun e2e/run.mjs                    # no TURN: host candidates, a dev box
cargo build && bun e2e/run.mjs --scenario mesh    # the 3-party mesh
cargo build && bun e2e/run.mjs --scenario sfu-group   # 5 parties through the SFU
```

A group call through the SFU: the seat cap (`max_seats`, 2..=8, reserved atomically), the sender's
user id as each forwarded track's stream id, and the `mode` claim are described in
[the wiki](../../docs/wiki/services/call-service.md#a-relayed-group-call-sfu-mode).

## Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `JWT_SECRET` | while the HS256 window is open | - | HS256 secret of the rolling window of legacy access tokens (the room tokens use `CALL_ROOM_SECRET`) |
| `ACCESS_TOKEN_PUBLIC_KEY` | yes once the window is closed | - | core-service's ES256 public key (SPKI DER, base64): how an access token is verified |
| `ACCESS_TOKEN_LEGACY_HS256_UNTIL` | no | - | `open`, or unix seconds until which an HS256 access token is still verified with `JWT_SECRET` |
| `CALL_ROOM_SECRET` | **yes** | - | Secret for room access tokens. Unset or empty, the service REFUSES TO START (it used to disable room access control; no dev flag exists, the local compose supplies a dev value) |
| `PORT` | no | `3004` | Listen port |
| `CLOUDFLARE_CALLS_API_TOKEN` | no | - | Cloudflare API token for TURN credentials |
| `CLOUDFLARE_TURN_KEY_ID` | no | - | Cloudflare TURN key ID |
| `CLOUDFLARE_TURN_TTL_SECONDS` | no | `7200` | TURN credential TTL |
| `TURN_URL` | no | - | Static TURN URL (dev fallback) |
| `TURN_USERNAME` | with `TURN_URL` | - | Static TURN username (no default; a `TURN_URL` without both credentials is ignored with an error) |
| `TURN_CREDENTIAL` | with `TURN_URL` | - | Static TURN credential |

## See also

- [Wiki: call-service](../../docs/wiki/services/call-service.md) - Full architecture and keyframe recovery mechanism
- [Wiki: calls module](../../docs/wiki/frontend/modules/calls.md) - Client-side call UI
