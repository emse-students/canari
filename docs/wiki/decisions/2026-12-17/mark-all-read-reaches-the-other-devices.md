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
3. **The self thread is created silently when the account has none** (`openSelfConversation` with
   `silent`, the way the notepad move does), because the frame needs a group only the member's devices
   belong to. Any failure is logged and leaves the local clear standing.
4. **A conversation the receiver does not hold is skipped and logged.** The seed is local; a row restored
   later is counted from its own state. A device offline during the clearing gets the frame through its
   queue catch-up like any control frame; a device that has not yet joined the self group cannot read it
   (accepted: its badges stay until read there, as before).
5. **Replay of the self group's log does not apply it.** The live path (queue catch-up included) is the
   one that carries it; a restored device recounts from its own seeds.
6. **Old installed apps** ignore the unknown event and ACK it ([legacy-compatibility](../../legacy-compatibility.md)):
   their badges stay until read there, as before.

## Known edge

An undated row (no server time yet) is covered on the sender by its author's clock key; if the receiver
holds that message dated by the server, its key can differ and one message may stay counted there until
read. A stale badge, never a hidden message.
