## P2 - a group call answered into an empty room, and a ring that outlives an outcome-less end

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

_2026-12-02: BUILT, behind `group_calls_mode`; only the readings are owed._ Both holes are closed by
facts the relay states, no timer ([calls, WP-GC6](../frontend/modules/calls.md#an-empty-room-is-a-fact-wp-gc6-2026-11-16)):

1. **An answer into an empty room ends.** call-service's `Joined` states `others` (the seats other
   users hold, an away seat counted); a client that ANSWERED and is told `others: 0` ends the call
   (toast, no missed record). A relay older than the field says nothing and the call waits, logged.
2. **A ring no longer outlives an outcome-less end.** The hangup of the device that leaves the room
   empty carries `roomEmpty`, read from the relay's frames and not the legs; a member still ringing
   in the app stops on it and writes its missed record. The system ring (CallKit, the Android
   full-screen ring) of a member whose app is not running is stopped by the server's `room-empty`
   ring-end (WP-GC7, server half #3705), which the client now sends exactly when its hangup says
   `roomEmpty`; the server lets only the CALLER's reach every member
   ([why](../frontend/modules/calls.md#an-emptied-room-ends-every-ring-wp-gc7-server-half-2026-11-16)).

**Owed, dev, `group_calls_mode = mesh`, the Mi 9T and the iPhone 12:** (a) A calls B and C, B
answers, A and B hang up: C's in-app ring stops at the SECOND hangup (`the last participant left the
room, the ring stops here`) and C's conversation shows a missed call; (b) C taps "Rejoindre" on a
call everyone left: the toast `call_group_already_over` and `answered into an EMPTY room
(others=0)`; (c) with C's app killed, C's lock-screen ring stops when the caller, last in the room,
hangs up, and runs to the end of its window when a participant hangs up last. Delete this entry once
(a)-(c) are read.
