# call-service

**Stack**: Rust / Axum / webrtc-rs  
**Port**: 3004  
**Source**: `apps/call-service/`

## Responsibilities

The call-service is a **Selective Forwarding Unit (SFU)** for WebRTC calls. It:

- Accepts WebSocket connections from call participants.
- Validates room access via short-lived tokens issued by [`chat-delivery-service`](chat-delivery.md).
- Forwards encrypted RTP streams between peers in a room (one peer per user, sibling eviction).
- Relies on Cloudflare TURN for NAT traversal - the SFU itself is relay-only.
- Provides on-demand and periodic keyframe recovery for video tracks.

The SFU does **not** decrypt media: RTP packets are forwarded opaquely (E2E encryption happens at the browser/MLS layer). It cannot read audio/video content.

## Architecture

```
Browser / Native App
      |
      | WebSocket (wss://)
      v
call-service:3004 (Rust/Axum)
      |
      | JWT auth (canari_ws_token)
      | Room token validation (CALL_ROOM_SECRET)
      v
DashMap<RoomId, Arc<Room>>
      |
      +-- Room.peers: DashMap<PeerId, PeerContext>
      |       each PeerContext wraps an RTCPeerConnection (webrtc-rs)
      |
      +-- Room.tracks: Vec<PublishedTrack>
              |-- per-track RTP forwarding loop (tokio::spawn)
              |-- PLI/FIR relay for keyframe recovery
              `-- periodic recovery timer (3 s, coalesced)
```

## WebSocket protocol

### Auth

Token extraction order (same pattern as [`chat-gateway`](chat-gateway.md)):

1. Cookie `canari_ws_token`
2. Query parameter `token=` (Tauri mobile fallback)

JWT HS256 validation against `JWT_SECRET`, and only an ACCESS token is accepted
(`decode_access_claims`): a token whose `type` claim is anything but `"access"` - the refresh token
says `"refresh"` - is refused, as in [chat-gateway](chat-gateway.md#websocket-authentication).

**A socket upgrade must come from an allowed origin (2026-11-12).** Before the token is read, an
`Origin` header that is present must be one of the entries of `ALLOW_ORIGIN`, compared exactly, or
the upgrade is answered `403`; a request with no `Origin` is accepted; `*`, or no variable at all,
is never a list and admits no page (`src/origin.rs`). The app's
WebView opens this socket, so on every client the upgrade names an origin: an entry missing from
the list costs that client its calls. A refusal is logged with the origin it refused, once per
distinct value and then at each power of ten (`[ws] upgrade REFUSED: origin "..."`), which is the
reading to take after a deploy. `tests/p2p_signalling.rs` drives each side over a real handshake,
and the browser harness below names its own page.

### Signal frames

All frames are JSON-encoded `SignalMessage`:

| Frame | Direction | Description |
|---|---|---|
| `Join { room_id, room_token, mode? }` | Client → Server | Join a room. `room_token` is a short-lived HS256 JWT issued by chat-delivery-service (`/api/calls/initiate`) proving group membership; always required (`CALL_ROOM_SECRET` is mandatory at boot). `mode` is `"p2p"` or `"sfu"`; absent means `"sfu"`. |
| `PeerReady { initiator, peer? }` | Server → Client | P2P only: a pair is formed; `initiator` offers, the other is the polite side. Re-sent to the remaining peer when the other's device is replaced. `peer` names the other party's peer id (always sent; a 1:1 client ignores it, a mesh client keys its leg on it). |
| `PeerLeft { peer? }` / `PeerAway { peer?, disposition? }` | Server → Client | P2P only: that party's socket ended (or went away for a resume), or THIS device was replaced by a sibling (`PeerLeft` without `peer`). `PeerAway.disposition` is how that socket ended (`Disposition::as_str`: `transport-error`, `stream-ended`, `send-failed`, `keepalive-lost`), from the away seat's own record - also on the `PeerAway` a newcomer or a resumed seat is told; absent when unknown, so an older client reads the frame unchanged (2026-11-22, [calls](../frontend/modules/calls.md#a-call-that-never-connected-is-said-and-written-so-2026-11-22)). |
| `Refused { reason }` | Server → Client | The Join was refused: `room-full` (the seat cap is reached, P2P and SFU), `group-mismatch` (P2P, the token names another group than the seated peers'), `seats-mismatch` (the token's seat cap differs from the room's, P2P and SFU), `seats-refused` (a `max_seats` claim outside 2..=4 in P2P, 2..=8 in SFU), `mode-mismatch` (the room id exists in the other mode, or the token's `mode` claim names the other mode) or `room-unavailable` (SFU, the room's seat lock is poisoned - a panic elsewhere, logged at ERROR). |
| `Joined { room_id }` | Server → Client | Room join acknowledged; client is now ready to send `Offer`. P2P adds `resume_token`, `others` and, ONLY on a release's hand-off, `handoff: true` (the client re-joins at once, [calls](../frontend/modules/calls.md#the-relay-states-an-emptied-group-room-and-an-ongoing-group-call-is-joined-2026-12-17)). |
| `Offer { sdp }` | Server → Client | Renegotiation offer when tracks are added to a room. |
| `Offer { sdp }` | Client → Server | Initial offer from the joining peer (first peer in room). |
| `Answer { sdp }` | Client → Server or Server → Client | SDP answer completing a negotiation. |
| `IceCandidate { candidate }` | Bidirectional | Trickle ICE candidates (JSON-encoded `RTCIceCandidateInit`). |
| `to` / `from` on `Offer`, `Answer`, `IceCandidate`, `IceRestartRequest`, `MicSuspended` | P2P | Addressing for a mesh: the client names the addressee in `to`, the server clears it and stamps `from` with the sender's USER id - never the client's own claim. In a two-seat room an unaddressed frame still goes to the other party, so a 1:1 client is unchanged ([the mesh](#the-mesh-wp-gc2-2026-11-13)). |
| `MicSuspended { suspended }` | Client → Server → partner | P2P only, relayed verbatim: the sender's operating system took (`true`) or gave back (`false`) its microphone - the capture track's `mute`, never the user's mute button. One relay line each, no ledger counter. Dropped with a line before `Join`, in an SFU room (`p2p-only frame ... in an SFU room`) and while the partner is away; a drop is never counted as `ice_in_failed`, which counts ICE alone. The partner has no other way to tell it from silence ([calls](../frontend/modules/calls.md#the-call-in-the-background-2026-10-19)). |

### Room join flow

```
1. Client connects WebSocket
2. JWT validation → user_id
3. Client sends Join { room_id, room_token }
4. Server validates room_token:
   - room_id matches
   - sub matches user_id
   - HS256 signature valid (CALL_ROOM_SECRET)
5. Server evicts sibling peers (one SFU participant per user)
6. Server creates RTCPeerConnection (webrtc-rs)
7. Server subscribes new peer to existing room tracks
8. For each existing video track → request keyframe burst
9. Server sends Joined { room_id }
10. Peer sends Offer → Server answers → ICE → media flows
```

## Peer-to-peer mode (2026-10-17)

The 1:1 revival's server half (`src/p2p.rs`, wired in `main.rs`). A `mode: "p2p"` room opens **no
peer connection** - nothing in this mode touches webrtc-rs, TURN or a port - and only forwards
`Offer` / `Answer` / `IceCandidate` between its two peers, verbatim. Why, and the client half:
[calls lot 1](../frontend/modules/calls.md#lot-1-2026-10-17---11-audio-peer-to-peer-dev-builds-only).

- **Seats:** two users at most, one device each. A second device of a seated user REPLACES the
  first (the replaced one gets `PeerLeft`, its record `sibling-evicted`; the other party gets a new
  `PeerReady`). A third user gets `Refused { room-full }` and the room is left untouched - the
  capacity check runs before the eviction.
- **One group per room:** the room token's `group_id` claim (required since #1997) is stored on
  each seat, and a `Join` whose token names another group than the seated peer's gets `Refused {
  group-mismatch }` BEFORE any eviction - not seated, so never paired and never sent a candidate.
  chat-delivery binds the room id to its group at `initiate` and refuses a `room-token` for another
  group, so this is the second of two locks: knowing a room id buys nothing.
- **Nothing in this mode awaits a queue:** every frame - relayed, or the server's own `Joined`,
  `Refused`, `PeerReady`, `PeerLeft` - goes through `p2p::deliver` (`try_send`), so `p2p_join` and
  `p2p_leave` are synchronous. Awaiting room in another peer's bounded queue would let a peer that
  stopped reading freeze this one's socket task; awaiting this task's OWN queue would deadlock it.
  A full or closed queue drops the frame with a `p2p ... DROPPED` warning (and `ice_out_failed` on
  the partner's record for a candidate).
- **Size:** 64 KiB per message AND per frame (`MAX_SIGNAL_MESSAGE_BYTES`, both modes); either over
  ends the socket. The two caps are tested apart - one oversized frame, and an oversized message
  sent as small fragments, which only the message cap refuses. The largest legitimate frame is an
  SDP, a few KiB.
- **Roles:** arrival order, decided under the room's lock: the first in (the caller) is the
  initiator. Both ends are told in one `PeerReady` each.
- **Lifetime:** kept in `AppState.p2p_rooms`, apart from SFU rooms. The room is removed when its
  last SEAT goes (`DashMap::remove_if`, the same shard lock a racing `Join` takes). A room id lives
  in ONE mode; a `Join` in the other mode is `Refused { mode-mismatch }`.
- **A network blip is not a hangup (CALL-WIFI, 2026-10-19).** Measured on the Mi 9T: a 6 s and a
  14 s Wi-Fi outage each ended the call, because the socket's end freed the seat and told the
  partner `PeerLeft`. Now the record's FIRST disposition decides what a socket's end does:
  - `client-close` (a Close frame: a hangup) or `rate-limited` -> the seat is freed and the present
    partner gets `PeerLeft`, at once.
  - `transport-error`, `stream-ended`, `send-failed`, `keepalive-lost` (the network went) -> the
    seat stays, ABSENT, for `CALL_P2P_SEAT_GRACE_SEC` (default 60 s; the client's 15 attempts on a
    ladder capped at 4 s start their last at +55 s). The present partner gets `PeerAway`. Frames
    for an away partner are dropped with an `info` line (expected), not the `warn` of a lone peer.
  - **The keepalive is the liveness PROOF (2026-10-19).** Wi-Fi off on a phone leaves a HALF-OPEN
    socket: a ping write lands in the kernel buffer and "succeeds" for minutes, so no write error
    ever came - measured on the bench, the seat was never marked away, the partner's ICE restart
    offer was relayed into the dead socket, and after a 90 s outage the partner sat on
    "Reconnexion..." for good. Now a Ping goes out every 10 s (`CALL_KEEPALIVE_MS`) and ANY frame
    from the peer (a running browser answers every Ping with a Pong from its network stack) resets
    the count; two pings in a row unanswered (`MISSED_PONGS_LIMIT`) end the socket
    `keepalive-lost`, at most 30 s after the peer's last frame. A COUNT of ticks, so the partner of
    a device that never returns is told `PeerAway` within 30 s and `PeerLeft` within ~90 s. The
    loop's `select!` is `biased` with the socket read FIRST and the outbound queue (`Shutdown`)
    before the tick, so a Pong already readable is never counted missing and a socket whose seat
    was resumed is never accused; the interval is `MissedTickBehavior::Delay`, so a stalled loop
    does not fire its missed ticks back to back. **Every write the loop makes is bounded by one
    keepalive period** (`bounded_write`): a peer that stops READING fills the TCP window, and an
    unbounded write would park the loop - and its liveness tick - for as long as the kernel keeps
    the connection. A frame not taken in time ends the socket `send-failed`, a Ping
    `keepalive-lost`, each with a `... not taken within N ms - the peer reads nothing (TCP
    backpressure), held dead` line; both keep the p2p seat. Pinned by the unit test
    `a_write_the_peer_never_takes_ends_at_its_bound` (a write that never completes, so no clock
    decides it); an end-to-end backpressure test would race the keepalive itself, whichever fills
    first.
  - **A BEHAVIOUR CHANGE THIS BUYS, OWED A READING.** The Pong comes from a RUNNING process - a
    throttled background tab answers. A SUSPENDED one does not: an iOS or Android app the OS froze
    mid-call (screen locked, app backgrounded) now ends `keepalive-lost` 20-30 s in, and its
    partner gets `PeerLeft` ~60 s later; before, a suspended app's socket sat half-open and the
    seat stayed "present". Whether the bench phones stay running in a call with the screen locked
    is CALL-L1 row 11
    ([device-verification](../device-verification.md#call-l1-a-11-dev-call-between-the-two-bench-phones---owed-on-both));
    Android's background microphone is already CALL-LOCK-ANDROID.
  - **Resume:** every p2p `Joined` carries `resume_token`, a room token this service mints with the
    same `CALL_ROOM_SECRET` plus a `seat` claim (the peer id), valid 4 h (the longest call
    chat-delivery counts). A `Join` with it takes THAT seat back IN PLACE - same user and group
    only - so the roles never change. Both present parties then get `PeerReady { resumed: true }`
    (keep the peer connection, the initiator restarts ICE); an away partner gives the resumer
    `PeerAway`; a partner that hung up meanwhile gives it `PeerLeft`. A resume that finds no seat
    (expired, never this user's, room gone) is `Refused { call-over }` and never creates a room. If
    the server had not yet seen the old socket die, the resume replaces the live seat, the old
    record ends `resumed` (expected) and the old socket is CLOSED (an internal `Shutdown` its loop
    turns into a Close frame), so a half-open socket never lingers until the keepalive holds it
    dead.
  - `IceRestartRequest` (client -> partner) is relayed verbatim like an SDP: the polite side asks
    the initiator to restart ICE, since only the initiator offers. No counter, one relay line each.
  - **Grace end:** `[call] p2p seat EXPIRED room= peer=` at `warn`, the seat is freed, a present
    partner gets `PeerLeft`. The grace is a RESOURCE bound, never a verdict: a wrong value ends a
    dead call earlier or later, and a late resume is answered `call-over`.
  - A p2p `Join` whose token fails verification is now answered `Refused { token-refused }`
    instead of silence, so a client never waits out its Join timeout on a token that cannot pass.
- **Record:** `[call] session end room= peer= mode=p2p disposition= duration_ms= paired_ms= ...`
  with the usual counters, where `*_in` counts frames FROM this peer and `*_out` frames relayed TO
  it. `paired_ms` replaces `connected_ms`, because ICE runs between the clients and this service
  cannot see it - printing an ICE state would be a column answering a question it never measured.
  `paired_ms=-` means the other party never came. Plus `[call] p2p paired room= initiator= polite=`
  and one `[call] p2p offer|answer relayed` line per SDP (none per candidate).
- **Keepalive (both modes):** the socket loop sends a WebSocket Ping every 10 s (25 s until
  2026-10-19). A P2P call sends no signalling once connected, and production's host nginx closes a
  proxied socket after 60 s without a read from upstream (realtime-media-feasibility section 9,
  4a). Since 2026-10-19 it is also the liveness proof: two pings unanswered end the socket
  `keepalive-lost` (see the network-blip item above).
- **Pinned by** `src/p2p.rs` tests and `tests/p2p_signalling.rs`, which runs the real binary over
  real WebSockets with real room tokens. Each test starts the binary on `PORT=0` and reads the port
  it BOUND from its `Call service listening on <addr>` line (logged after `bind`, so it is also the
  readiness event). Picking a free port in the test and releasing it for the child to bind later
  let parallel tests collide: a readiness probe answered for another test's service, and a socket
  was reset under it (1 run in 30 failed that way, 0 in 90 since, 2026-10-18).

### The mesh (WP-GC2, 2026-11-13)

A GROUP call is the same p2p room grown past two seats: every pair of participants is one leg,
negotiated through this service exactly as a 1:1 call is, and no media ever reaches it
([group calls](../frontend/modules/calls.md#group-calls---the-mesh-server-half-wp-gc2-2026-11-13)).

- **The cap is signed, not chosen here.** chat-delivery signs `max_seats` into a group call's room
  token (4 in audio, 3 in video, owner decision D-A); a token without the claim is a 1:1 call, two
  seats, as before. The first `Join` fixes the room's cap; a later token with another cap is
  `Refused { seats-mismatch }`, a claim outside `2..=4` (`MAX_MESH_SEATS`) `Refused { seats-refused }`.
  The user past the cap is `Refused { room-full }` and the room is left untouched - the check runs
  before any eviction, as before. **Interim** (2026-11-13): once a relay leg exists (WP-GC3/GC4) the
  call moves everyone to it instead (D1), and this refusal goes.
- **Pairs.** A newcomer is paired with every present seat in one step (`Seats::pair_up`): the
  EARLIER seat initiates, the newcomer is polite, and both ends get one `PeerReady { peer }` per pair.
  `Seats.paired` remembers each pair by user, so a resume or a sibling's replacement re-announces
  exactly the pairs it broke and no other.
- **Routing** (`P2pRoom::relay`, which hands the frame on under the room's lock). A frame naming
  `to` goes to that peer only, stamped `from`;
  an unknown or away addressee drops it with a line. An unaddressed frame in a two-seat room goes
  to the other party (the 1:1 wire, unchanged); in a mesh it is dropped as `unaddressed`, except
  `MicSuspended`, which is broadcast to every present party.
- **No `PeerReady` after a `PeerLeft`.** A pairing is decided under the room's lock and announced
  after it; the announcement re-takes the lock and sends only if both seats are still present
  (`P2pRoom::announce_if_present`), so a departure in between is either announced after it or
  wins and nothing is announced. A poisoned room lock is a panic, never read as an empty room.
- **Departures.** A leave, an expired grace or an away seat tells every remaining present party,
  each with its own `PeerLeft { peer }` / `PeerAway { peer }`; the room ends with its last seat.
- **One device per user (WP-GC8, 2026-11-16).** A user's second device replaces the first: the
  replaced one gets `PeerLeft` naming nobody, every other present participant ONE
  `PeerReady { peer: <the same user id> }` without `resumed`, and nothing else; a relayed frame is
  delivered under the room's lock, so the replaced device's frames precede that `PeerReady` or go
  nowhere. The full contract the client rebuilds on is
  [one device per user](../frontend/modules/calls.md#one-device-per-user-the-relays-wire-wp-gc8-2026-11-16).
- **The emptied room is STATED (2026-12-17).** Where a GROUP room (cap above 2) is removed - the last
  `Leave`, or the expiry of its last away seat; never a hand-off - the service POSTs
  `{CHAT_DELIVERY_URL}/api/internal/calls/<room>/room-empty` (`src/room_end.rs`), signed HS256 with
  `CALL_ROOM_SECRET` over `{room_id, purpose: "room-empty"}`. chat-delivery ends every member's ring on
  it. One attempt, logged either way (`room-empty stated` / `REFUSED` / `NOT delivered`); `CHAT_DELIVERY_URL`
  is set to the mesh on every estate. Pinned by `tests/p2p_signalling.rs` (a stub stands for
  chat-delivery).
- **`Joined` states `others`** (WP-GC6, 2026-11-16): every p2p `Joined`, a resume's included,
  carries the number of seats OTHER users hold at that moment, an away seat counted (it may
  resume), logged `[call] p2p joined room= peer= others=`. A client that ANSWERED a group call reads
  `others: 0` as a room everyone already left and ends the call - a fact, not a timer
  ([calls](../frontend/modules/calls.md#an-empty-room-is-a-fact-wp-gc6-2026-11-16)). Sent in a
  two-seat room too: a client older than the field ignores it, as it ignores `peer`; the SFU's
  `Joined` carries it as well (WP-GC4). Pinned by
  `a_mesh_joined_counts_the_other_seats_away_included_and_an_emptied_room_says_zero` and the raw
  1:1 wire test, which now lists `Joined`'s fields.
- **Pinned by** the `p2p.rs` unit tests (pairs, routing, the cap) and
  `a_mesh_pairs_everyone_routes_by_addressee_and_survives_a_departure`,
  `a_mesh_refuses_the_user_past_its_cap` and `a_seat_count_out_of_range_or_disagreeing_is_refused`
  in `tests/p2p_signalling.rs`. The 1:1 tests read every frame through a view that strips `peer`
  and `from`, which is the proof that a two-seat room speaks the pre-mesh wire.

## The relay for a group call (WP-GC4, 2026-11-13)

Owner decision D2: our Rust relay carries a group call past the mesh cap, E2E transforms in the path
throughout, so no clear frame ever crosses it. The SFU mode needed three things for that, all in
`src/sfu_seats.rs` and `src/main.rs`:

- **The seat cap, reserved atomically.** chat-delivery signs `max_seats` (8 for a relayed group
  call) and `mode: "sfu"` into the room token; a token without `max_seats` is two seats (a 1:1 call).
  The relay holds `2..=8` (`MAX_SFU_SEATS`: every participant's frames go to every other one, so
  egress grows with the square of the room - 56 Opus streams, ~2.8 Mbit/s at 8); a claim outside is
  `Refused { seats-refused }`. The seat is RESERVED IN ONE SYNCHRONOUS STEP while the room map's
  entry is held (`state.rooms.entry(...)`, then `SfuSeats::reserve` under the room's `std` mutex) -
  never a count checked and a peer inserted across an await, which two simultaneous joins could both
  pass. The user past the cap is `Refused { room-full }`, a token with another cap than the room's
  `Refused { seats-mismatch }`. A second device of a seated user takes ITS seat (one device per user,
  as before). A seat is freed only by the peer holding it (`SfuSeats::release`), so a device replaced
  by a sibling frees nothing, and the room is removed when no seat is held, under the same entry lock
  (`remove_if`), so a seat taken a moment ago is never orphaned in a removed room.
- **The sender of every forwarded track.** A group call's media is keyed per sender (WP-GC1), so a
  receiver must know whose frames a track carries. The SFU says it in the STREAM id: every track it
  forwards from the peer `<user_id>:<device>` has the stream id `<user_id>`
  (`forwarded_stream_id`); a browser reads it in `ontrack` as `streams[0].id` and names it as its
  receiver transform's `peer`. Not the peer id: the device is nobody's key, and `:` is not a
  character an `a=msid` identifier may hold (RFC 8830). The track id is unchanged.
- **Every forwarded track reaches a late joiner.** A participant joining a room that already
  forwards tracks offers its own m-lines only, so the tracks the answer could not place wait on
  transceivers with no mid; the SFU now renegotiates them right after its answer
  (`unnegotiated_tracks`). A client sends on a SEND-ONLY transceiver (`e2e/group-page.ts`), so no
  forwarded track is ever answered on the client's own transceiver - whose receiver transform was
  made before anyone knew whose frames it would carry - and every one arrives on a transceiver of its
  own, armed in `ontrack`.
- **A departed publisher's tracks leave with it.** Every forwarded track records its publisher
  (`PublishedTrack.publisher`). When a peer leaves or is evicted by a sibling,
  `drop_publisher_tracks` removes its entries from the room, `remove_track`s them from every other
  peer's connection and renegotiates each peer that lost one - so a late joiner is never offered a
  dead track, and a rejoin leaves ONE track set per user under its stream id (tests
  `a_departed_publishers_tracks_leave_the_room_and_every_subscriber`,
  `a_rejoin_leaves_one_set_of_tracks_per_user`). The two cannot overlap: a departure removes the
  peer from `room.peers` BEFORE its drop takes the tracks lock, and `on_track` registers AND forwards
  a track under one hold of that lock, only while its publisher is seated (`publish_if_present`) -
  so a track arriving after its publisher left is refused, and one being forwarded when it leaves is
  dropped once the forward is done, never re-added after it (tests
  `a_track_arriving_after_its_publisher_left_is_never_registered`,
  `a_departure_during_a_forward_drops_the_track_once_the_forward_is_done`).
- **`Joined` states `others`** - how many seats OTHER users hold at the reservation, read under the
  seat lock (`Reservation::Seated { others }`) and logged `[call] sfu joined room=.. peer=.. others=N`
  - the p2p `Joined` does not state it yet (`p2p_send_joined` sends `others: None`; WP-GC6 adds it),
  so a client answering into a relay room everyone already left learns it from a fact (WP-GC4 client, 2026-11-16; test
  `an_sfu_room_seats_up_to_its_cap_and_refuses_the_next_user` and the freed-seat test).
- **A renegotiation never collides with a negotiation in flight.** One owed while the peer's
  connection is not `stable` (its own offer being answered) is recorded in `renegotiate_pending` and
  offered when that negotiation returns to `stable` (`renegotiate_if_owed`, after the answer to the
  peer's offer and after a renegotiation answer is applied) - a fact, not a retry timer.
- **No map guard across an await.** Peer contexts are `Arc`s and every handler clones the context
  (or the room) out of its `DashMap` before awaiting: a shard guard held across an await can deadlock
  a task that takes the same shard on that worker.
- **An SFU `Join` carrying a p2p resume token is answered `Refused { mode-mismatch }`**, never a
  silent close.
- **The mode is signed.** A token carrying `mode` (`sfu` | `p2p`) is refused for a `Join` in the
  other mode (`mode-mismatch`), so a client cannot take a relayed group call into a mesh or the
  reverse. Tokens without the claim (1:1 calls, the mesh, every token older than WP-GC4) leave the
  choice to the `Join`, as before.
- **Opaque frames, unchanged.** The forwarding loop copies RTP packets from the publisher's track to
  each subscriber's (`write_rtp`) and never reads the payload, which is E2E-encrypted by the clients'
  transforms: the relay holds no key and learns nothing it could open.

Pinned by the `sfu_seats.rs` unit tests (the cap, a sibling's seat, release by the holder only, a
token with another cap, the 2..=8 bound, the stream id is the user id and a valid msid identifier)
and, in `tests/p2p_signalling.rs`, `an_sfu_room_seats_up_to_its_cap_and_refuses_the_next_user`,
`racing_joins_never_seat_more_than_the_cap` (eight joins sent before any answer is read: exactly
three seated), `an_sfu_seat_is_freed_by_its_holder_and_counts_are_checked` and
`a_token_signing_a_mode_refuses_a_join_in_the_other`; end to end by the `sfu-group` scenario below.

**What chooses it** is `platform_config.call_relay` (`none` | `call-service` | `cloudflare`, core migrations 023 and 026 - `cloudflare` never reaches this service: Cloudflare Realtime carries the call through chat-delivery's [proxy](../frontend/modules/calls.md#the-cloudflare-relay-wp-gc3-server-half-2026-11-16), and its `mode: cloudflare` token cannot seat here;
`/admin/platform`, published as `calls.relay`), read by chat-delivery at a group call's `initiate`
([calls](../frontend/modules/calls.md#the-relay-leg-wp-gc4-2026-11-13)). Production stays `none`;
the dev seed writes `call-service`.

## Room lifecycle

- Rooms are created on first `Join` and evicted when the last seat is freed.
- Stale rooms (no signal activity > 30 minutes) are cleaned up by a background tokio task (every 5 minutes).
- **Every path that drops a peer calls `RTCPeerConnection::close()` first** - the ordinary hangup,
  sibling eviction and the stale-room reaper alike. webrtc-rs holds the ICE agent and its TURN
  allocation until told to let go, and a relay allocation left running is billed against the same
  monthly budget [`getIceServers`](chat-delivery.md#calls) refuses credentials to protect. It is
  also what makes the session record below true: a `session end` line emitted while the allocation
  is still live states an end that has not happened.

## ICE / TURN configuration

The SFU fetches short-lived TURN credentials from the Cloudflare Calls API **once per peer
connection** (`resolve_ice_servers()`, called from the `APIBuilder` path), not at startup - so a
process that has never had a caller logs nothing about ICE at all, and silence here means "no call
was placed", not "acquisition failed". Both are true of production today: calls are held off
(`CALLS_ENABLED`, see [calls module](../frontend/modules/calls.md)) and the container has logged one
line since it started. Two of the acquisition's own failure branches are silent, which is what makes
that ambiguity readable only from the source - [backlog P3](../backlog.md).

The credentials come from:

- `CLOUDFLARE_CALLS_API_TOKEN` - API token for Cloudflare
- `CLOUDFLARE_TURN_KEY_ID` - TURN key identifier
- `CLOUDFLARE_TURN_TTL_SECONDS` - Credential TTL (default: 7200)

If Cloudflare is not configured, it falls back to `TURN_URL` / `TURN_USERNAME` / `TURN_CREDENTIAL` env vars (dev only). Without any TURN configuration, falls back to Google STUN only.

The SFU filters out TURN URLs incompatible with webrtc-rs (TCP, TLS, port 53, 80, 443) - only TURN/UDP is usable.

## Video keyframe recovery

Since the SFU forwards opaque E2E-encrypted RTP, it cannot detect when subscribers need a keyframe. Two mechanisms compensate:

### On-demand PLI forwarding

When a subscriber's browser sends RTCP PLI/FIR (unencrypted feedback), the SFU relays it to the publisher. This covers:
- Late joiners (missed the last keyframe)
- Packet loss on the subscriber's path

### Periodic recovery timer

A slow 3-second timer nudges one PLI per video track *only when no on-demand PLI was relayed recently* (coalesced via `last_pli` timestamp). This bounds freeze duration when a relayed PLI is itself lost on a lossy TURN path.

## Renegotiation

When a new track arrives, all existing peers must be renegotiated. `schedule_renegotiate` uses a per-peer generation counter to debounce multiple simultaneous track additions (audio + video = one offer), waiting 300 ms before sending the offer.

## Rate limiting

Max 50 signal frames per second per peer. Exceeded peers are disconnected.

## The call record

A call failure is seen in halves. The caller's client knows it sent an offer; the callee's client
knows it never rang. Neither log can say which of the two halves failed, because neither side sees
the other. **The SFU is the only witness that sees both**, so it keeps a per-socket ledger
(`CallLedger`) and emits it as one line when the socket ends. The record exists for attribution,
not for observability: its job is to separate causes that otherwise look identical.

### The join key

`chat-delivery-service` mints the room id in `POST /api/calls/initiate`, and the client assigns it
to `currentCallId` unchanged (`frontend/src/lib/services/CallService.ts`). **`callId` and `roomId`
are the same value**, which is the only thing joining the ring fan-out's `[ring] call=<uuid>` lines
to the SFU's `room=<uuid>` lines. Nothing else links the two services' halves of a call, so that
identity must not become two values.

### The lines

| Line | When | Reads |
|---|---|---|
| `[call] invite room= user= group=` | `/api/calls/initiate` (chat-delivery) | the caller asked for a room |
| `[ring] call= group= rang=N/M devices` | ring fan-out (chat-delivery) | how many devices were actually pushed |
| `[call] join-token room= user= group=` | `/api/calls/room-token` (chat-delivery) | a callee is about to join the SFU |
| `[call] socket open peer=` | WS upgrade accepted | authenticated, not yet in a room |
| `[call] session start room= peer=` | `Join` accepted | the ledger begins here |
| `[call] track published room= peer= kind=` | `on_track` | this peer's media reached the SFU |
| `[call] ice connected room= peer= after_ms= …` | first `Connected`/`Completed` | media path formed, and how long it took |
| `[call] ice Failed\|Disconnected room= peer= connected_ms= …` | ICE left `connected` | `Failed` is terminal (negotiation gave up); `Disconnected` is NOT - webrtc-rs reports it on missed consent checks and may return to `connected`. Carries the counts |
| `[call] session end room= peer= disposition= …` | socket closed | **the record** |

`peer` is `{user_id}:{uuid}` - one socket, not one user, so a user's two devices are two records.

### Disposition - why the session ended

Set **once, first cause wins**. An evicted device sends a `Close` frame moments later and a reaped
room's socket errors out afterwards; recording the last event would report the consequence and hide
the cause. The tokens are a contract the campaign greps on, pinned by
`disposition_tokens_are_stable`:

| Token | Meaning | Level |
|---|---|---|
| `client-close` | the client sent a `Close` frame - a hangup | info |
| `sibling-evicted` | the same user joined from another device; this one was replaced | info |
| `resumed` | p2p: the same device took its seat back on a new socket before this one was seen to die | info |
| `handed-off` | p2p: the replica was told to stop while the room had never paired; the socket was closed with a token that seats it on the next replica ([a release](#a-release-replaces-this-service-beside-the-old-one-2026-12-02)) | info |
| `transport-error` | the socket errored mid-call - the network went away (p2p: the seat stays away for a resume) | warn |
| `stream-ended` | the stream ended with no `Close` frame - a client that died | warn |
| `rate-limited` | > 50 frames/s; the SFU disconnected it | warn |
| `send-failed` | the SFU could not write to this peer | warn |
| `room-reaped` | the room was still held when the 30-minute reaper ran | warn |
| `keepalive-lost` | the peer answered none of the last two keepalive pings - a half-open socket, the network gone (p2p: the seat stays away for a resume) | warn |
| `unknown` | no branch classified the ending - a hole in `main.rs`, not in the call | warn |

Only the first four are endings the design intends; everything else accuses. In p2p mode `transport-error`, `stream-ended`, `send-failed` and `keepalive-lost` keep the seat away for a resume ([peer-to-peer mode](#peer-to-peer-mode-2026-10-17)) - the record still accuses, because the network went.

### The fields that separate the causes

```
[call] session end room=<uuid> peer=<user>:<dev> disposition=transport-error duration_ms=41230 \
  connected_ms=38104 ice_state=Failed offer_in=1 answer_out=1 offer_out=2 answer_in=2 \
  ice_in=14 ice_buffered=3 ice_in_failed=0 ice_out=11 ice_out_failed=0 tracks_pub=2 tracks_sub=2
```

- **`duration_ms` next to `connected_ms`** is the pair that answers "was the call short, or did it
  never happen". `connected_ms=-` means media never flowed at all - it is rendered as a dash rather
  than a zero precisely so it cannot be read as a very short call.
- **`offer_in` / `answer_out` / `offer_out` / `answer_in`** say *which side sent* and *which side
  never arrived*. A peer with `offer_in=1 answer_out=0` was answered by nobody; `offer_out=3
  answer_in=0` is a client that ignored renegotiation.
- **`ice_in` vs `ice_out`** separate a TURN fault from a client that never trickled: candidates
  gathered on both sides with no pair formed is the former, `ice_in=0` is the latter. They look
  identical without the counts, which is why the terminal ICE line carries them too - built out of
  the same helper as the record so the two cannot disagree.
- **`ice_buffered`** counts candidates that arrived before the offer was applied (normal trickle
  ordering); `ice_in_failed` counts ones that were rejected.

### What is deliberately not logged

**No line per ICE candidate.** A call gathers dozens, on every socket, and a per-candidate line at
info level would bury the eight lines that answer a question. The count at the end of negotiation is
the figure; the trickle is not. Likewise, no log line carries an SDP blob or a candidate string -
`SignalMessage::kind()` exists so a line can name the frame without its payload.

`resolve_peer` also stays **silent when the disposition is already set**: an evicted device keeps
trickling ICE for a second or two, and warning about a peer whose absence is already recorded is
noise about a cause already named.

### Pinned by

`apps/call-service/src/main.rs` `#[cfg(test)] mod tests` (10 tests) for the ledger and the token
contract, and `apps/chat-delivery-service/src/services/calls.service.spec.ts`
(`the server-side call record`) for the invite half. Neither asserts a wall clock - only whether a
duration is present or absent.

## The end-to-end call in CI

**Decided by the owner on 2026-11-01 (D3):** the SFU is kept working for the day the School opens
UDP to it (D2, [group calls](../decisions/group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md)),
and what proves it works is a CALL, run in CI on every change that touches it - never a compile, and
never a by-hand session nobody repeats.

`apps/call-service/e2e/run.mjs` (bun) is that call. The CI job `test-call-service-e2e`
([cicd](../cicd.md#package-1-opening-a-pull-request-ciyml)) builds the binary, starts a throwaway
coturn on the runner's own address (`docker run --network host`, a fresh credential per run) and
runs:

```sh
bun apps/call-service/e2e/run.mjs --turn "turn:<ip>:3478?transport=udp" --turn-user e2e --turn-credential <pw>
bun apps/call-service/e2e/run.mjs                 # a dev box, no TURN: host candidates, ~15 s
```

| Part | What it is |
| --- | --- |
| The service | the crate's own binary on `PORT=0`, its port read from its `listening on` line; `JWT_SECRET` and `CALL_ROOM_SECRET` random per run, `TURN_URL` / `TURN_USERNAME` / `TURN_CREDENTIAL` set, Cloudflare's variables EMPTY - the env path is the one under test |
| The browsers | two headless Chromes (`tools/headless-chrome/chrome.mjs`, shared with the call audio rig) with Chrome's fake microphone, each with ONE peer connection - to the SFU - relay-only when a TURN server is given |
| The E2E transform | the app's `frontend/src/lib/workers/encryption.worker.ts`, BUILT FROM SOURCE, keyed per direction with crossed test keys; transforms assigned in the task that created the sender, and in `ontrack` for a transceiver the SFU's offer created ([the rule](../durable-rules.md#calls-and-their-record---call-service)) |
| The signalling | the service's real SFU protocol (`page.ts`): `Join { mode: "sfu" }`, `Joined`, the client's `Offer`, the SFU's `Answer`, the SFU's renegotiation `Offer` once the other participant publishes, trickled candidates both ways. The client has no SFU path since the 1:1 calls went peer to peer, so this page is the reference SFU client until WP-C11 writes the app's |
| Stand-ins | the keys (fixed bytes, not an MLS export), the tokens (minted by the driver with the service's secrets, not by chat-delivery-service), no ring |

**It passes only on proof** - each browser's worker DECRYPTED at least 250 audio frames under its
receive key, which is the other browser's send key, with no decrypt failure; the sender encrypted as
many; at least 250 inbound packets; with TURN, the selected candidate pair is `relay` on both
browsers and the SFU logged `SFU using TURN_URL env` (so it ran relay-only too). A frame that opens
was encrypted by the other participant and reached this one through the SFU, and through nothing
else. Then the SFU's own record: `ice connected` and an audio `track published` for both peers, and,
after both hang up, two `session end ... disposition=client-close` lines whose `connected_ms` is a
number.

**No clock decides it.** Every wait - the Chrome launch and every page call included - is raced
against a proof of failure, and ends on it or on success: the service or a Chrome exiting; the page
throwing or a script that would not load (CDP `Runtime.exceptionThrown`, a `network`/`javascript`
`Log.entryAdded` error); the encryption worker's `error` or `messageerror` (a worker that 404s
would otherwise leave every `state()` waiting for a report); `Refused`; a signalling socket closing
before the hangup; a peer connection `failed`; the SFU's `ice Failed` for the room (`Disconnected`
is logged as transient, never a verdict); a refused TURN allocation (`icecandidateerror` under a
relay-only policy with one server); a frame that does not decrypt; **250 packets received and 0
decrypted** - the receiver transform is out of the path, which no later packet changes
(`CALL-E2E-BYPASS-MI9T`); under TURN, a selected pair that is not `relay` -> `relay`. After the
hangup the run first waits for both pages' sockets to finish the close handshake (the service has
both ends), then for the two `session end` lines; a service that then writes NOTHING for 40 reads
has failed to record the end, named as such - a bound on silence, not on how long anything took. A
run in which nothing happens and nothing fails hangs, and the job's `timeout-minutes` is the only
bound. The TURN password is `::add-mask::`ed, the runner's address is the default route's `src`
(`ip -4 route get`), and coturn's log is printed `always()` - a run cancelled by the timeout needs it
most.

**What it covers that nothing did before:** a browser peer, DTLS-SRTP between Chrome and webrtc-rs
0.17, the SFU's forwarding loop carrying E2E-encrypted Opus untouched, the renegotiation path
(`schedule_renegotiate`: the first participant receives the second's track by an SFU offer -
`offer_out=1 answer_in=1` on its record), the ledger end to end, and a TURN relay on both legs.
**What it does not:** video and the PLI relay, Cloudflare's TURN (production's provider; the
School drops the UDP the SFU needs to reach it, [feasibility](../infrastructure/realtime-media-feasibility.md)),
a phone, more than two participants (the mesh scenario below covers three, peer to peer). First measured on a Windows dev box (Chrome 156, no TURN,
2026-11-01): PASS, ~250 frames each way decrypted, 0 failed. **First CI run (#2878, 2026-11-01):
PASS** - `relay/udp->relay` on both browsers through coturn, 253 and 255 frames decrypted, 0
failed, both sessions `client-close` with `connected_ms` 5758 and 5557.

### The mesh scenario (WP-GC2, 2026-11-13)

`run.mjs --scenario mesh` is the group call's proof, run by the same job as a second step on the
same coturn (`if: !cancelled()`, so a red pair never hides the mesh's verdict). `--scenario pair`
is the default and is the run above, unchanged.

| Part | What it is |
| --- | --- |
| The room | ONE p2p room whose tokens sign `max_seats: 3`, three headless Chromes on `group-page.ts`, each `Join { mode: "p2p" }` |
| The legs | one peer connection per other participant, made on that pair's `PeerReady { initiator, peer }` (the earlier seat offers); every frame sent carries `to`, every frame received is routed by the `from` the relay stamped; relay-only with `--turn` |
| The keys | one key per SENDER: the app's `deriveGroupCallKeys` (`utils/callKeys.ts`, label `mls-webrtc-media-group-v1`) over a stand-in exporter (HKDF of a secret the driver gives all three pages - the MLS exporter is out of scope); the worker keyed with `setGroupKeys` before the first track |
| The transforms | assigned in the task that created the sender and its transceiver; the SENDER transform names its own user, the RECEIVER transform the remote user (`options.peer`), so the worker opens that leg with that sender's key and no other |

**It passes only on proof that EVERY ONE of the 6 directed legs** opened at least `--frames` (250)
frames under that sender's key - read from the worker's `byPeer` report, which counts each
participant's frames apart (`opened`, `failed`, `droppedNoKey`) because a total would hide one dead
leg behind the others - with 0 frames that failed to open and 0 dropped for want of a key, at least
as many packets on that leg's peer connection, and, under TURN, a `relay` -> `relay` pair on every
leg. Then three more proofs, in order:

- **The cap is the server's.** A FOURTH user, holding a valid access token and a valid room token
  for the same room, joins over a bare socket while the three hold their seats and must be answered
  `Refused { room-full }`.
- **The verdict is not vacuous (the negative).** One receiver's key for one sender is replaced with
  random bytes (`addReceiveKey`). That leg must then fail the very predicate the positive proof used
  - its frames failing to open - while the five other legs keep passing it, and after the leg's
  FIRST failed frame not one more of its frames may open: a receiver transform handles its frames one
  at a time, so every later frame met the new key. A frame opening under a random key would mean the
  key is not what opens the leg.
- **The record.** Three `session start ... mode=p2p seats=3`, and after the hangups three
  `session end ... mode=p2p disposition=client-close` lines whose `paired_ms` is a number.

The same no-clock rule holds; a `PeerLeft` or `PeerAway` before the driver says the call is ending is
a fault. First measured on a Windows dev box (Chrome, no TURN, 2026-11-13): PASS, 293 to 302 frames
opened per leg, the fourth user `room-full`, the negative leg 269 frames refused.

### The relayed group scenario (WP-GC4, 2026-11-13)

`run.mjs --scenario sfu-group` is the relay's group call, the job's third step on the same coturn:
FIVE browsers (past the mesh cap of 4) in ONE SFU room whose tokens sign `max_seats: 5` and
`mode: "sfu"`, each with one peer connection to the SFU, made and negotiated by THE APP'S OWN SFU LEG
since 2026-11-16 (`frontend/src/lib/services/callSfuLeg.ts`,
[calls](../frontend/modules/calls.md#the-apps-sfu-leg-wp-gc4-client-2026-11-16)) - its microphone on a send-only transceiver,
its sender transform naming itself - and one receiver transform per forwarded track, naming the
sender read from the track's stream id. Keys as in `mesh`: the app's `deriveGroupCallKeys`, the
worker keyed with `setGroupKeys`; relay-only through coturn with `--turn`, the SFU relay-only too.

**It passes only on proof that EVERY ONE of the 20 directed legs** - each receiver, each of the 4
other senders - opened at least `--frames` (250) frames under that sender's key (the worker's
`byPeer`), with 0 failed and 0 `droppedNoKey`, at least as many packets on that sender's inbound
track, and, under TURN, a `relay` -> `relay` pair; the SFU's `ice Failed` for the room fails the run
as in `pair`. Then: a SIXTH user is refused `room-full` by the SFU's own cap; the negative of `mesh`
(a wrong key fails that leg and only that leg); the SFU's record - `ice connected` and an audio
`track published` for all five, `SFU using TURN_URL env` under TURN, then five
`session end ... disposition=client-close` lines whose `connected_ms` is a number.

First measured on a Windows dev box (Chrome, no TURN, 2026-11-13): PASS - every one of the 20 legs
at 254 to 516 frames opened, the sixth user `room-full`, the negative leg 273 frames refused, the
last joiner's record `offer_out=1 answer_in=1 tracks_sub=4` (its four tracks came by the
renegotiation that follows its own offer).

**The readiness of coturn is read from the KERNEL** (`ss -lun` shows its UDP socket on the
runner's address), never from a line of coturn's log: the first two runs waited for good on that
line - once behind `docker logs | grep -q` under `pipefail`, which is never true (grep's early exit
gives `docker logs` a SIGPIPE, 141), and once on the line itself.

**No upgrade was needed to make it work**: webrtc-rs 0.17 places the call. The 0.20 port stays a
separate decision ([calls](../frontend/modules/calls.md#the-webrtc-020-port-measured-2026-09-15)),
and this call is what any port would have to pass.

## A release replaces this service beside the old one (2026-12-02)

`canari.deploy.replace: overlap`, rotation `frontend:3004` (both compose files): the deploy starts the
new replica next to the old one, moves the frontend's `$target_call_service` list to it once it is
healthy, and only then sends the old one SIGTERM ([cicd](../cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to)).
Before, the service was recreated in place and every call being set up in those seconds failed.

- **The room table stays in process memory, by design, and a release ends the PAIRED calls it carries.** The
  contract: a socket of a paired room on the retiring replica lives until its call is over or Docker's stop timeout
  (10 s in the deploy) kills it; its client then resumes on the new replica, finds no seat and is
  answered `call-over` (the same answer a restart gave before). A paired room is not handed over: an
  SFU room holds live peer connections that cannot move, and a p2p room that paired holds a
  negotiation, or a call whose partner hung up, that its resume must still be told - the media of a p2p call never touched this service. A `Join` after the list moved lands on the new replica.
- **A call still RINGING across the take-out is handed to the new replica (2026-12-06).** The failure
  it closes: the caller joined the old replica, the callee answered on the new one, the caller's
  resume found no seat there and was answered `call-over`, so the call ended in the ring - the window
  of one ring, once per release ([the entry that asked for it](../device-readings-1-10-1-web-final.md)).
  **The decision, of the options the entry named.** (1) The frontend's nginx routing a `Join` by room
  id to the replica that holds it: refused - the deploy's whole contract is that the list names ONE
  replica after the move, and routing by id would keep the old one in the list for as long as any
  of its rooms lives. (2) The old replica handing an unpaired room to the new one at SIGTERM: TAKEN,
  with the CLIENT as the carrier rather than a channel between replicas, because an unpaired room's
  whole state is "these users wait, in this group, under this cap" - a signed token holds it. How:
  - SIGTERM runs `hand_off_unpaired_rooms` (`src/main.rs`) before the listener closes: every p2p
    room that never paired (`P2pRoom::hand_off`, `paired_once` false, decided under the room's lock)
    leaves the table. Each PRESENT seat is sent a `Joined` whose `resume_token` is a HAND-OFF token -
    a room token like chat-delivery-service's (same room, user, group, the room's `max_seats`, mode
    `p2p`, claim `handoff: true`, no `seat`), whose `exp` is the seat grace - checked with
    jsonwebtoken's default 60 s leeway like every room token, so accepted up to grace + 60 s, 120 s
    by default - and its socket is closed. Its record ends `handed-off` (expected).
  - **The process leaves only once every handed-off socket was told** (review of #4487, M1). Taking
    a seat out of the table is not telling its socket: the `Joined` and the Close are only QUEUED,
    and a drain counting the tables alone let the process exit and drop them - a bare close, a
    resume with the OLD seat token, `call-over`, under a log saying `handed-off`. So each told seat
    is counted in `AppState::handing_off` by a `HandOffHold` - RAII, so the count cannot leak - created
    before its record is closed `handed-off` and parked on the seat's ledger, which the socket task's
    session owns: it drops when that task ends, once it has written what was queued, on any path (a
    return, a panic, an abort - `a_handed_off_socket_task_that_panics_is_uncounted`); the drain predicate is rooms +
    p2p rooms + that count. `CallLedger::end` lets one cause win, so a socket that ended at the same
    moment gets no hold: the hand-off drops it at once. A seat whose
    `Joined` cannot be queued (no token, a full or closed queue) is NOT taken out: it stays in its
    room, which drains in place, and the line says so.
  - The client needs no new code: `CallService.ts` keeps the token of the LAST `Joined`, and a socket
    that drops after its room was joined is resumed with it, on its 1 s first rung. The deploy moved
    the traffic before the SIGTERM, so that `Join` lands on the new replica, which seats it AFRESH
    (no `seat` claim: a plain join) and logs `carried over from a replica that left before the room
    paired`. The callee's `Join` pairs there, the first one in initiating - whichever arrives first.
  - **No unpaired room is missed, by construction**: a fresh p2p `Join` holds the read side of
    `AppState::draining` across its seating and its reading of the flag, and the sweep takes the
    write side to set it, so a room seated on the retiring replica is either seen by the sweep or
    hands itself off on its own `Join` (a socket opened before the listener closed may still join).
  - The hand-off `Joined` states no `others`: that replica no longer states the room, and a client
    reads an absent count as unknown ([calls](../frontend/modules/calls.md)). An AWAY seat of an
    unpaired room (its socket already gone) cannot be told where to go: logged `nothing can tell it
    where to go` at `warn`, its resume answered `call-over` as before.
  - A drained replica leaves sooner: an unpaired room no longer holds it to Docker's kill.
  - **What it does not close.** The window opens at the TAKE-OUT, not at the SIGTERM: the deploy
    moves the list (`infrastructure/lib/rolling.sh`), reads the old replica quiet, and only then
    stops it, and the caller re-joins on its 1 s first rung after that - a few seconds per release.
    A GROUP call answered on the new replica inside it reads `others: 0`: the `Joined` of a hand-off
    now carries `handoff: true` (the client re-joins at once), and the member asks the server whether the
    call still stands before it ends ([calls](../frontend/modules/calls.md#the-relay-states-an-emptied-group-room-and-an-ongoing-group-call-is-joined-2026-12-17)).
    A 1:1 callee just waits for its `PeerReady`, and pairs when the caller arrives.
  - Pinned by `p2p::tests` (`a_room_that_never_paired_is_handed_off_whole`, `..._paired_once_is_not_handed_off`,
    `an_away_seat_of_an_unpaired_room_is_named_apart`, `a_seat_that_cannot_be_told_stays_and_its_room_drains_in_place`)
    and, on the real binary with two replicas in turn (`tests/p2p_signalling.rs`, unix, CI):
    `a_caller_ringing_across_a_release_is_paired_on_the_next_replica` (the token is refused to
    another user), `a_callee_answering_before_the_handed_off_caller_returns_is_paired_with_it`,
    `a_handed_off_mesh_room_keeps_its_cap`, `every_handed_off_socket_is_told_before_the_process_leaves`
    (20 callers, each told before its Close, every record before `Drained`; it failed 2 runs in 3 with the count
    taken out of the drain) and `a_join_after_the_sweep_hands_its_room_off_at_once`. The browser e2e harness (`e2e/run.mjs`) drives its own
    page, not `CallService.ts`, so a case there would prove the harness page's resume, not the app's:
    the app's half is a reading on dev.
- **The old replica leaves by a proof, not a clock** (`src/drain.rs`): SIGTERM closes the listener
  (`with_graceful_shutdown`), then the process waits until `rooms` and `p2p_rooms` are both empty, and no handed-off socket is still being told, and
  exits. The log says `Draining: N room(s) still open` when it first reads one and each time the count
  changes, then `Drained: no room is open, exiting`. Unit tests: `drain::tests`. Said plainly: on a replica that carries a live call the proof is rarely reached before Docker's 10 s stop kills the process - a p2p seat whose socket drops waits `CALL_P2P_SEAT_GRACE_SEC` (60 s) for its device, so its room stays open longer than the deploy waits. The drain is exact for an IDLE replica (it exits at once, and a replica carrying only ringing calls is idle once it handed them off) and a bound for a busy one; a paired call then resumes on the new replica and is answered `call-over`. `drain::tests` and `a_sigterm_closes_the_listener_and_the_process_leaves_with_its_last_room` (`tests/p2p_signalling.rs`, unix, CI) pin it.
- Its healthcheck carries `start_interval: 2s` (the old replica leaves when the new one is `healthy`).

Unverified until a deploy reads it: the `Draining`/`Drained` lines and a ringing call handed off on a real release ([the reading](../device-readings-1-10-1-web-final.md)); the
`deploy-rolling` load test does not cover this service (its fixture estate has no call-service).

## Environment variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `JWT_SECRET` | yes | - | HS256 secret (shared with all services) |
| `CALL_ROOM_SECRET` | **yes** | - | Secret for room access tokens. Unset or empty, the service REFUSES TO START (it used to disable room access control; no dev flag exists, the local compose supplies a dev value) |
| `ALLOW_ORIGIN` | **yes** | - | The origins a socket upgrade may name, comma-separated; the value chat-gateway reads. Unset or `*`, every upgrade from a page is refused and the service says so at ERROR ([above](#websocket-protocol)) |
| `PORT` | no | `3004` | Listen port |
| `CALL_P2P_SEAT_GRACE_SEC` | no | `60` | How long a p2p seat whose socket dropped without a Close frame waits for its device to resume ([above](#peer-to-peer-mode-2026-10-17)). Not a number -> logged, default kept |
| `CALL_KEEPALIVE_MS` | no | `10000` | Keepalive ping period; two pings in a row unanswered end the socket `keepalive-lost` ([above](#peer-to-peer-mode-2026-10-17)). Set only by the integration tests. Not a positive number -> logged, default kept |
| `CLOUDFLARE_CALLS_API_TOKEN` | no | - | Cloudflare API token for TURN credentials |
| `CLOUDFLARE_TURN_KEY_ID` | no | - | Cloudflare TURN key ID |
| `CLOUDFLARE_TURN_TTL_SECONDS` | no | `7200` | TURN credential TTL |
| `TURN_URL` | no | - | Static TURN URL (dev fallback) |
| `TURN_USERNAME` | no | `user` | Static TURN username |
| `TURN_CREDENTIAL` | no | `password` | Static TURN credential |

## See also

- [`chat-delivery-service` calls API](chat-delivery.md#calls) - room token issuance, ring signaling
- [`protocols/mls-protocol.md`](../protocols/mls-protocol.md) - MLS E2E encryption for call signaling
- [`frontend/modules/calls.md`](../frontend/modules/calls.md) - Call UI module
