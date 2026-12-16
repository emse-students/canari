## P2 - Group calls: roster, resume, SFU and the iOS ring

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - a group call's last departure is stated by the relay, to the apps and the native rings

Two gaps left by [WP-GC6/GC7](../frontend/modules/calls.md#an-empty-room-is-a-fact-wp-gc6-2026-11-16),
both rings that run to their 60 s window because only a client's view of the room is available:

1. **Two last participants hanging up at the same instant** each read the other as seated, so neither
   hangup says `roomEmpty`. call-service sees the true occupancy at the last `Leave` and should state
   the empty room (to chat-delivery, which owns the ring state).
2. **A killed app's native ring (CallKit, Android full-screen) of a member** is stopped only by the
   caller's ring-end; the same relay fact is the authority to stop those on the last departure.

Build: a call-service to chat-delivery signal at the last `Leave`. Test: an occupied room reaches no
other member, an emptied one reaches all.

### P2 - A CallKit Decline is still refused for a user whose launch signs in by itself (review of #2782, 2026-10-31)

A launch that signs in WITHOUT the PIN (biometrics with no prompt due, or "stay signed in" on a
hardware-held key) loads a manager in the background whose foreground guard refuses the background
writer: the CallKit End handler (`performEndCallAction`, `canari_push.mm`) always sends through
`CanariSendCallDecline`, gets `encryptQueuedMessages: ok=false (... foreground active ...)`, and the
caller rings out. Named in
[calls](../frontend/modules/calls.md#the-iphones-answer-never-joined-and-its-decline-never-left-152-alpha2-2026-10-31).

Build (native iOS): when the page holds a loaded manager (a fact the native side already has, the
guard in `concurrency.rs`), send the decline BY THE PAGE (`CallService` hangup, shaped like the held-answer
handover `CanariTellPageOfPendingCallAccept`); use the background writer only when no manager is loaded.
Check: a test that a decline with a loaded manager goes through the page and one with none goes native;
one iPhone 12 reading with biometrics and one with "stay signed in" (the caller's ring ends at once,
`declined` on its record). Re-read the Answer path's own limitation first: one hand-off mechanism for both.

### P2 - An active group call can be joined

A member admitted while a group call rings is rung by the server
([calls](../frontend/modules/calls.md#a-member-admitted-while-a-group-call-rings-is-rung-by-the-server-2026-12-10)),
but an ACTIVE call is not told: once the ring window closes the server cannot say who is in a room
(call-service holds the seats), and the app has no control to join an ongoing call. Build: the
call-service seat query of WP-GC7 and a "join the ongoing call" affordance on the banner.

### P2 - group calls: what is left after the mesh client half and the SFU leg module

Design and what was built: [the decision record](../decisions/group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md)
(WP-GC2 to WP-GC5); the mesh readings passed on dev ([readings](../device-verification.md#the-group-call-mesh-readings-of-2026-12-14-on-dev)).
Left is the SFU part, in order, before `call_relay = cloudflare` can be read on dev:

1. **`CallService` wiring of the `cloudflare` flavour is incomplete.** Nothing in `CallService.ts` calls
   `syncRoster()`, so `others` is set at join only: a hang-up after others joined states `roomEmpty: true`
   wrongly (a caller alone at join, then two answer: the caller's hang-up ends the call for everyone) and a
   late joiner is never pulled by those seated. Also missing: the `sfu` flavour, a camera turned on mid-call,
   the video-quality ladder on a relay call, and the "reconnecting" state plus ICE restart for relay calls
   (`updateReconnecting` reads only `legs`). **Do not flip `groupCallVersion` 3 or `group_calls_mode=cloudflare`
   before item 2 lands.**
2. **The roster announcement** the proxy does not send: a participant that pushed tells the room (a new
   signal type on the conversation's own channel) so the others call `syncRoster()`; a join also syncs. No timer.
3. **Deploy-order gate (mesh version 2):** `group_calls_mode` opens only after the server carrying mesh
   version 2 is deployed on that estate (an old server reads a v2 client as SFU v2 and signs it a relay
   token); check `SELECT "groupCallVersion", count(*) FROM push_token GROUP BY 1;` first.
4. **`groupCallVersion` 3** (`GROUP_CALL_SFU_VERSION`; the client's `GROUP_CALL_VERSION` is the mesh's 2),
   only once 1 and 2 pass their tests.
5. **The scheduled SFU probe through the proxy** (not built): `tools/sfu-e2ee-probe` talks straight to
   Cloudflare; a second mode must sign in as a caller, bind a room and run session/tracks/roster/leave
   against chat-delivery on dev.
6. **WP-GC5**, the mesh-to-SFU switch on the participant past the cap, with a rig row that FAILS when a
   frame crosses the SFU leg outside a transform.
7. **Dev readings:** a pull's answer lists tracks in request order; what Cloudflare answers for a
   long-closed session; a five-way call with `call_relay = cloudflare`; joins faster than a round trip.

### P3 - a group call answered while its handed-off caller is away ends as an empty room (found 2026-12-06)

When a release hands a ringing group call to the next call-service replica, the caller re-joins on its
first resume rung, 1 s after its socket closes
([call-service](../services/call-service.md#a-release-replaces-this-service-beside-the-old-one-2026-12-02)).
A member who answers on the new replica inside that window is told `others: 0` and
`endIfAnsweredIntoEmptyRoom` (`CallService.ts`) ends the call as answered into an empty room (a 1:1 call
is unaffected: its callee waits for `PeerReady`). Fix: the client resumes AT ONCE when the server closed a
socket right after a `Joined` that carried a hand-off (a flag on that `Joined`), and the answered-into-empty
check waits out a caller whose room is being handed off. Test: a `CallService.p2p` case where a hand-off
`Joined` then a Close re-join with no delay.

### P3 - iOS: a foreground ring flashes the CallKit banner over the in-app ring, because the server still sends the VoIP push

Seen 2026-11-15 on the iPhone 12: Canari in front past its PIN, a call arrives, the in-app ring fills the
screen and a CallKit banner is drawn over it for about three seconds. The syslog:
`[CanariCallKit] ... voip push with the page holding the socket - the in-app overlay rings; reported and ended`
(`canari_push.mm`). iOS requires every VoIP push to be reported to CallKit, so the app reports and ends it.

Fix where the push is chosen (chat-delivery `calls.service.ts`): do not send the VoIP push to a device
that holds a live, foreground call socket, or carry the foreground fact to the server. Pin it in the
ring-dispatch spec. The `ms left` figure of the client's log line (a deadline read as 0) is noise to fix in
the same change.

### P3 - the SFU runs SIX webrtc majors it has never placed a call on (2026-08-27; re-read 2026-11-11: video through the SFU is what is left)

Production calls do not touch the SFU (1:1 runs peer to peer with Cloudflare TURN; the School drops the
outbound UDP the SFU needs); it is kept for the day UDP opens (D2,
[group calls](../decisions/group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md)), when this
becomes P1 ([calls](../frontend/modules/calls.md#the-sfu-runs-six-webrtc-majors-it-has-never-placed-a-call-on-2026-08-27)).
Done: `test-call-service-e2e` places an encrypted AUDIO call through the SFU on every change that touches
it, on webrtc-rs 0.17 ([call-service](../services/call-service.md#the-end-to-end-call-in-ci)).

**Left:** VIDEO through the SFU in the same harness (the PLI relay and the VP8 clear header, paths no run
has crossed). **The webrtc 0.21 port** (PR #2619, branch `deps/webrtc-0.21`, closed unmerged) conflicts in
`apps/call-service/src/main.rs` since the group-call SFU rewrite: redo it on top, do not rebase. It is a
sans-I/O rewrite (per-peer event-handler trait object, one local track per subscriber with rewritten
SSRC/payload type/extensions in a new `src/forward.rs`, PLI/FIR through `RtcpForwarderInterceptor`,
TURN stays UDP only, `tests/relay_path.rs` rewritten, `time` pin removed, `RUSTSEC-2026-0387` loses its
reachable edge). Never verified on a real Tier A call (a browser's SDP, renegotiation with several tracks,
differing header-extension ids between legs, H264 fmtp, Cloudflare TURN as production configures it).
Re-check against the group-call SFU: a dead track is never removed from `Room.tracks`; a Join racing
`publish_track` can subscribe the same peer twice (peer inserted in `room.peers` before the `tracks` lock);
gathering is IPv4 only.

### P3 - One call-resume edge left (F7), bounded and not built (2026-10-20)

**F7 - a resume whose `Joined` and `PeerReady { resumed }` straddle an ICE `failed` charges TWO restart
units.** ICE `failed` between the two frames restarts on the OLD pairing (offer charged, then lost when
`PeerReady` opens a new pairing), and the resume restarts again. Bounded (one unit of three, refunded on
packet evidence once audio flows). Fix: defer an ICE-triggered restart while a resume is joined but not yet
paired; or close as accepted. Mechanism:
[calls](../frontend/modules/calls.md#what-the-131-alpha2-bench-reading-found-2026-10-19-and-the-fix).
