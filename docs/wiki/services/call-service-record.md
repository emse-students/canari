# call-service: the call record

## Purpose

A call failure is seen in halves: the caller knows it sent an offer, the callee knows it never rang, and
neither log can say which half failed. call-service is the only witness that sees both sides of a
signalling exchange, so each socket keeps a ledger (`CallLedger`, `apps/call-service/src/main.rs`) and
emits it as ONE line when the socket ends. The record exists for attribution: to separate causes that
otherwise look identical. It is not general observability.

## Where it lives

| What | Where |
| --- | --- |
| Ledger, `Disposition`, `summary()`, `emit()` | `apps/call-service/src/main.rs` |
| p2p ledger counters (`count_relayed`) | `apps/call-service/src/p2p.rs` |
| The invite half (`[call] invite`, `[ring]`, `[call] join-token`) | `apps/chat-delivery-service/src/services/calls.service.ts` |
| Tests | `main.rs` `#[cfg(test)]` (ledger and token contract, `disposition_tokens_are_stable`), `calls.service.spec.ts` (`the server-side call record`) |

## How it works today

### The join key

chat-delivery mints the room id in `POST /api/calls/initiate` and the client keeps it as
`currentCallId` unchanged (`frontend/src/lib/services/CallService.ts`). **`callId` and `roomId` are the
same value**, which is the only thing joining the ring fan-out's `[ring] call=<uuid>` lines to this
service's `room=<uuid>` lines.

### The lines

| Line | When | Reads |
| --- | --- | --- |
| `[call] invite room= user= group=` | `/api/calls/initiate` (chat-delivery) | the caller asked for a room |
| `[ring] call= ...` | ring fan-out (chat-delivery) | how many devices were pushed |
| `[call] join-token room= user= group=` | `/api/calls/room-token` (chat-delivery) | a callee is about to join |
| `[call] socket open peer=` | upgrade accepted | authenticated, not in a room yet |
| `[call] session start room= peer= seats=` (p2p: `mode=p2p seats=`) | `Join` accepted | the ledger begins |
| `[call] track published room= peer= kind=` | `on_track` (SFU) | this peer's media reached the relay |
| `[call] ice connected room= peer= after_ms=` | first `Connected`/`Completed` (SFU) | media path formed, how long it took |
| `[call] ice Failed\|Disconnected room= peer= connected_ms= ...` | ICE left connected (SFU) | `Failed` is terminal; `Disconnected` is not (webrtc-rs reports it on missed consent checks and may return to connected) |
| `[call] session end room= peer= disposition= ...` | socket closed | **the record** |
| `[call] socket closed peer= without joining a room` | socket that never joined | closes the pair opened by `socket open` |

`peer` is `{user_id}:{uuid}`: one socket, so a user's two devices are two records.

### Disposition: why the session ended

Set **once, first cause wins**. The tokens are a contract the campaigns grep on
(`disposition_tokens_are_stable`):

| Token | Meaning | Level |
| --- | --- | --- |
| `client-close` | a `Close` frame: a hangup | info |
| `sibling-evicted` | the same user joined from another device | info |
| `resumed` | p2p: the same device took its seat back on a new socket before this one was seen dying | info |
| `handed-off` | p2p: the replica was told to stop while the room had never paired; the socket was closed with a token that seats it on the next replica ([hand-off](call-service-p2p.md#a-release-replaces-this-service-beside-the-old-one)) | info |
| `transport-error` | the socket errored mid-call | warn |
| `stream-ended` | the stream ended with no `Close` frame | warn |
| `rate-limited` | more than 50 frames in a second | warn |
| `send-failed` | the service could not write to this peer | warn |
| `room-reaped` | the room was still held when the 30-minute reaper ran | warn |
| `keepalive-lost` | two keepalive pings unanswered | warn |
| `unknown` | no branch classified the ending: a hole in `main.rs`, not in the call | warn |

Only the first four (`Disposition::is_expected`) are endings the design intends; everything else
accuses. In p2p, `transport-error`, `stream-ended`, `send-failed` and `keepalive-lost` keep the seat
away for a resume ([p2p](call-service-p2p.md#keepalive-resume-and-a-network-blip)); the record still
accuses because the network went.

### The fields that separate the causes

```
[call] session end room=<uuid> peer=<user>:<dev> disposition=transport-error duration_ms=41230 \
  connected_ms=38104 ice_state=Failed offer_in=1 answer_out=1 offer_out=2 answer_in=2 \
  ice_in=14 ice_buffered=3 ice_in_failed=0 ice_out=11 ice_out_failed=0 tracks_pub=2 tracks_sub=2
```

- **`duration_ms` next to `connected_ms`** answers "was the call short, or did it never happen".
  `connected_ms=-` means media never flowed, rendered as a dash so it cannot read as a very short call.
  In p2p the column is `paired_ms` (no `ice_state`): ICE runs between the clients, so a p2p record
  states only when the other party arrived (`-` if never).
- **`offer_in` / `answer_out` / `offer_out` / `answer_in`** say which side sent and which never arrived
  (`offer_in=1 answer_out=0` was answered by nobody; `offer_out=3 answer_in=0` is a client that ignored
  renegotiation).
- **`ice_in` vs `ice_out`** separate a TURN fault from a client that never trickled: candidates gathered
  on both sides with no pair is the former, `ice_in=0` the latter. The terminal ICE line carries the same
  counts, built from the same helper as the record.
- **`ice_buffered`** counts candidates that arrived before the offer was applied (normal trickle
  ordering); `ice_in_failed` counts rejected ones. In p2p `*_in` counts frames FROM this peer and `*_out`
  frames relayed TO it.

## Rules in force

- **`callId` and `roomId` stay one value** because nothing else links chat-delivery's half of a call to
  this service's.
- **A disposition is set once, first cause wins** because an evicted device sends a `Close` frame moments
  later and recording the last event would report the consequence and hide the cause.
- **`connected_ms=-` is a statement, never a zero** because a zero reads as a very short call.
- **No line per ICE candidate and no SDP or candidate string in any line** because a per-candidate line at
  info level would bury the lines that answer a question; the count at the end of negotiation is the
  figure (`SignalMessage::kind()` names a frame without its payload).
- **`resolve_peer` stays silent when the disposition is already set** because an evicted device keeps
  trickling ICE for a second or two and a warning about an absence already recorded is noise.
- **The peer connection is closed before the `session end` line** because a line emitted while the TURN
  allocation is live states an end that has not happened.
- **An unclassified ending (`unknown`) and every unexpected one is logged at warn** because they accuse.
- **No test asserts a wall clock**, only whether a duration is present or absent.

## How to verify

- `cd apps/call-service && cargo test` (ledger and token tests in `main.rs`).
- `bun run test calls.service.spec` in `apps/chat-delivery-service` (the invite half).
- In logs: join a call's `[call] invite room=<id>` to `[call] session end room=<id>`.

## See also

- [call-service](call-service.md), [call-service-p2p](call-service-p2p.md)
- [chat-delivery calls](chat-delivery-internal.md), [durable-rules](../durable-rules.md#calls-and-their-record---call-service)
