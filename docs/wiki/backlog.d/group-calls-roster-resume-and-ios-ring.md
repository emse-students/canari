## P2 - Group calls: roster, resume, SFU and the iOS ring

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - a group call's last departure is stated by the relay, to the apps and the native rings


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Two gaps left by [WP-GC6/GC7](../frontend/modules/calls.md#an-empty-room-is-a-fact-wp-gc6-2026-11-16),
both rings that run to their 60 s window because only a client's view of the room is available:

1. **Two last participants hanging up at the same instant** each read the other as seated, so
   neither hangup says `roomEmpty`. A race that heals only on a timer is a defect. The fact is the
   relay's: call-service sees the true occupancy at the last `Leave`, and should state the empty room
   (to chat-delivery, which owns the ring state), not leave it to two clients' counts.
2. **A killed app's native ring (CallKit, Android full-screen) of a member** is stopped only by the
   caller's ring-end; a participant's `room-empty` stops its own devices (`endRing`). If stopping
   those on the last participant's departure is wanted, the same relay fact is the authority
   (an authoritative room-empty, the lift named in the WP-GC7 section), tested by: an occupied room
   reaches no other member, an emptied one reaches all.

Needs a call-service to chat-delivery signal; not a client change. Native ring paths are unchanged
until it lands.

### P2 - a callee whose app is in the foreground with a dead chat socket rings nowhere


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Read from the owner's call log of 2026-11-29 (server side). When the callee's app is in the
foreground, its page claims the ring and the native ring stands back (`foregroundPageRings()` in
`CanariFirebaseMessagingService.kt`, `pageGatewaySocket.ts`). If that page's chat socket is dead or
reconnecting during the ring, the invite is answered `TRANSPORT_SKIPPED_OFFLINE`
(`messaging.service.ts`) and no surface rings: not the page (no socket), not the native ring (it stood
back). Same class as the PIN-gate case in [calls](../frontend/modules/calls.md): a claim made by the
page must be backed by a live socket, or the native ring must not stand back.

**What closes it:** first a reproduction - the peer's exported log of that call, or the bench (the Mi
9T toggled to airplane mode and back during a ring, app in the foreground); then the claim is tied to
the socket's state (the page claims only while its socket is open and releases the claim on a close),
with a test that a ring arriving while the claiming socket is down rings natively.

### P2 - A CallKit Decline is still refused for a user whose launch signs in by itself (review of #2782, 2026-10-31)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

#2782 stops the heartbeat holding the foreground guard at the PIN gate. A launch that signs in
WITHOUT the PIN still loads a manager in the background, and that page holds the guard, correctly:
biometrics with no prompt due (`ChatBackgroundService.svelte`, `biometricLogin(..., { unattended:
!promptDue })`), or "stay signed in" on a hardware-held key (`sessionAuth.ts`, `[PIN] Stay signed in on
a hardware-held key`). Its Decline is then refused (`encryptQueuedMessages: ok=false (... foreground
active ...)`) and the caller rings out. The fix is to send the decline THROUGH the page's loaded
manager when one exists, not a second background writer. Named in
[calls](../frontend/modules/calls.md#the-iphones-answer-never-joined-and-its-decline-never-left-152-alpha2-2026-10-31).

**Agent brief (batch 18, 2026-11-12; native iOS, Opus).** Still open: the CallKit End handler
(`performEndCallAction`, `canari_push.mm`) always sends through `CanariSendCallDecline`, the background
writer, and the guard a loaded manager holds refuses it. Goal: when the page holds a loaded manager,
the decline is sent BY THE PAGE (the in-app Decline's hangup, `CallService`), and the background
writer is used only when no manager is loaded - a fact the native side already has (the guard), never
learned from the refusal. Start: `canari_push.mm` (`CanariSendCallDecline`, the End handler, the
held-answer handover `CanariTellPageOfPendingCallAccept` for the shape of a page hand-off),
`ios_ffi.rs` (the hangup builder), `concurrency.rs` (the foreground guard), and the page's ring
handling in `CallService.ts`. Proof: a Rust or page test that a decline with a loaded manager goes
through the page and one with none goes native; one iPhone 12 reading with biometrics and one with
"stay signed in" (the caller's ring ends at once, `declined` on its record). Not before the Answer
path's own limitation (a page mounting between Answer and activation) is re-read: one hand-off
mechanism for both.

### P2 - An active group call can be joined


A member admitted while a group call rings now rings and can join (server `call_ring`, [calls](../frontend/modules/calls.md#a-member-admitted-while-a-group-call-rings-is-rung-by-the-server-2026-12-10)), but one thing remains (the media key now follows the epoch, [rollover](../frontend/modules/calls.md#the-call-key-follows-the-groups-epoch-2026-12-10)):

- **An active call.** Only a ringing call is told. Once the window closes the server cannot say who is in a room (call-service holds the seats), and the app has no control to join an ongoing call. Needs the call-service seat query of WP-GC7 and a "join the ongoing call" affordance on the banner.

### P2 - group calls: what is left after the mesh client half and the SFU leg module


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

### P3 - a group call answered while its handed-off caller is away ends as an empty room (found 2026-12-06)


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

### P3 - iOS: a foreground ring flashes the CallKit banner over the in-app ring, because the server still sends the VoIP push


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Seen 2026-11-15 on the iPhone 12** (TestFlight `1.6.12-alpha.2`, dev, Canari open in front past its
PIN, Canari Test Delta calling from a web seat). The in-app ring filled the screen. A CallKit banner
"Canari Audio... / Canari Test Delta" with its Decline/Answer buttons was drawn over it for about three
seconds, then went away. The syslog names the path. It is NOT the web's local notification, which is
deferred while the page is visible ([calls](../frontend/modules/calls.md#the-bar-is-never-under-a-layer-call-bar-covered-2026-10-19)):

- `[CanariCallKit] call=... voip push with the page holding the socket - the in-app overlay rings; reported and ended`
- `reported call=... (voip, -1794712884117 ms left)`, then `call ... ended (reason=2)` 0.3 s later

**The cause is the server's ring push reaching a device whose socket is live and in the foreground.**
iOS requires every VoIP push to be reported to CallKit, so the app reports the call and ends it at
once, and the banner flashes. The fix belongs where the push is chosen: do not send the VoIP push to
a device that holds a live, foreground call socket (the socket ring already reaches it). Alternatively,
carry the fact that the device is in the foreground to the server. Pin it in the ring-dispatch spec.
The client's `ms left` figure (a deadline read as 0) is noise to fix in the same change.

### P3 - the SFU runs SIX webrtc majors it has never placed a call on (2026-08-27; re-read 2026-11-11: video through the SFU is what is left)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

Production calls do not touch the SFU: 1:1 audio and video run peer to peer with Cloudflare TURN
(`calls_mode` reads `audio_video` since `1.5.2`), and the School drops the outbound UDP the SFU needs,
so the SFU path cannot connect from production at all
([calls](../frontend/modules/calls.md#the-sfu-runs-six-webrtc-majors-it-has-never-placed-a-call-on-2026-08-27)).
The SFU is kept for the day the School opens UDP to it (D2,
[group calls](../decisions/group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md)), and that day is when
this entry becomes P1.

**Done (D3, #2878, 2026-11-01):** `test-call-service-e2e` places an encrypted AUDIO call through the
SFU on every change that touches it - the binary, a throwaway coturn, two headless Chromes running
the app's own E2E worker, relay-only on both legs, renegotiation included; it passes on webrtc-rs
0.17 ([call-service](../services/call-service.md#the-end-to-end-call-in-ci)).

**Left:** VIDEO through the SFU in the same harness - the PLI relay and the VP8 clear header, the two
SFU paths no run has crossed. The 0.20 port stays a separate decision, and this call is what it
would have to pass.

**The webrtc 0.21 port exists and must be redone (2026-11-14).** PR #2619, branch `deps/webrtc-0.21`
(kept; green on 2026-11-13, closed unmerged), moved `apps/call-service` from `webrtc` 0.17 to 0.21. It
conflicts in `src/main.rs` since #3497 rewrote the SFU for group calls, so it is a port to redo on
top of that SFU, not a rebase. What it carried: 0.21 is a sans-I/O rewrite, so the media plane is
ported, not bumped.

- One `PeerConnectionEventHandler` trait object per peer (`SfuPeerHandler`) instead of closures; track
  publishing spawned off the driver task; end of gathering is a state, still sent as the
  empty-candidate marker.
- A local track binds to ONE connection and refuses a packet whose SSRC, payload type or extension ids
  are not its leg's: new `src/forward.rs`, one local track per subscriber fed from a `broadcast` of the
  publisher's RTP, rewritten to the leg's SSRC, payload type and negotiated extensions.
- Inbound RTCP no longer reaches the application: `RtcpForwarderInterceptor` marks PLI/FIR so a
  subscriber's keyframe request still reaches the publisher.
- `with_udp_addrs(["0.0.0.0:0"])`; TURN stays UDP only (0.21 skips TCP/TLS URLs), so the School's
  no-outbound-UDP blocker is unchanged.
- `tests/relay_path.rs` rewritten for the new client API, the TURN server being the `turn` 0.17 crate
  as a dev-dependency (0.21 has only a client); a second test links `forward.rs` and runs publisher,
  SFU, viewer over relay-only peers.
- The `time` pin removed (rcgen 0.14.10); `RUSTSEC-2026-0387` loses its reachable DTLS edge.
- Gates were green: fmt, clippy `-D warnings`, `cargo test`, `cargo audit`.

Never verified: a Tier A call on the Mi 9T and the iPhone (a browser's SDP, renegotiation with several
tracks, header-extension ids differing between legs, H264 fmtp matching, Cloudflare TURN as production
configures it); header extensions are kept only when the leg negotiated the same id, and nothing proves
a real browser's ids name the same extension on both legs.

**The port's review leftovers** (its own entry, never merged), each to re-check against the group-call
SFU: a dead track is never removed from `Room.tracks`, so a later joiner is subscribed to a publisher
that left; a Join racing `publish_track` can subscribe the same peer twice to one track (the peer is
inserted in `room.peers` before it takes the `tracks` lock); gathering is IPv4 only, an IPv6-only path
is untested.

### P3 - One call-resume edge left (F7), bounded and not built (2026-10-20)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

- **F7 - a resume whose `Joined` and `PeerReady { resumed }` straddle an ICE `failed` charges TWO restart units.** ICE `failed` between the two frames restarts on the OLD pairing (offer charged, then lost when `PeerReady` opens a new pairing), and the resume restarts again. Bounded (the budget still ends it) and refunded on packet evidence once audio flows; the cost is one unit of three. Fix: defer an ICE-triggered restart while a resume is joined but not yet paired.

_2026-12-13: F6 (the polite side's pending offer) is built: rolled back on the resume, with a test._

Mechanism: [calls](../frontend/modules/calls.md#what-the-131-alpha2-bench-reading-found-2026-10-19-and-the-fix). Delete this entry with F7's fix; F7 is bounded (one unit of three, refunded on audio), so it may also be closed as accepted.

_2026-11-29, owner's 1.8.3 Android log:_ the POLITE callee's mirror case - ICE `disconnected` then `failed`, "asking the initiator to restart (1/3)", then "a restart request is already awaiting its offer" for 66 s with in_kbps=0, because the initiator had itself lost its signalling (`keepalive-lost`); the call ended when the peer left, 76 s after the media died. Inside the documented ~90 s bound, so evidence of the cost, not a new defect. **Corrected 2026-11-30 from the server's side of the same call:** the initiator lost its WHOLE network - HTTP, the chat socket, the call socket and the media together, about 95 s - and came back 12.5 s after the 60 s seat grace, so its resume was refused `no such room`; the case is the network loss outlasting the seat, not a signalling loss alone.

### Watch - a group call that never rang once (D2, unexplained)

Not open work until it recurs (owner, 2026-12-15: an isolated observation that was never reproduced is watched inside its chantier, not listed apart).

**What is known.** One occurrence during the 2026-12-14 dev mesh readings ([readings](../device-verification.md#the-group-call-mesh-readings-of-2026-12-14-on-dev)): a group call was placed and one callee never rang. Otherwise unexplained: no cause found, not reproduced.

**What the next occurrence needs, so that it can be explained and not guessed at:** the server's ring and push log lines for that call id (the `call_ring` and `[PUSH_SEND]` lines of chat-delivery and the call service's ring, by call id), and the callee's app log around the same time (the `[Call]` lines: whether the ring frame arrived, and what the handler decided). Note the call id and the time at the moment it happens.
