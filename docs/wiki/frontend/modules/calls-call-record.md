# Calls: the call record (one writer, a typed reason)

Part of the [calls module](calls.md). The chat row that says what happened to a call. Spec names under
"How to verify" at the end.

## Rules

- **The writer is `recordCallEnded(ctx, groupId, callId, outcome?, starterId?)`** in
  `utils/chat/callSystemMessages.ts`, and nothing else writes a call's final row (`recordCallMissed` is
  deleted). It is idempotent per callId and final (`callEvent.endedAt`, never the text, guards a
  duplicate). `recordCallStarted` only makes the ringing row and gives way to an end that won the race.
- **The reason is a type, sent by the side that knows.** The hangup carries proto `CallMsg.end_reason`,
  stored as `callEvent.outcome`, never read from text: `cancelled` (the caller hung up a ring),
  `declined` (the callee refused it), `not-answered` (the ring window closed, or a call lost after its
  invite), `busy`, `not-connected` (a 1:1 call answered whose media never connected). No reason = a
  call whose media connected (a duration) or a hangup of a build from before the field. A build older
  than `not-connected` reads that value as no reason.
- **Two call sites, disjoint by origin.** A fact that arrives from ANOTHER party (an MLS hangup, an
  invite) is written by `handleCallSignalForChat`; a fact this device caused (it hung up, declined, its
  ring timer closed, a busy answer arrived) goes through `CallChatNotifier.onCallEnded`.
  `endCall(notify, reason, remoteOrigin, failed)` skips the notifier when the MLS hangup is the other
  party's, except on a device that was IN the 1:1 call, which writes its own fact.
- **Answered means the callee reached the room; a call means its media connected.** A caller in
  `calling` whose `peerArrived` is set (`PeerReady`) has an answered call; if its media never connected
  (`connectedAt` null, 1:1 only) the call did not happen and is `not-connected`, never a duration. A
  device that was in the 1:1 call writes its record from its own `connectedAt` on every end path (the
  other party's MLS hangup included), so the relay's `PeerLeft` and that hangup give the same record in
  either order ([never connected](calls-resilience-and-permission.md#a-call-that-never-connected-is-said-and-written-so)).
  A failure after the invite left (`failCall`, a refused resume, a failed setup) is `not-answered` when
  nobody arrived and ALWAYS sends the hangup, so the other party's row is finalized.
- **Reading by side.** The caller reads its own sentence (`chat_system_call_cancelled`,
  `_not_answered`, `_declined`, `_busy`); the callee reads "missed call" for cancelled, not answered and
  busy, and "declined" for a ring it refused. A device with no started row for a call (it never rang:
  busy, offline during the ring) gets its missed call from the hangup, created when the sender is
  another account and the reason is not `declined`. A call that failed before its invite left (initiate
  refused, no ICE servers, no microphone) has no outcome, so no row. Rows are written with `soleWriter`
  so a bulk ingest never buffers them away from their end.
- **Busy end to end.** Busy means "this device is in a call". It is answered ONLY for an admitted invite
  (permission, ring window, no block), after those checks, with `mkCallBusy` (proto `CallMsg.busy = 11`,
  ephemeral like every call frame). Never from the ended summary, never for the invite of the call it is
  already in. The caller acts on a busy answer only for its own callId, while `calling`, with nobody
  arrived, from another account: it ends its ring at once, toasts `call_busy`, sends a hangup carrying
  `busy` (stops the callee's other devices and the server ring) and writes `busy`. The native classifier
  lists the payload as control that ends nothing (`proto_fields.rs`, pinned).
- **Glare** (both sides calling each other in one conversation): the LOWER callId wins and sends no
  busy; the higher one drops its own call (`cancelled`) and rings the winner. A `calling` call with no id
  yet (`startCall` sets the state before the server gives the id) has rung nobody and loses any glare in
  its conversation. The loser's `cancelled` hangup reaches the winner, whose writer files a missed call
  from the loser: accepted noise.
- **An invite during the 1.5 s ended summary RINGS**: the summary and its timer are cleared first (the
  timer is a field cleared by `cleanup`, so it cannot cut a later call's summary short).
- **A row is drawn from its typed outcome.** `MessageBubble` words a row carrying `callEvent.outcome`
  through `callRecordDisplayText` (`envelope.ts`) in the ACTIVE locale, so a language switch re-words it;
  a missed call names its starter through the same display-name resolver as a notice. The text baked at
  write time stays the fallback for an answered call (its duration is not stored), a row written before
  `outcome` existed, and a missed call whose starter's name is not known yet.

## Open

- A callee with a second, idle device stops that device's ring too (not decided).
- The ended-summary overlay of a busy caller shows the generic ended screen (the toast and the record
  carry the message).
- A compat note: a client built before `busy` reads a busy frame as an invite and logs a false "carries
  no ring window" WARN; harmless now that the stable carries it.

## How to verify

`callSystemMessages.outcome.test.ts` (writer, sides, races, signal path), `codec.call.test.ts`, the busy
and reason describes of `CallService.p2p.test.ts`, `MessageBubble.callOutcome.svelte.test.ts`.
