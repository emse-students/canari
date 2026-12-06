## P3 - a group call answered in the second its handed-off caller is away ends as an empty room (found 2026-12-06)

target: 1.9.2

When a release hands a ringing group call to the next call-service replica, the caller re-joins on
its first resume rung, 1 s after its socket is closed
([call-service](../services/call-service.md#a-release-replaces-this-service-beside-the-old-one-2026-12-02)).
A member who answers on the new replica inside that second is told `others: 0` and
`endIfAnsweredIntoEmptyRoom` (`CallService.ts`) ends the call as answered into an empty room. A 1:1
call is unaffected: its callee waits for `PeerReady`. What would close it: the client resumes AT ONCE
when the server closed a socket right after a `Joined` that carried a hand-off (a flag on that
`Joined`), instead of on the 1 s rung - a frontend change, held while #4470 owns `CallService.ts`.
The test that would lift it: a `CallService.p2p` case where a hand-off `Joined` then a Close re-join
with no delay.
