## P2 - An active group call can be joined

target: 1.10.2

A member admitted while a group call rings now rings and can join (server `call_ring`, [calls](../frontend/modules/calls.md#a-member-admitted-while-a-group-call-rings-is-rung-by-the-server-2026-12-10)), but one thing remains (the media key now follows the epoch, [rollover](../frontend/modules/calls.md#the-call-key-follows-the-groups-epoch-2026-12-10)):

- **An active call.** Only a ringing call is told. Once the window closes the server cannot say who is in a room (call-service holds the seats), and the app has no control to join an ongoing call. Needs the call-service seat query of WP-GC7 and a "join the ongoing call" affordance on the banner.
