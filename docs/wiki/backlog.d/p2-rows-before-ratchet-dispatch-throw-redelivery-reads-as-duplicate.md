## P2 - rows before ratchet: a frame carrying no message whose dispatch threw is withheld, but its redelivery reads as a duplicate (reviews of #3851, 2026-11-19)

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

Left by the fixes of #3851
([chat](../frontend/modules/chat.md#a-poison-row-is-dropped-not-kept-2026-11-19)). A frame that
decrypted and whose dispatch then threw (`InboundDispatchError` in `handleKnownGroup`) is no longer read
as a decrypt failure - no re-add, NOT acknowledged - and a MESSAGE whose add threw is kept by
`useMessaging.addMessageToChat` with its `frameId`, so the checkpoint's hold writes it or is refused.
What is left is a frame carrying NO message: a reaction, a system event (an edit, a deletion, a
notice's other effects), a call signal. Its generation is spent and its fingerprint noted consumed
(`noteConsumed`, before the dispatch), so once a checkpoint lands, the next pull's copy fails
`SecretReuseError` and `handleUnreadableFrame` takes it for a duplicate and acknowledges it. A
reaction, an edit and a deletion whose WRITE fails are parked (on disk) and never reach this; what
reaches it is a throw elsewhere in those dispatches.

**What closing it needs.** Carry the dispatch failure to where the redelivery is judged - e.g. a set of
fingerprints whose dispatch failed this session, which `handleUnreadableFrame` reads as a LOSS (the
id-addressed reconcile, `raiseReconcile`) instead of a duplicate - or refuse checkpoints while such a
failure stands. A test that a redelivered frame whose first dispatch threw ends with a reconcile
raised or its effect applied. **Size: 1 day.**

**Built 2026-12-02 (#4382)** - a frame carrying no message whose dispatch threw has its consumption
taken back (`retractFrameConsumed`), so its next copy, in the session or after a reload, raises the
reconcile ([chat](../frontend/modules/chat.md#rows-before-ratchet-the-redelivered-dispatch-the-walks-marks-and-the-rate-2026-12-02)). **Owed: the reading** - none by hand, because the path needs a dispatch that
throws. The unit tests pin it, and an `its dispatch threw - its effect never landed` line in a phone's
log is the field evidence when it happens.
