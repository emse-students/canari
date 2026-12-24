# call-service: peer-to-peer rooms, the mesh and release hand-off

## Purpose

The `mode: "p2p"` half of [call-service](call-service.md): a room that opens **no peer connection** (no
webrtc-rs, TURN or port) and only seats users and relays `Offer`, `Answer`, `IceCandidate`,
`IceRestartRequest` and `MicSuspended` between them. A 1:1 call is a two-seat room; a group call up to the
mesh cap is the same room with more seats and addressed frames. Media never reaches this service. The
relayed (SFU) mode and the socket basics are on the main page.

## Where it lives

| What | Where |
| --- | --- |
| Room, seats, pairing, routing, hand-off | `apps/call-service/src/p2p.rs` (`P2pRoom`, `Seats`, `pair_up`, `relay`, `announce_if_present`, `hand_off`) |
| Join, resume, grace, leave, `p2p_hand_off`, `hand_off_unpaired_rooms`, keepalive loop | `apps/call-service/src/main.rs` |
| Drain | `apps/call-service/src/drain.rs` |
| Tests | `apps/call-service/tests/p2p_signalling.rs`, `p2p::tests`, `drain::tests` |
| Client half | [calls](../frontend/modules/calls.md), `frontend/src/lib/services/CallService.ts` |

## How it works today

### Peer-to-peer mode

- **Seats.** One device per user. The room token's `max_seats` claim fixes the cap (absent is 2, a 1:1
  call); the first `Join` fixes the room's cap, a later token with another cap gets `seats-mismatch`, a
  claim outside `2..=4` (`MAX_MESH_SEATS`) gets `seats-refused`. The user past the cap gets `room-full`
  and the room is untouched (the capacity check runs before any eviction).
- **One group per room.** The token's `group_id` is stored on each seat; a Join naming another group
  than the seated peers' gets `group-mismatch` before any eviction. chat-delivery binds a room id to its
  group at `initiate`, so this is the second lock.
- **One mode per room id.** A Join in the other mode is `mode-mismatch`; a token signing `mode` refuses a
  Join in the other one.
- **A second device of a seated user replaces the first**: the replaced one gets `PeerLeft` with no
  `peer` (record `sibling-evicted`), every other present participant gets one `PeerReady { peer: <user
  id> }` without `resumed`.
- **Roles.** Arrival order under the room's lock: the earlier seat initiates, the newcomer is polite. A
  newcomer is paired with every present seat in one step (`Seats::pair_up`), each end getting one
  `PeerReady { initiator, peer }` per pair. `Seats.paired` remembers pairs by user, so a resume or a
  replacement re-announces exactly the pairs it broke.
- **Routing** (`P2pRoom::relay`, delivered under the room's lock). A frame naming `to` goes to that peer
  only, stamped `from` with the sender's user id; an unknown or away addressee drops it with a line. In a
  two-seat room an unaddressed frame goes to the other party (the 1:1 wire is unchanged); in a mesh it is
  dropped as `unaddressed`, except `MicSuspended`, which is broadcast to every present party.
- **`Joined { others }`.** Every p2p `Joined`, a resume's included, carries the number of seats other
  users hold, away seats counted, logged `[call] p2p joined room= peer= others=`. A client that answered
  a group call reads `others: 0` as a room everyone left.
- **Departures.** A leave, an expired grace or an away seat tells each remaining present party its own
  `PeerLeft { peer }` / `PeerAway { peer }`. The room is removed when its last seat goes
  (`DashMap::remove_if`, the shard lock a racing Join takes).
- **Nothing awaits a queue.** Every frame goes through `p2p::deliver` (`try_send`), so join and leave are
  synchronous; a full or closed queue drops the frame with a `p2p ... DROPPED` warning (and counts
  `ice_out_failed` for a candidate).

### Keepalive, resume and a network blip

The record's FIRST disposition decides what a socket's end does:

- `client-close` (a Close frame, a hangup) or `rate-limited`: the seat is freed and the present partners
  get `PeerLeft` at once.
- `transport-error`, `stream-ended`, `send-failed`, `keepalive-lost` (the network went): the seat stays
  ABSENT for `CALL_P2P_SEAT_GRACE_SEC` (60 s) and present partners get `PeerAway { disposition }`. Frames
  for an away partner are dropped with an info line. At the end of the grace: `[call] p2p seat EXPIRED`
  at warn, the seat is freed, present partners get `PeerLeft`.

**The keepalive is the liveness proof.** A half-open socket accepts writes into the kernel buffer for
minutes, so a Ping goes out every `CALL_KEEPALIVE_MS` (10 s) and ANY frame from the peer resets the
count; `MISSED_PONGS_LIMIT` (2) unanswered pings end the socket `keepalive-lost` (at most 30 s after the
peer's last frame). The loop's `select!` is `biased` (socket read first, then the outbound queue, then
the tick) and the interval is `MissedTickBehavior::Delay`. **Every write the loop makes is bounded by one
keepalive period** (`bounded_write`): a peer that stops reading fills the TCP window, and an unbounded
write would park the loop and its liveness tick. A frame not taken in time ends the socket
`send-failed`, a Ping `keepalive-lost`; both keep the seat. A suspended app does not answer, so an app
the OS froze mid-call ends `keepalive-lost` 20-30 s in.

**Resume.** Every p2p `Joined` carries `resume_token`: a room token minted here with
`CALL_ROOM_SECRET` plus a `seat` claim (the peer id), valid 4 h (`RESUME_TOKEN_TTL_SECS`). A Join with it
takes THAT seat back in place (same user and group only), so roles never change. Both present parties
get `PeerReady { resumed: true }` (keep the peer connection, the initiator restarts ICE); an away partner
gives the resumer `PeerAway`; a partner that hung up gives it `PeerLeft`. A resume that finds no seat
(expired, not this user's, room gone) is `Refused { call-over }` and never creates a room. If the old
socket was not yet seen dying, the resume replaces the live seat, the old record ends `resumed` and the
old socket is closed. `IceRestartRequest` is how the polite side asks the initiator to restart ICE.

A p2p Join whose token fails verification is answered `Refused { token-refused }`.

**The record** of a p2p socket is `[call] session end room= peer= mode=p2p disposition= duration_ms=
paired_ms= ...` ([call-service-record](call-service-record.md)); `paired_ms` replaces `connected_ms`
because ICE runs between the clients and this service cannot see it, and `paired_ms=-` means the other
party never came. Also `[call] p2p paired room= initiator= polite=` and one
`[call] p2p offer|answer relayed` line per SDP (none per candidate).

### The mesh

The cap is signed, not chosen here: chat-delivery signs `max_seats` (4 in audio, 3 in video) into a group
call's room token. There is no media here: each pair of participants is one leg negotiated through the
room, keyed per sender by the clients.

- **No `PeerReady` after a `PeerLeft`.** A pairing is decided under the room's lock and announced after
  it; the announcement re-takes the lock and sends only if both seats are still present
  (`announce_if_present`).
- **A poisoned room lock is a panic**, never read as an empty room.
- **The 1:1 wire is unchanged**: a client older than `peer`, `from` and `others` ignores them.

### A release replaces this service beside the old one

`canari.deploy.replace: overlap` with rotation `frontend:3004` (both compose files, healthcheck
`start_interval: 2s`): the deploy starts the new replica, moves the frontend's `$target_call_service`
list to it once healthy, then sends the old replica SIGTERM ([cicd](../cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to)).

- **The room table is process memory, so a release ends the PAIRED calls it carries.** A socket of a
  paired room on the retiring replica lives until its call ends or Docker's stop timeout (10 s) kills
  it; its client then resumes on the new replica, finds no seat and is answered `call-over`. A paired
  room is not handed over: an SFU room holds live peer connections that cannot move.
- **A room that never paired is handed to the new replica, with the client as carrier.** On SIGTERM
  `hand_off_unpaired_rooms` runs before the listener closes: each such p2p room leaves the table
  (`P2pRoom::hand_off`, `paired_once` false, decided under the room's lock); each PRESENT seat is sent a
  `Joined` whose `resume_token` is a hand-off token (a room token with `handoff: true`, no `seat`, the
  room's `max_seats`, mode `p2p`, `exp` = the seat grace, so accepted for grace plus the default 60 s
  leeway) and its socket is closed, record `handed-off`. `CallService.ts` keeps the token of the last
  `Joined` and resumes with it; the new replica seats it afresh and logs `carried over from a replica
  that left before the room paired`. The hand-off `Joined` states no `others`. A seat whose `Joined`
  cannot be queued is NOT taken out: it stays and its room drains in place. An away seat of an unpaired
  room cannot be told: `nothing can tell it where to go` at warn, its resume is `call-over`.
- **The process leaves only once every handed-off socket was told.** Each told seat is counted in
  `AppState::handing_off` by an RAII `HandOffHold` parked on the seat's ledger and dropped when the
  socket task ends; the drain predicate is `rooms + p2p_rooms + handing_off`.
- **No unpaired room is missed**: a fresh p2p Join holds the read side of `AppState::draining` across
  its seating and reading the flag; the sweep takes the write side to set it, so a room is either seen by
  the sweep or hands itself off on its own Join.
- **The old replica leaves by a proof, not a clock** (`drain.rs`): SIGTERM closes the listener, then the
  process waits until both room tables are empty and no handed-off socket is pending, logging
  `Draining: N room(s) still open` and `Drained: no room is open, exiting`. A replica with a live paired
  call rarely reaches the proof before Docker's 10 s kill (an absent seat waits 60 s); the drain is
  exact for an idle replica and a bound for a busy one.
- **What it does not close**: the window opens at the take-out, a group call answered on the new replica
  inside it reads `others: 0`: the hand-off `Joined` carries `handoff: true` (the client re-joins at once) and the member asks the server whether the call still stands before it ends ([calls](../frontend/modules/calls-group-rings-and-rooms.md#the-relay-states-an-emptied-group-room-and-an-ongoing-call-is-joined)).
- **The emptied room is stated.** Where a GROUP room (cap above 2) is removed (the last `Leave`, or the expiry of its last away seat; never a hand-off) the service POSTs `{CHAT_DELIVERY_URL}/api/internal/calls/<room>/room-empty` (`src/room_end.rs`), signed HS256 with `CALL_ROOM_SECRET` over `{room_id, purpose: "room-empty"}`, and chat-delivery ends every member's ring. One attempt, logged either way; `CHAT_DELIVERY_URL` is set to the mesh on every estate. Pinned by `tests/p2p_signalling.rs`.

## Rules in force

- **Every frame to a peer is a `try_send`** because awaiting room in another peer's bounded queue would
  let a peer that stopped reading freeze this socket task, and awaiting its own queue would deadlock it.
- **The capacity check runs before any eviction** because a refused third user must leave the room
  untouched.
- **The server stamps `from` with the sender's user id, never the client's claim** because a mesh routes
  by it.
- **A socket's end keeps the seat only when the network went** (`transport-error`, `stream-ended`,
  `send-failed`, `keepalive-lost`) because a Wi-Fi blip must not hang up a call and a hangup must.
- **The grace is a resource bound, never a verdict**: a wrong value ends a dead call earlier or later and
  a late resume is answered `call-over`.
- **Liveness is proven by an answer, never by a write succeeding** because a half-open socket accepts
  writes.
- **A hand-off hold exists before the record is closed `handed-off`** because a drain that counted only
  the tables let the process exit with the `Joined` still queued.
- **A hand-off token is checked like every room token** and names the user and group, because a token
  taken to another user must be refused.
- **The mesh and the relay never share a room id** because the mode is signed into the token and
  checked at the Join.

## How to verify

- `cd apps/call-service && cargo test`: `tests/p2p_signalling.rs` starts the real binary on `PORT=0` and
  reads the bound port from `Call service listening on <addr>`; tests include
  `a_mesh_pairs_everyone_routes_by_addressee_and_survives_a_departure`,
  `a_mesh_refuses_the_user_past_its_cap`, `a_seat_count_out_of_range_or_disagreeing_is_refused`,
  `a_write_the_peer_never_takes_ends_at_its_bound`.
- Hand-off: `a_caller_ringing_across_a_release_is_paired_on_the_next_replica`,
  `a_callee_answering_before_the_handed_off_caller_returns_is_paired_with_it`,
  `a_handed_off_mesh_room_keeps_its_cap`, `every_handed_off_socket_is_told_before_the_process_leaves`,
  `a_join_after_the_sweep_hands_its_room_off_at_once`, `a_sigterm_closes_the_listener_and_the_process_leaves_with_its_last_room`.
- Logs after a deploy: `Draining:`, `Drained:`, `carried over from a replica that left before the room paired`.
- The browser scenarios: [the end-to-end call in CI](call-service.md#the-end-to-end-call-in-ci).

## See also

- [call-service](call-service.md), [call-service-record](call-service-record.md)
- [calls module](../frontend/modules/calls.md) (the client half), [group-calls decision](../decisions/group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md)
