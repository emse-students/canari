## P2 - Call presence has no liveness proof: a killed app reads as "in a call" for up to 2 h

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

Found 2026-12-08 chasing the stale "Un autre appareil est deja en appel" toast. `call:user_active:<user>` is a 2 h lease written once at call start and cleared only by the same device's `active:false`; a killed app, a crash or a lost network never clears it, and a call longer than 2 h loses it. The sibling read now refuses a presence whose call has no room binding, but the binding is itself a lease (ring window + 4 h) and the seats live in call-service's memory, so inside that life the clock still stands in for a liveness proof.

Done when: presence is renewed by a heartbeat from the device that is in the call (a short lease that a dead device stops renewing), OR the sibling read asks call-service whether the room still holds the device's seat; and a test kills the claimant without its clear and sees the sibling status fall back to "not active" without waiting for any lease.

See [chat-delivery](../services/chat-delivery.md) (the presence routes).
