## Reading owed - a call still ringing across a release is handed to the next call-service replica (2026-12-06)

target: 1.10.1
reading-bucket: C
reading-also: D
reading-when: next-alpha
reading-fixtures: 2 dev accounts, W1, Mi 9T, fake media, srvlog.mjs
reading-procedure: W1 calls the Mi 9T (or W2) and leaves it ringing; during the dev deploy answer; PASS = the call connects, the retiring replica logs "p2p room(s) that never paired handed to the next replica", "p2p hand-off", "disposition=handed-off", "Drained", the new one "carried over from a replica that left before the room paired" then "p2p paired", the caller console "signalling WebSocket closed" then "signalling resumed on attempt 1".

_2026-12-12: owner rule (a) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): reading 2 (answer between the take-out and the re-join, an instant no hand can hit) is dropped._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built 2026-12-06 (was the P2 "a call still ringing while a release moves call-service fails", found
2026-12-02). At SIGTERM the retiring replica hands every p2p room that never paired to the next one
through its client: a `Joined` carrying a hand-off token, then a closed socket; the client resumes
with that token as after any lost socket, and the new replica seats it afresh, where the callee's
`Join` pairs with it ([call-service](../services/call-service.md#a-release-replaces-this-service-beside-the-old-one-2026-12-02)).
The Rust tests run two replicas in turn over real sockets; none runs `CallService.ts`.

**Closing reading (dev, two bench devices).** Place a 1:1 call from one device and leave it ringing;
cut a pre-release (or re-run dev's deploy) so call-service is replaced while it rings; answer on the
other device after the deploy moved the list. Expected: the call connects. The retiring replica logs
`stop requested: 1 p2p room(s) that never paired handed to the next replica`, `p2p hand-off room=`
and `session end ... disposition=handed-off`, then `Drained`; the new one logs `carried over from a
replica that left before the room paired`, then `p2p paired`. The caller's log shows `signalling
WebSocket closed` then `signalling resumed on attempt 1`.

**Closing reading 2 (dev, the 1:1 straddle).** Same, but answer on the callee BETWEEN the take-out
and the caller's re-join: right after the deploy log shows the call-service list moved, before the
old replica's `stop requested`. Expected: the callee's `Joined` says `others=0` and it waits; the
caller is handed off, re-joins, and the new replica logs `p2p paired` with the CALLEE as initiator
(it arrived first); the call connects.

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Web seat W1 and the Mi 9T (or W2) on dev, two test accounts. W1 places a 1:1 call and leaves it ringing.
2. Re-run dev's deploy (or cut the next alpha) so call-service is replaced, then answer on the Mi 9T.
3. PASS: the call connects; the retiring replica logs `p2p room(s) that never paired handed to the next replica`, `p2p hand-off`, `disposition=handed-off`, `Drained`; the new one logs `carried over from a replica that left before the room paired` then `p2p paired`; the caller's console shows `signalling WebSocket closed` then `signalling resumed on attempt 1`.
4. Repeat answering between the take-out and the re-join. Rider for the media-service gap entry: same deploy, no `Host not found` gap lines, `Draining`/`Drained`, boot `loaded from Postgres`, an upload in flight across the deploy completes.
