## P2 - group calls: what is left after the mesh client half and the SFU leg module

target: 1.10.3

_2026-12-14: the mesh readings of item (1) - 3-way audio, 3-way video and the caps - are read PASS on dev ([readings](../device-verification.md#the-group-call-mesh-readings-of-2026-12-14-on-dev)); what is left here is the SFU part (the list below)._

_2026-12-10: back on `1.10.1`: its 3-way bench reading gates `group_calls_mode` (lead, owner: a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-08 (later): `CallService` joins a `cloudflare` room ([calls](../frontend/modules/calls.md#callservice-joins-the-cloudflare-relay-wp-gc4-client-2026-12-08)): step 1 below is wired for that flavour only and NOT done (no `syncRoster` caller, see the item); the SFU flavour, a mid-call camera and the video ladder on a relay call remain._

_2026-12-08: the Cloudflare leg module and its HTTP client are built ([calls](../frontend/modules/calls.md#the-cloudflare-leg-of-the-app-wp-gc4-client-cloudflare-flavour-2026-12-08)); the list below is what remains before `call_relay = cloudflare` can be read on dev._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

The design and what was built are in [the decision record](../decisions/group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md) (WP-GC2 to WP-GC5). Left: (1) the bench readings of the mesh client, 3-way audio and 3-way video on the Mi 9T and the iPhone 12, WebKit's receiver transforms per peer, CPU and fps with two receivers; (2) the SFU leg's `CallService` wiring (WP-GC4 client, `services/callSfuLeg.ts`) once WP-GC6 merges, then `groupCallVersion` 3 (`GROUP_CALL_SFU_VERSION`; 2 is the mesh with epoch-keyed media), the scheduled probe through the proxy, a five-way call on dev with `call_relay = cloudflare`, and a reading under joins faster than a round trip; (3) WP-GC5, the mesh-to-SFU switch on the participant past the cap, with a rig row that FAILS when a frame crosses the SFU leg outside a transform; (4) open point 4, read against the B7 meter once WP-GC2 runs on the bench.

**Before `call_relay = cloudflare` can be read on dev (2026-12-08), in order:**

1. **The `CallService` wiring - the `cloudflare` flavour is wired but NOT DONE (corrected 2026-12-08, review of the wiring PR).** `CallService` joins the room, shows the tiles and gives the seat back at hang-up, but nothing calls `syncRoster()` yet: the occupancy (`others`) is set at join only. So a hang-up after others joined carries a stale `others` and states `roomEmpty: true` wrongly (a caller alone at join, then two answer: the caller's hang-up ends the call for everyone), and a late joiner is never pulled by those already seated. **`groupCallVersion` 3 and `group_calls_mode=cloudflare` must NOT be flipped until the roster announcement (item 2) lands.** Left in this item: the `sfu` flavour (a socket, entangled with the resume machinery), a camera turned on mid-call, the video-quality ladder on a relay call, and **the missing "reconnecting" state and ICE restart for relay calls** (`updateReconnecting` reads only `legs`, so a relay call that loses its path shows no reconnecting state and never restarts ICE). Done in the wiring: a hang-up that races the seat claim releases the late session id (`CallCloudflareLeg.leave` awaits the claim in flight). Original text: at setup `roomTokenMode` picks `CallSfuLeg` (`sfu`) or `CallCloudflareLeg` (`cloudflare`, with `createCallCloudflareApi(roomId, roomToken)`); the hooks become per-call (`attachReceiverTransform` takes the peer, today it reads a `CallLeg`), `onJoined(others)` feeds WP-GC6's empty-room rule, tiles come from `onRemoteTrack`/`onRemoteTrackGone`, hangup calls `CallCloudflareLeg.leave()` and states `roomEmpty` from its `others`, the `GROUP_CALL_ROOM_FULL` and `GROUP_CALL_RELAY_UNAVAILABLE` refusals are worded.
2. **The announcement** the proxy does not send: a participant that pushed tells the room (over the conversation's own channel, a new signal type) so the others call `syncRoster()`; a join also syncs. No timer.
3a. **Deploy-order gate (mesh version 2):** `group_calls_mode` opens only after the server carrying mesh version 2 is deployed on that estate (an old server reads a v2 client as SFU v2 and would sign it a relay token); check `SELECT "groupCallVersion", count(*) FROM push_token GROUP BY 1;` first ([calls](../frontend/modules/calls.md)).
3. **`groupCallVersion` 3** (the SFU version, `GROUP_CALL_SFU_VERSION`; the client's `GROUP_CALL_VERSION` is the mesh's 2), only once 1 and 2 pass their tests: the server then rings and relays for this build.
4. **The scheduled SFU probe through the proxy** (not built): `tools/sfu-e2ee-probe` talks straight to Cloudflare with the app secret; a second mode must sign in as a caller, bind a room and run session/tracks/roster/leave against chat-delivery on dev.
5. **A dev reading** that a pull's answer lists tracks in request order, and what Cloudflare answers for a long-closed session (the proxy's liveness WARN).
6. **The bench**: a five-way call on dev with `call_relay = cloudflare`, then the joins-faster-than-a-round-trip reading.
