## Reading owed - group call ring outlives a non-caller's last hangup (killed app)

target: 1.10.3
reading-bucket: D
reading-when: now
reading-fixtures: dev with `group_calls_mode = mesh`, three test accounts A, B, C on the Mi 9T, the iPhone 12 and a third device or the harness
reading-procedure: kill C's app (no process); A calls B and C; B answers; A hangs up FIRST, then B hangs up LAST. PASS = C's lock-screen ring (CallKit or the Android full-screen ring) is NOT stopped by B's hangup and runs to the end of its window (only the CALLER's hangup may send `room-empty`); then repeat with A (the caller) hanging up LAST: C's ring stops at that hangup. Record both timings and the server ring-end log lines.

Second half of the empty-room reading (c) of [the 2026-12-14 group-call mesh readings](../device-verification.md#the-group-call-mesh-readings-of-2026-12-14-on-dev): the first half (the ring stops when the caller, last in the room, hangs up) PASSED; this half was NOT read. The rule: the server lets only the CALLER's hangup reach every member as `room-empty` ([calls](../frontend/modules/calls.md#an-emptied-room-ends-every-ring-wp-gc7-server-half-2026-11-16)). Delete this entry when read.
