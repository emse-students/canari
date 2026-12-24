# Calls: group call rings, empty rooms and joining an ongoing call

Part of the [calls module](calls.md); the mesh itself is in [group calls, the mesh](calls-group-mesh.md).
Rule of the whole page: **only call-service holds the seats, so only it can say a room is empty, and an end is
always a fact, never a clock.**

## An empty room is a fact (WP-GC6)

- **The room as the relay says it** (`services/callRoomOccupancy.ts`, `CallRoomOccupancy`). call-service's p2p
  `Joined` carries `others`: the seats OTHER users hold at that join, an away seat counted (it may resume). It is
  on every p2p `Joined`, a 1:1 call's included (an older client ignores it); a resume's `Joined` restates it and
  overwrites `statedAtJoin`, which the answer's empty-room check reads once after the first join. The client keeps
  the room from the relay's frames in the socket's own order BEFORE any queued step (`trackRoomSeat`): `Joined`
  seats this device with that count, `PeerReady` / `PeerAway` name a seat, `PeerLeft` frees one; stated seats
  count before their frames name them, so the count never dips below the truth. **Never from the legs**: a leg that
  failed (`failLeg`) while its participant is still seated is not a participant gone (the caller leaving such a room
  would have sent the ring-end that stops every member's ring while a participant sat in the room).
- **An answer into an empty room ends** (`endIfAnsweredIntoEmptyRoom`): a member answering after everyone left is
  told `others: 0`, no `PeerReady` can follow, so the call ends (toast `call_group_already_over`, log `answered
  into an EMPTY room (others=0)`) as an ANSWERED call (no missed record) and its hangup says the room is empty. The
  caller never reads it (its room is empty until someone answers). A relay older than the field states nothing and
  the answer waits for a pairing, logged `the relay states no seat count`.
- **The last hangup says `roomEmpty`** (`CallMsg.room_empty = 12`, `mkCallHangup`): set on a group call's hangup when
  this device holds a seat and the relay names no other. A device that never sat in the room (a decline, a failed
  setup) claims nothing. The same count decides the ring-end: none is sent while another user holds a seat.
- **A ringing member stops on two facts only** (`groupHangupStopsRing`, `onGroupHangup`): the CALLER's unanswered end,
  or a `roomEmpty` hangup, then it writes its own missed record (`missIncomingGroupCall`, shared with the ring window
  closing). One member's decline or departure stops nothing. A build older than the field rings out its window.
- **An AWAY seat keeps the room non-empty**: no `roomEmpty` is claimed and the ring runs to its timer (if that seat
  then expires, the rung members ring out their window).
- Pinned by `CallService.p2p.test.ts` (empty-room answer, a room still held, the older relay, the caller's own empty
  room, the failed leg holding the room, the ring stopping on the last hangup and not the first),
  `callRoomOccupancy.test.ts`, `codec.call.test.ts` (`a group hangup that empties the room`), and on the relay
  `a_mesh_joined_counts_the_other_seats_away_included_and_an_emptied_room_says_zero`,
  `the_raw_one_to_one_wire_carries_exactly_the_known_fields`.

## An emptied room ends every ring (WP-GC7)

Ring-end reasons are `'cancelled' | 'answered' | 'ended' | 'room-empty'` (`RingEndReason`, `calls.service.ts`). A
non-caller's `ring-end` stops only its own devices. The caller's `room-empty` ends every member's ring and marks it
ended, as any caller's ring-end does; a 1:1's reaches both sides.

**A participant's `room-empty` stops only the sender's own devices and marks nothing** (lead, reversible; principle
2, the essential is never lost): it is the sender's view of a mesh, never a fact about the room (a member whose
links all failed sees nobody in a call live for everyone else). Broadcasting `call_ring_end` on that word would stop
C's CallKit or full-screen ring while the call is live, and writing `ring_ended` would refuse every later
`room-token` (410). Logged `reason=room-empty by a member of a group call - their own devices only`; the other
members' rings end with the answer window (`answer_by`, 60 s, `liveRingDeadline`). A per-call token mark gating the
broadcast was rejected: a mark proves a way in, not an empty room.

The client sends the ring-end reason `room-empty` exactly when its hangup says `roomEmpty` and the call had been
answered (`CallService.endCall`); an unanswered cancel stays `cancelled`. Pinned by `calls.service.spec.ts` (`an
emptied room ends every ring (WP-GC7)`) and `CallService.p2p.test.ts`.

## The relay states an emptied group room, and an ongoing call is joined

**1. The last departure is stated by the relay.**
- call-service (`room_end.rs`, `state_group_room_empty` in `main.rs`): where a p2p GROUP room is REMOVED (the last
  `Leave`, `p2p_leave`, or the expiry of the last away seat, `p2p_expire`) it POSTs
  `{CHAT_DELIVERY_URL}/api/internal/calls/<room>/room-empty`, once, no retry, no timer. A hand-off removes a room
  and states nothing; a 1:1 room (cap 2) states nothing. Authenticated by `CALL_ROOM_SECRET`: an HS256 bearer over
  `{room_id, purpose: "room-empty", exp}` (60 s), which a room token (no `purpose`) is never accepted as.
  `CHAT_DELIVERY_URL` is `http://mesh:3010` on both estates
  ([mesh](../../cicd.md#service-to-service-calls-go-through-the-mesh)); unset, the boot says so and nothing is
  stated. A refused or failed statement is a `warn`/`error` naming the room: the rings then run to their window.
- chat-delivery (`CallsController.roomEmpty`, `CallsService.onRoomEmptyStated`): for a room bound to a GROUP call it
  marks the ring ended (`SET ... NX`, so a replay or the caller's own earlier ring-end fans out nothing twice) and
  sends `call_ring_end` (`reason: room-empty`) to every device of every admitted member: the data push that stops
  CallKit and the Android full-screen ring, and a realtime control frame (`signalRingEnd`) for the in-app overlay.
  A 1:1 room or an unknown binding ends nothing and says so.
- Apps: the control frame reaches `onCallRing`'s callback as `{ ended: true, callId, reason }`
  (`BaseMlsService.routeCallRingEnd`, both dispatchers), then `CallService.endRingFromServer`: a GROUP ring still
  sounding for that call stops and this device writes its missed record; a call this device holds is untouched. A
  missed record cannot be written twice (the final writers refuse a call id in `endedCallIds`). Older builds
  (1.8.6 to 1.11.1): the push is the existing `call_ring_end` (native rings stop on any build); the control frame
  reaches an old bundle with no branch and logs one `frame type "call_ring_end" reached no handler` warning.
- Pinned by `p2p_signalling.rs` (`the_last_leave_of_a_group_room_is_stated_and_an_occupied_room_states_nothing`,
  `a_one_to_one_room_states_nothing_and_an_expired_last_seat_states_its_group_room`, a stub receiver standing for
  chat-delivery), `room_end.rs`, `calls.service.spec.ts` (`the relay's statement that the room is empty`),
  `calls.controller.room-empty.spec.ts`, `callRingFrame.test.ts`, `CallService.p2p.test.ts`.
- **During a deploy overlap a room can be split across two replicas**: the lone replica would state emptiness for the
  shared room id while the other half is alive. call-service holds no fact that tells this from a true emptiness (the
  replicas share nothing, by design), so it is NOT refused; cost: a premature end of the rings of a live call,
  bounded to the overlap window. Accepted.

**2. An ongoing group call can be joined.**
- **Server**: a GROUP room is joinable while it LASTS, not while its ring window lasts (`requestRoomToken` skips the
  window check for a MESH group room). What ends a call is a fact: the caller's ring-end or the relay's statement,
  both writing the `ring_ended` mark that `room-token` refuses (410) and the list hides. **THE MARK LIVES AS LONG AS
  THE BINDING** (`writeEndedMark`: `PX` = the binding's remaining TTL, about 4 h, never the 60 s window: a 60 s mark
  let a finished call be listed and tokened again at T+61 s). Keyed by the room's own uuid, written `NX` (the first
  cause wins): a replay can only repeat the end of THAT room, never revive it nor end another; a binding already
  gone needs no mark. **Relayed rooms (`sfu`, `cloudflare`) are neither listed nor joined past their ring window**
  (they never state their emptiness). `GET /api/calls/ongoing?groupId=` (`ongoingGroupCall`) lists the
  conversation's one live group room whose ring has not ended and whose join this member would not be refused.
- **Decision (reversible)**: the list says JOINABLE, not OCCUPIED (a seat query needs chat-delivery to reach
  call-service, which has no mesh route for it). The relay's own `others` count at the join is the proof: a room
  found empty is ended at once (`endIfAnsweredIntoEmptyRoom`). Cost: a call that emptied with the statement lost is
  offered once more and ends on the first join; a seat query is the follow-up if that is noisy.
- **Client**: `OngoingCallBar` in the chat chrome under the header (group conversations on a build that can place a
  group call), asked when the conversation opens and when this device's own call state changes, never on a clock;
  joins through `CallService.joinOngoingGroupCall`, the same tail as an answer from the system ring
  (`joinFromFacts`).
- Pinned by a Redis fake honouring TTLs on a controlled clock (`an ended call stays refused and unlisted far past
  the 60 s`).

**3. A group call answered while its handed-off caller is away no longer ends as an empty room.** call-service
marks the `Joined` of a HAND-OFF `handoff: true` (absent otherwise); the client resumes AT ONCE after one (first rung
0 ms). That narrows the window without closing it (the answering member is still told `others: 0`), so the
answered-into-empty check asks the server whether the call is still joinable: an emptied room is marked over, one that
is not is the caller's still and the member WAITS for the pairing (`waitsForCaller`), ending on the caller's hangup or
the relay's statement, never waiting past a participant arriving. Left, named: a call whose statement was lost and
whose caller hung up before the answer is waited in alone until the user hangs up (the statement failure is logged at
error); the screen says so (`CallService.waitingForCaller`, `call_waiting_for_caller`).

## A member admitted while a group call rings is rung by the server

A group `group_call` invite is sealed at the epoch BEFORE an add, so a member admitted while the call rings can never
read it, and a web seat rings ONLY from that invite. The server rings that member: the admission is the event, never a
poll.

1. `CallsService.prepareRing` opens a GROUP room's answer window and writes `call:group:<groupId>:live` = the room id
   (living as long as the binding) BEFORE it reads the roster. Each such ring takes a HOLD on the window (a counter
   written with the live key in one atomic script); a ring refused afterwards releases its hold, and only the last
   release closes the window and the key, so a refusal never strips a concurrent retry. An add committing after the
   write finds the key, one committing before is in the roster read: no admission falls between. A second group call
   in the conversation takes the key over. The `told` and `rung` ledgers get their expiry in the same transaction; a
   device the signal reached nobody for is NOT marked told (a replay tries it again).
2. The accepted commit that admitted devices (`MessagingService.validateCommit`, after the lock is released, started
   and never awaited like `announceAdmitted`) calls `CallsService.onMembersAdmitted`.
3. It does nothing when there is no live group room, the ring ended, the window closed, or calls are closed
   (`assertCallsOpen`). It leaves out the caller, the committer, a member in a block with another member, a member
   outside the review cohort, and one who refused calls here (`membersWhoTakeCalls`).
4. Each admitted device is sent a `call_ring` control frame over the gateway's generic control path
   (`utils/control-frame.ts`): `{type, groupId, callId, callerId, hasVideo, ringTimeoutMs}` (ids and flags, the window
   left, NO MLS content and no key), once per device (`call:room:<id>:told`). Zero gateway subscribers is a WARN and
   nothing else (no third path).
5. Each admitted person is also pushed (FCM / VoIP) at most once (`call:room:<id>:rung`): `fanOutRing` records everyone
   it pushed and the admission pushes a person only when its `SADD` answered 1; a replayed admission signals and pushes
   nobody.

Client: `BaseMlsService.routeCallRing` (one copy behind both dispatchers) validates the frame and calls
`CallService.ringFromServer`, which hands it to `handleCallSignal` as the group invite it stands for (so the kill switch,
the permission, a block, a busy device and an ended call are decided in ONE place), after dropping a call this device
already holds. Answering waits for the call's group to be current (`awaitCallGroup`), so a pending member can answer
before its Welcome is processed. The media key follows the group's epoch
([rollover](calls-group-key-rollover.md)). Only a RINGING call is told.

Pinned by `calls.service.spec.ts` (`a member admitted while the call rings learns of it`: rung once with ids only,
idempotent on replay, nobody without a live call or after `ring-end`, no second push for one the ring reached, the
caller and a blocked member left out, a WARN with no gateway, nothing while calls are closed), `callRingFrame.test.ts`,
`CallService.serverRing.test.ts`. Owed: the peer dials 0 ms after A's add dialog closes, 16 runs, C rings 16/16.
