## P2 - Reading owed - After a 30-55 s ring, does the caller still send ICE candidates? Read on the bench phones, fixed if not

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: web seat `launch.mjs start w2 --fake-media --launch`, Mi 9T, iPhone 12
reading-procedure: Each phone as callee then caller toward the seat: ring 30 s then answer, repeat at 55 s, export both logs; PASS = on both ends [CALL_REPORT] phase=end has cands_out with at least one h and one s or r, callee cands_in equals caller cands_out, call connects. FAIL = cands_out h0/s0/r0 with network up (then a fix is owed).

_2026-12-12: Mi 9T half counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md), [verdicts](../device-readings-1-10-1-mi9t-last.md): four timed calls (30 s and 55 s, each way) with both ends' [CALL_REPORT] exports are more than 15 minutes of fixtures, and the release build writes no log line to logcat. Left: the iPhone half._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

A 1:1 call answered from the native ring never connected (Android `1.7.2`, 2026-11-22): the
caller sent its offer and then no ICE candidate at all, and its signalling socket reset 7.7 s later.
A network that went away explains both; a peer connection pre-warmed during the ring
(`iceCandidatePoolSize`, `CallLeg.awaitingPeer`) that has nothing left to trickle after a LONG ring
is not excluded. Built: `cands_in=` / `cands_out=` in `[CALL_REPORT]`, the first local and remote
candidate of each type, and the relay's `PeerAway.disposition`
([calls](../frontend/modules/calls.md#a-call-that-never-connected-is-said-and-written-so-2026-11-22)).

The reading that decides it: on the Mi 9T and the iPhone 12, each way, a voice call left ringing 30 s
and then 55 s before it is answered. PASS when both ends' `[CALL_REPORT] phase=end` read
`cands_out` with at least one `h` and one `s` or `r`, the callee's `cands_in` equals the caller's
`cands_out`, and the call connects. A caller reading `cands_out=h0/s0/r0` after a long ring with its
network up is the defect, and its fix belongs in how the ring's peer connection is adopted.

**Blocked on the bench, not a defect (iPhone 12, `1.8.3-alpha.1`, 2026-11-27).** A web seat's audio call never rang the phone: dev's delivery log shows `initiate` and the ICE servers for both attempts, then NO `ringGroup`, no MLS invite and no call-service socket until the caller's `ring-end reason=cancelled` - the caller stopped at its microphone, which comes before the ring by design ([calls](../frontend/modules/calls.md)). The seat's profile holds no microphone grant for dev and a seat started without `--fake-media` waits on the prompt for ever (reproduced: `getUserMedia` still pending after 8 s on a fresh profile); the harness already says so ([README](../../../tools/cross-client-harness/README.md), "A web-seat DIAL must be started with `--launch`"). Retake with the seat started `--fake-media`.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Start the web seat with `--fake-media` and `--launch` (the harness README's rule for a web-seat dial); build: the latest pre-release on dev, installed on the Mi 9T and the iPhone 12.
2. Mi 9T as callee: the seat dials it, nobody answers for 30 s, then the native ring is answered; repeat with 55 s. Then the same two ring lengths with the iPhone 12 as callee, and each phone as caller towards the seat.
3. Export both ends' logs and read `[CALL_REPORT] phase=end` for each call: `cands_out` with at least one `h` and one `s` or `r`, the callee's `cands_in` equal to the caller's `cands_out`, the call connected.
4. PASS: all of that on both ring lengths, both phones. FAIL: a caller reading `cands_out=h0/s0/r0` with its network up after a long ring; the fix then belongs in how the ring's peer connection is adopted.
