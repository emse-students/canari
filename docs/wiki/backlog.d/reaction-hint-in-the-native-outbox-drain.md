## P2 - a reaction sent by the native background drain carries the notice hint

target: 1.12.6

The foreground flush derives `notifyUserId` from the reaction proto (`deliveryForOutboxEntry`). The native background drain (the `outbox_pending.ndjson` mirror read by `CanariFirebaseMessagingService.kt` and `canari_push.mm`) sends `silent` and `durable` only, so a reaction it sends (app killed before the foreground flush) rings nobody. **THIS IS A REGRESSION of the 2026-12-30 change, stated plainly:** `notify-reaction` (owed by the WebView's `addReaction`) skips the author's devices that declare wake version 3, because the frame is meant to ring them; a frame the native drain sends carries no hint, so until this entry lands a reaction drained natively rings NO capable device of its author (the older ones still get the emoji-less legacy push).

**Mechanism.** Add an optional `notifyUserId` to `OutboxMirrorEntry` (`outboxMirror.ts`), to the Rust mirror reader (`outbox_mirror.rs`) and to both native senders' request body, and cover it with the three tests that pin the mirror shape. Compile-only on native: read on both phones.

**Done when** a reaction drained natively wakes its author visibly.
