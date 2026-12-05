## P2 - a call still ringing while a release moves call-service fails (found 2026-12-02, review of #4372)

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Since call-service is replaced beside the old replica ([call-service](../services/call-service.md#a-release-replaces-this-service-beside-the-old-one-2026-12-02)),
a call whose caller joined the old replica and whose callee joins after the frontend's list moved is
split across two room tables: the caller's resume on the new replica finds no seat and is answered
`call-over`. The window is the ring time of one call, once per release, and a restart used to cost the
same call. What would close it deterministically: the room is found by its id, so either the old
replica hands a not-yet-paired room (one seat, no peer connection in a p2p room) to the new one at
SIGTERM, or the frontend routes a `Join` by room id to the replica that already holds it. The test that
would lift it: two sockets, the second joining after a take-out, paired in one room.
