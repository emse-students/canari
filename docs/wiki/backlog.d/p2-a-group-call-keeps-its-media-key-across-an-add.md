## P2 - A group call keeps its media key across an add, and an active call can be joined

target: 1.10.2

A member admitted while a group call rings now rings and can join (server `call_ring`, [calls](../frontend/modules/calls.md#a-member-admitted-while-a-group-call-rings-is-rung-by-the-server-2026-12-10)), but two things remain, both found while building it:

- **The media key.** Group call keys are exported once at the epoch the device holds at call setup (`utils/callKeys.ts`, `setupEncryption`) and never re-derived. A late member's leaf starts at the add's epoch, so it derives different keys from a caller who dialled at the epoch before: ring and join work, media does not decrypt. The design owed, needing the deep MLS review: every participant re-derives at the add's epoch when it processes the commit, receivers hold the previous and the current key, a sender switches only after it has processed the commit, the worker gets a key-set update. No key is ever sent in clear and none is derived by hand.
- **An active call.** Only a ringing call is told. Once the window closes the server cannot say who is in a room (call-service holds the seats), and the app has no control to join an ongoing call. Needs the call-service seat query of WP-GC7 and a "join the ongoing call" affordance on the banner.
