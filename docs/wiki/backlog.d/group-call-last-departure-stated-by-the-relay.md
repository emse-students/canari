## P2 - a group call's last departure is stated by the relay, to the apps and the native rings

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Two gaps left by [WP-GC6/GC7](../frontend/modules/calls.md#an-empty-room-is-a-fact-wp-gc6-2026-11-16),
both rings that run to their 60 s window because only a client's view of the room is available:

1. **Two last participants hanging up at the same instant** each read the other as seated, so
   neither hangup says `roomEmpty`. A race that heals only on a timer is a defect. The fact is the
   relay's: call-service sees the true occupancy at the last `Leave`, and should state the empty room
   (to chat-delivery, which owns the ring state), not leave it to two clients' counts.
2. **A killed app's native ring (CallKit, Android full-screen) of a member** is stopped only by the
   caller's ring-end; a participant's `room-empty` stops its own devices (`endRing`). If stopping
   those on the last participant's departure is wanted, the same relay fact is the authority
   (an authoritative room-empty, the lift named in the WP-GC7 section), tested by: an occupied room
   reaches no other member, an emptied one reaches all.

Needs a call-service to chat-delivery signal; not a client change. Native ring paths are unchanged
until it lands.
