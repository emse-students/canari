## P3 - a group call answered while its handed-off caller is away ends as an empty room (found 2026-12-06)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

When a release hands a ringing group call to the next call-service replica, the window opens at the
TAKE-OUT: the deploy moves the list to the new replica, reads the old one quiet, then sends it
SIGTERM, and the caller re-joins on its first resume rung, 1 s after its socket is closed - a few
seconds per release
([call-service](../services/call-service.md#a-release-replaces-this-service-beside-the-old-one-2026-12-02)).
A member who answers on the new replica inside that window is told `others: 0` and
`endIfAnsweredIntoEmptyRoom` (`CallService.ts`) ends the call as answered into an empty room. A 1:1
call is unaffected: its callee waits for `PeerReady`. What would close it: the client resumes AT ONCE
when the server closed a socket right after a `Joined` that carried a hand-off (a flag on that
`Joined`), instead of on the 1 s rung, which shortens the window to the take-out-to-SIGTERM gap;
closing it whole needs the answered-into-empty check to wait out a caller whose room is being
handed off - a frontend change in `CallService.ts` (#4470, which owned that file, has merged).
The test that would lift it: a `CallService.p2p` case where a hand-off `Joined` then a Close re-join
with no delay.
