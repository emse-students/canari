## P2 - Group calls: iPhone decline, big-group (relay) calls, and a double ring banner on iPhone

target: 1.12.7

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

_2026-12-17: built and removed from this entry - the relay's statement of an emptied group room (apps and native rings), joining an ongoing group call, and the hand-off resume of a group call ([calls](../frontend/modules/calls-group-rings-and-rooms.md#the-relay-states-an-emptied-group-room-and-an-ongoing-call-is-joined)). Their readings are listed there. Left below: the iOS items (a phone in hand), the SFU part and the webrtc majors._

### P2 - A CallKit Decline is still refused for a user whose launch signs in by itself (review of #2782, 2026-10-31)

A launch that signs in WITHOUT the PIN (biometrics with no prompt due, or "stay signed in" on a
hardware-held key) loads a manager in the background whose foreground guard refuses the background
writer: the CallKit End handler (`performEndCallAction`, `canari_push.mm`) always sends through
`CanariSendCallDecline`, gets `encryptQueuedMessages: ok=false (... foreground active ...)`, and the
caller rings out. Named in
[calls](../frontend/modules/calls-answer-from-ring.md#the-iphone-pushkit-launches-in-the-background-wkwebview-stays-visible).

Build (native iOS): when the page holds a loaded manager (a fact the native side already has, the
guard in `concurrency.rs`), send the decline BY THE PAGE (`CallService` hangup, shaped like the held-answer
handover `CanariTellPageOfPendingCallAccept`); use the background writer only when no manager is loaded.
Check: a test that a decline with a loaded manager goes through the page and one with none goes native;
one iPhone 12 reading with biometrics and one with "stay signed in" (the caller's ring ends at once,
`declined` on its record). Re-read the Answer path's own limitation first: one hand-off mechanism for both.

### P2 - group calls: what is left after the mesh client half and the SFU leg module

Design and what was built: [the decision record](../decisions/group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md)
(WP-GC2 to WP-GC5); the mesh readings passed on dev ([readings](../device-verification.md)).
Left is the SFU part, in order, before `call_relay = cloudflare` can be read on dev:

1. **`CallService` wiring of the `cloudflare` flavour is incomplete.** Nothing in `CallService.ts` calls
   `syncRoster()`, so `others` is set at join only: a hang-up after others joined states `roomEmpty: true`
   wrongly (a caller alone at join, then two answer: the caller's hang-up ends the call for everyone) and a
   late joiner is never pulled by those seated. Also missing: the `sfu` flavour, a camera turned on mid-call,
   the video-quality ladder on a relay call, and the "reconnecting" state plus ICE restart for relay calls
   (`updateReconnecting` reads only `legs`). **Do not flip `groupCallVersion` 3 or `call_relay=cloudflare`
   before item 2 lands.**
2. **The roster announcement** the proxy does not send: a participant that pushed tells the room (a new
   signal type on the conversation's own channel) so the others call `syncRoster()`; a join also syncs. No timer.
3. **Deploy-order gate (mesh version 2):** group calls have no switch since 2026-12-27, so the server carrying mesh
   version 2 must be deployed on an estate before any client of this wire reaches it (an old server reads a v2 client as SFU v2 and signs it a relay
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

### P3 - iOS: a foreground ring flashes the CallKit banner over the in-app ring, because the server still sends the VoIP push

Seen 2026-11-15 on the iPhone 12: Canari in front past its PIN, a call arrives, the in-app ring fills the
screen and a CallKit banner is drawn over it for about three seconds. The syslog:
`[CanariCallKit] ... voip push with the page holding the socket - the in-app overlay rings; reported and ended`
(`canari_push.mm`). iOS requires every VoIP push to be reported to CallKit, so the app reports and ends it.

Not built 2026-12-17, and why: the server has no fact that an app is IN FRONT, only that a socket is open (presence), and the durable rule is that an open socket is not an app that rings (an app at its PIN gate holds none and a native ring that stood back rang nothing). The fact has to be carried from the app first (a new field on the call socket or the presence key, then this).

Fix where the push is chosen (chat-delivery `calls.service.ts`): do not send the VoIP push to a device
that holds a live, foreground call socket, or carry the foreground fact to the server. Pin it in the
ring-dispatch spec. The `ms left` figure of the client's log line (a deadline read as 0) is noise to fix in
the same change.

### P3 - the SFU runs SIX webrtc majors it has never placed a call on (2026-08-27; re-read 2026-11-11: video through the SFU is what is left)

Production calls do not touch the SFU (1:1 runs peer to peer with Cloudflare TURN; the School drops the
outbound UDP the SFU needs); it is kept for the day UDP opens (D2,
[group calls](../decisions/group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md)), when this
becomes P1 ([calls](../frontend/modules/calls-reference.md#the-sfu-runs-six-webrtc-majors-it-has-never-placed-a-call-on-2026-08-27)).
Done: `test-call-service-e2e` places an encrypted AUDIO call through the SFU on every change that touches
it, on webrtc-rs 0.17 ([call-service](../services/call-service.md#the-end-to-end-call-in-ci)).

**Left:** VIDEO through the SFU in the same harness (the PLI relay and the VP8 clear header, paths no run
has crossed). **The webrtc 0.21 port** (PR #2619, branch `deps/webrtc-0.21`, closed unmerged) conflicts in
`apps/call-service/src/main.rs` since the group-call SFU rewrite: redo it on top, do not rebase. It is a
sans-I/O rewrite (per-peer event-handler trait object, one local track per subscriber with rewritten
SSRC/payload type/extensions in a new `src/forward.rs`, PLI/FIR through `RtcpForwarderInterceptor`,
TURN stays UDP only, `tests/relay_path.rs` rewritten, `time` pin removed (`RUSTSEC-2026-0387` already left
call-service with the 0.17.4 bump). Never verified on a real Tier A call (a browser's SDP, renegotiation with several tracks,
differing header-extension ids between legs, H264 fmtp, Cloudflare TURN as production configures it).
Re-check against the group-call SFU: a dead track is never removed from `Room.tracks`; a Join racing
`publish_track` can subscribe the same peer twice (peer inserted in `room.peers` before the `tracks` lock);
gathering is IPv4 only.
