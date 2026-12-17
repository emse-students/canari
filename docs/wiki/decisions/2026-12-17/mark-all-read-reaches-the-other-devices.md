# "Tout marquer comme lu" reaches the member's other devices (2026-12-17)

Charter: principle 1 (your messages are yours: the receipt "Vu" moves only where the reader saw the
message), principle 2 (the essential is never lost: a stale badge is the safer error), principle 7
(simplicity: no new endpoint, no server marker). The owner chose the mechanism on 2026-12-13
([closures](../2026-12-13/backlog-closures-of-2026-12-13.md)); this page records what the build settled.

## The frame

`discussions_cleared` is a silent control frame (`DELIVERY.mutation`, no push) sent into the account's
own "Mes notes" group, which only this account's devices belong to. Data: `{ marks: [{ c, upTo }] }`,
`c` the cleared conversation's group id, `upTo` the sender's count-only `localReadSeed` (server clock).
Pure helpers and the data shape: `utils/chat/discussionsClearedFrame.ts`.

A receiver raises its own `localReadSeed` to `min(upTo, server time of the frame)` and recounts (the
count only falls). It moves NO read mark and sends NO receipt, so what others see of a read is
untouched. The same effect reaches the other tabs of the receiving browser through the count-only form
of `publishConversationRead`.

## Decisions taken (all reversible)

1. **One frame per clearing, carrying a list**, not one frame per conversation: one decrypt and one
   checkpoint on every other device however many rows were cleared.
2. **Refused unless the frame is the account's own and on its self thread**, and unless it carries the
   server's time (the bound). The seed can never cover more than the server had seen when the frame was
   queued; a missing server time is refused, never replaced by the receiver's clock.
3. **A 409 `self-conversation-arriving` is not propagated.** When this account's self thread exists on
   another device but its Welcome has not reached this one, `openSelfConversation` answers that code and
   the clear is NOT sent. It is logged (`discussions_cleared: no self thread to carry it`), the local clear
   stands, and the other devices keep their badges until read there.
4. **The self thread is created silently when the account has none** (`openSelfConversation` with
   `silent`, the way the notepad move does), because the frame needs a group only the member's devices
   belong to. Any failure is logged and leaves the local clear standing.
5. **A conversation the receiver does not hold is skipped and logged.** The seed is local; a row restored
   later is counted from its own state. A device offline during the clearing gets the frame through its
   queue catch-up like any control frame; a device that has not yet joined the self group cannot read it
   (accepted: its badges stay until read there, as before).
6. **Catch-up is the per-device queue, and ONLY it.** Every device holds its own delivery queue, so a
   device that was offline gets the frame when it reconnects, like any control frame. A mutation frame is
   durable in the group's log, but a replay of that log is not the
   live path: `applyReplaySystemEvent` (`utils/chat/historySystemEvents.ts`) has no branch for
   `discussions_cleared` and ignores it, and a replayed frame would lack the server delivery time the live
   handler requires (decision 2), so it could not be applied safely anyway. What a device restoring from
   the log gets is every row counted from its own state (its seeds and watermarks): the badges the other
   device cleared come back there, a stale badge and never a hidden message.
7. **Old installed apps** ignore the unknown event and ACK it ([legacy-compatibility](../../legacy-compatibility.md)):
   their badges stay until read there, as before.

## The follower tabs recount, they do not zero

A device applying the frame tells its other tabs through the count-only form of `publishConversationRead`.
`routeTabReadEvent` used to zero a follower's badge whenever its newest row was not newer than the
event's `readAt`, whatever the seed covered, so a row newer than `upTo` (kept counted by the leader) was
shown read in every other tab. A follower now recounts from a raised seed with the SAME function the
leader uses (`recountUnderSeed` in `readState.ts`); an event carrying a seed recounts whether or not it raises it (a duplicate or late relay never zeroes a newer row); only a seedless selection keeps the old "nothing newer than readAt" rule.
The frame names the group id; the receiver resolves it to its map key (`resolveConversationKey`), since a
direct conversation is keyed by its contact, or a legacy `self::sender` key, on many devices.

## Known limits

A frame arriving on a self row this device still types `group` (a Welcome whose group read failed,
before `retaggedAsSelf`) is refused and consumed: the server's `kind` is not known at frame time and
accepting any own frame on any group would widen the door. That one clear is lost on that device; the
badge stays until the row is read there.

## Known edge

An undated row (no server time yet) is covered on the sender by its author's clock key; if the receiver
holds that message dated by the server, its key can differ and one message may stay counted there until
read. A stale badge, never a hidden message.
