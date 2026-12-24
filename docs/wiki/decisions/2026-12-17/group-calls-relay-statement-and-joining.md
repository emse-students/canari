# Group calls: the relay states an emptied room, and a live call is joined (2026-12-17)

Taken by the worker on the backlog entry `group-calls-roster-resume-and-ios-ring`, each reversible.
Charter principle 2 (the essential is never lost: a call never rings for a room nobody holds, a
member never misses a call that is still going) decides them. Mechanism and tests:
[calls](../../frontend/modules/calls-group-rings-and-rooms.md#the-relay-states-an-emptied-group-room-and-an-ongoing-call-is-joined).

1. **The statement authenticates with `CALL_ROOM_SECRET`, not a new secret.** Both services already
   hold it; the bearer carries `purpose: "room-empty"` so a room token is never accepted. Adding
   `INTERNAL_SECRET` to call-service would widen what the WebRTC-facing service holds.
2. **One attempt, no retry, no timer.** A lost statement leaves the rings to their window, exactly the
   behaviour before it existed; it is logged at `error` naming the room. A retry loop would be the
   timer the rules refuse.
3. **A group call is joinable while it lasts, listed as JOINABLE, not OCCUPIED.** The seat query from
   chat-delivery to call-service needs a mesh route for call-service (infrastructure not provable
   here); the relay's `others` count at the join is the proof instead. Revisit if offers of calls that
   already ended prove frequent.
4. **A member answering into an empty room waits when the server still holds the call**, and ends on
   the caller's hangup or the relay's statement. The old behaviour (end at once) remains when the
   server no longer lists the call.
5. **Not built:** the needless VoIP push to a foreground app (the server has no foreground fact: an
   open socket is not an app that rings), and the CallKit Decline for a self-signing launch (native
   iOS, needs a phone). Both stay in the backlog entry with their reason.
