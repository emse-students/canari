# Calls: a network blip, a call that never connected, the call permission

Part of the [calls module](calls.md).

## A network blip does not end the call

A transport failure is not an answer, so it ends nothing by itself: every end is an answer or a spent
budget, never a clock.

| Event | Client (`CallService.ts`) | Server ([call-service](../../services/call-service-p2p.md#peer-to-peer-mode)) |
|---|---|---|
| this device's signalling socket drops after `Joined` | `onSignallingLost`: re-open on the shared ladder CAPPED at 4 s (`cappedReconnectDelayMs`, `utils/reconnectBackoff.ts`: 1, 2, 4, 4... s), `Join` with the seat's `resume_token`; each attempt has ONE deadline for open AND `Joined` (`CALL_SIGNALLING_RESUME_TIMEOUT_MS`, 5 s: a socket stuck CONNECTING on a black-holed network costs one attempt) | the seat stays ABSENT for `CALL_P2P_SEAT_GRACE_SEC` (60 s) from when the server HOLDS the socket dead (a write error, or two keepalive pings unanswered, `keepalive-lost`, at most 30 s); the partner gets `PeerAway` |
| resume joined | `signalling resumed on attempt N`; the next `Joined` brings a fresh token | the seat is taken back IN PLACE (same roles); both get `PeerReady { resumed: true }` |
| `PeerReady { resumed: true }` | keep the peer connection; `restartIfMediaDidNotSurvive` reads EVIDENCE: either state machine down, no inbound audio packet since the break (`getStats`), or on the initiator an offer still pending (the polite side rolls its own pending offer back, `rollbackPoliteOffer`). Any of them -> the initiator sends an explicit restart offer, the polite side a request | - |
| ICE `disconnected` (first restart of a loss), or ICE OR `connectionState` `failed`, after it had connected, signalling up | initiator: `createOffer({ iceRestart: true })` sent at once after rolling back any pending offer; the POLITE side sends `IceRestartRequest` on its OWN 3-per-loss budget. ONE offer (or request) per pairing in flight | relays `IceRestartRequest` verbatim |
| `PeerAway` | the call goes on, `reconnecting = true`; a new pairing; ICE restart deferred until `PeerReady { resumed }` | - |
| **ends the call** | `PeerLeft`; a resume `Refused` (`call-over`); the MLS `call_hangup`; **15 resume attempts** (`CALL_SIGNALLING_RESUME_ATTEMPTS`, the last at +55 s) or **3 ICE restarts or requests** since the path last connected (`CALL_ICE_RESTART_ATTEMPTS`) spent | a Close frame = hangup -> `PeerLeft` at once; grace spent -> `PeerLeft` |
| ICE `failed` on a path that NEVER connected | ends the call: nothing to restore | - |

A relay without the resume protocol (no `resume_token` in `Joined`) still ends the call on a drop, saying so.

- **The two clocks are not one.** The 15th attempt starts 55 s after the CLIENT's loss; the seat grace is 60 s
  from when the SERVER holds the socket dead. A late resume is answered `call-over` and the call ends (what the
  budget would have reached anyway). **The partner of a device that never comes back ends at most ~90 s after
  the loss** (keepalive detection <= 30 s, then 60 s grace, then `PeerLeft`), bounded by the server's answer.
- **The server's keepalive is 10 s and the peer must ANSWER it**: two pings in a row with no frame of any kind
  back and the socket ends `keepalive-lost`, which keeps the seat for a resume like any network failure. (Wi-Fi
  off leaves a HALF-OPEN socket whose ping write "succeeds" into the kernel buffer.)
- **The restart is an EXPLICIT `createOffer({ iceRestart: true })`**, sent at once after rolling back a pending
  offer (`pc.restartIce()` fires no `negotiationneeded` outside `stable`, so an offer lost in a dead socket left
  the connection in `have-local-offer` forever). An offer or request belongs to the PAIRING it was sent in
  (`pairEpoch`, bumped at every signalling break and every `PeerReady`).
- **Two invariants keep an answer with ITS offer**: every negotiation step (the relay's frames except `Joined`
  and `Refused`, `negotiationneeded`, an ICE restart offer) runs on ONE queue (`signalQueue`); every offer
  carries a NUMBER (`seq`, inside the `sdp` string the relay forwards verbatim, so `call-service` is unchanged)
  that the answerer echoes, and an answer to any offer but the pending one is dropped, named (a client older
  than the numbering is matched by signaling state alone). An engine that cannot CREATE the restart offer ends
  the call (`ICE restart offer could not be made: <error>`).
- Android Chromium can reach `connectionState=failed` while `iceConnectionState` stays `disconnected`, so
  `connectionState=failed` triggers the restart too (`mediaPathDown` reads both); the resume decides from the
  inbound audio packet count across the outage, not from a state that may read `connected` on a dead path.
- **The restart budget counts per media LOSS, across pairings.** It is CHARGED when the offer is actually made
  (`sendIceRestartOffer`, after its pairing check; the polite request when sent), so a restart dropped in the
  queue costs nothing; REFUNDED on evidence: when ICE connects, when a resume finds MORE packets than before
  (unreadable stats refund nothing), or when the inbound count at a new break is above the count taken when the
  last restart's negotiation completed (`packetsAtRestart`), else a long call would end at its third blip.
- **Every queued step belongs to the call it was queued for**: a step whose call is over is dropped, silently
  when it is still that call's ended summary (an ordinary hangup delivers both the MLS hangup and `PeerLeft`),
  logged once per call otherwise; `failCall` on a call already over does nothing, so a late `PeerLeft` can never
  end the next call.
- **A SUSPENDED APP LEAVES THE CALL**: the Pong comes from a running process, so an app the OS froze mid-call is
  held dead 20-30 s in and its partner gets `PeerLeft` ~60 s later. **AN APP KILLED BY THE OS LOOKS LIKE A
  BLIP** (no Close frame, no MLS hangup): the partner sees "Reconnexion..." for the 60 s grace, then `PeerLeft`.
  A deliberate hangup (the button, a closed browser page, which sends a Close frame) ends the call at once.
- **UI contract**: `callService.reconnecting` (`Writable<boolean>`), shown as `m.call_reconnecting()`:
  `true` while a call in `incall` that had connected is getting its connection back (this device's signalling
  resuming, the other's `PeerAway`, or ICE not `connected`/`completed` after having been); `false` outside a
  call, while ringing or connecting, and as soon as the ended summary shows. Every change is logged
  `[Call] reconnecting=<bool> (signalling=lost|up peer=away|present ice=<state>)`.
- Not handled: a phone changing network WITHOUT its socket dropping relies on ICE alone (`disconnected` -> one
  restart). The resume ladder has no jitter (P3 in the [backlog](../../backlog.md)); a resume straddling an ICE
  `failed` charges two restart units (bounded, not built).

## A call that never connected is said, and written so

A call answered but whose media never connects (the callee's ICE stays `new`, no remote candidate ever arrives)
must not read "Connecting..." forever nor be recorded as answered.

| Field / line | Where | What it separates |
| --- | --- | --- |
| `cands_in=h<n>/s<n>/r<n>` and `cands_out=` in `[CALL_REPORT]` (`/p<n>` only when a peer-reflexive one was signalled; `-` with no peer connection) | `buildCallReport`, counted on the `CallLeg` (`candsIn` on arrival so a buffered one is not counted twice; `candsOut` in `onicecandidate` only once `sendSignal` handed it to an OPEN socket), reset per peer connection; an unknown candidate type is a WARN, never counted | a party that gathered nothing from candidates lost on the way (its `cands_out` > the other's `cands_in`) from candidates that arrived and failed (`cands_in` > 0, ICE `failed`) |
| `[Call] first remote <type> candidate (<transport>, ice=<state>)` / `first local <type> candidate (<transport>) sent` | `countRemoteCandidate`, `onicecandidate` | when each kind of path became possible: one line per type, never an address |
| `PeerAway.disposition` (`transport-error`, `stream-ended`, `send-failed`, `keepalive-lost`) and `[Call] the other party lost its signalling connection (relay: <cause>, media had/never connected)` | call-service `peer_away` (main.rs), `peerAwayCauseOf` (`callLeg.ts`) | HOW the other party's socket died, as the one witness recorded it (`Disposition::as_str`); absent on the wire when unknown (an older client reads the frame it always read); this client logs `unstated` or `unrecognised`, never the raw string |
| `[Call] peer_lost=<bool> before the first connection (...)` and the `peer-lost` status | `CallService.peerLost`, `callStatusKind` | the screen and the Android ongoing notification say "<name> a perdu la connexion..." (`call_peer_lost`, `call_peer_lost_unnamed`) instead of a silent "Connexion..." while a 1:1 call's other party is away before any media; after a first connection it stays "Reconnexion...". On the CALLER too (it stays `calling` until media connects) |
| `WARN remote <kind> still muted after 5s - no media received (ice= gathering= cands_in= cands_out= signalling= peer=)` | `mediaLayers` | which layer stopped |
| `[Call] ICE candidate error server=<host:port> code=<n>` (first per server and code) and `errors=<n>` on `ICE gathering complete` | `onicecandidateerror` | a STUN/TURN server that did not answer; the event's local address and text are never logged |
| record `not-connected` with a **Rappeler** button: "Appel non abouti : la connexion n'a pas pu s'etablir" when THIS device's end was a failure (`failCall`, a failed answer, a refused resume, a seat gone and never back), a neutral "Appel non abouti" for a person's quick hangup or the other side's end (`callEvent.failed`, local, never on the wire) | `endCall(notify, reason, remoteOrigin, failed)`, `buildCallOutcomeText`, `MessageBubble` (`onCallBack`, passed only where an audio call can be placed) | a call that did not happen from one that did, a failure from a change of mind, by facts never text. A group call never uses it (one member's leg that never connected ends nothing for the others, `groupHangupEndsRecord`); a `not-connected` hangup never makes a missed-call row on a device that has none |
| the record of a 1:1 call is written by the device that was IN it, from its own `connectedAt` | `ownsCallRecord` -> `utils/chat/callRecordOwner.ts`, read by `handleCallSignalForChat` before the service handles the same frame | the same record whether the relay's `PeerLeft` or the MLS hangup arrives first, whatever the other side's build sends; the wire reason decides only on a device that was not in the call |

The record rules themselves are in [the call record](calls-call-record.md).

**Open**: the cause of a party that gathers nothing after a LONG ring is not read (a 1:1 call rung 30-55 s on
the bench phones, each side's `cands_out=` read, is the backlog entry).

## The call permission - its own setting per conversation

Beside the three notification levels (`all` / `mentions` / `none`) a private conversation carries a second,
independent per-account setting: **calls allowed** or **not allowed** (the owner asked for "a 4th profile";
whether a conversation may RING is a different question from how loud its MESSAGES are).

- **The default**: `dm_group_members.callsAllowed` (migration 032), `BOOLEAN NULL`. NULL = "never chose" and it
  resolves against the level: **calls ring unless the conversation is at `none`**; an explicit true/false
  overrides the level both ways. Why: a member who set `none` asked for silence (a full-screen ring is the loudest
  thing the app can do, and at `none` the invite was already sent silent); everyone else keeps the messenger
  expectation; NULL rather than a stored `true` keeps the default MOVING with the level (mute later and the ring
  stops); old clients never send or read the field, so the column stays NULL for every row they touch.
- The rule is ONE function on each side, `callsAllowedFor` in `group-member.entity.ts` and in
  `frontend/src/lib/notifications/callPermission.ts`, each pinned by its test
  (`notification-preferences.controller.spec.ts`, `notificationPreferences.test.ts`).

| Path | Who applies it | What a refused conversation gets |
|---|---|---|
| The ring PUSH (`POST /api/calls/ring`: FCM `call_ring`, APNs VoIP), the only thing that rings a killed or backgrounded phone | **the server**, `CallsService.ringGroup` -> `membersWhoTakeCalls`, read at each ring, never cached | no push at all, whatever build; logged `[ring] call=... withheld from N member(s) - calls not allowed in this conversation` (ids cut). The caller is told nothing |
| The in-app invite (MLS `call_invite`, ciphertext the server cannot read) | **the client**, from its copy in `notificationPreferences` | `handleCallSignal` does not ring (logged); `handleCallSignalForChat` writes the call as **MISSED at once** (`recordCallEnded`, outcome `not-answered`, final) |
| A native handler decrypting a `call_invite` push | **never rings**: the native ring is the server's `call_ring` alone (`incomingCallScreen.test.ts` fails if either branch rings again) | - |

- **Stored and synced like the level**, on the member's own membership row: per ACCOUNT, every device, survives a
  reinstall, ends with the membership (leaving and account erasure hard-delete the row, `GroupMember.userId` is
  `delete` in `account-erasure-coverage.ts`). Written by `PATCH /api/mls/groups/:groupId/calls` `{ allowed:
  boolean }` (403 non-member, 400 non-boolean); read in `GET /api/mls/notification-preferences` as `groupCalls`
  (explicit choices only). It refreshes on the same three occasions as the level
  ([chat-delivery](../../services/chat-delivery-notification-preferences.md#a-conversations-notification-level)),
  and the server reads the column at each ring, so a stale client copy can only mis-draw the in-app ring of an
  OPEN session, never a push. **The endpoint's body is constant (`{ ok: true }`) and the fan-out runs after the
  answer**, so neither body nor timing tells the caller whether a callee refused. It is a member's own setting on
  their membership row, not a new processing purpose (the register is unchanged).
- **Named case: a cold start.** An invite replayed before the first `load()` answers finds no preference, so every
  conversation reads `all`: it rings in-app and is written `started` rather than missed even where the member
  refused. Holding the decision needs a counted wait on the replay path and a rule for a `load()` that never
  answers: left; the push is unaffected.
- **The control**: `CallPermissionControl.svelte` (two radios, Paraglide `chat_calls_permission_*`), under the
  notification level in `ChatGroupPanel`, only in a direct conversation of a build with calls on. Nothing is
  checked until the store has answered. `PATCH .../calls` accepts a group conversation id too, though the control is
  drawn only in a direct one: what a group-wide refusal means must be decided before it is drawn there.

## How to verify

`CallService.p2p.test.ts` ("a network blip does not end the call": fake socket and peer connection with rollback
and inbound packet stats, fake `setTimeout` stepped through the ladder, including the bench outages of 6 s and
14 s and 90 s on each phone replayed), `apps/call-service` (`src/p2p.rs` seat tests, `tests/p2p_signalling.rs`
drop / resume / Close / grace-0 expiry / stolen token / a silent half-open peer held dead by the keepalive and its
resume). The fakes cannot prove the ORDER in which a real engine completes a rollback, an offer and a remote
answer (read on a phone only; a mutation check shows the async fake catches a step run beside the queue and a
missing offer-number check). Owed on a phone: CALL-L1 row 0 first (an idle call proves the Pong crosses the
tunnel and nginx), then the outage steps; whether the bench phones stay running in a call is row 11
([device checks](../../device-checks-media-calls.md#call-l1-a-11-audio-call-between-the-two-bench-phones)).
Permission: the server fan-out withholds a refused member and asks for no token when nobody may be rung; the
controller's read and write; the missed line and the invite not ringing; the control. Owed on dev: a DM set to
"not allowed" on one side goes unanswered, the open app shows the missed line, the server logs `withheld from 1
member(s)`.
