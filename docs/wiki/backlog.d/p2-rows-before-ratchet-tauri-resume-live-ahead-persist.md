## Reading owed - rows before ratchet: the Tauri resume's live-ahead persist bypasses both holds (review of #3851, 2026-11-19)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

Outside the ledger the decrypt half built
([chat](../frontend/modules/chat.md#rows-before-ratchet-the-decrypt-half-and-the-ack-2026-11-19)): on a
resume whose reload is skipped because the live manager is ahead of `mls.bin` (`live-ahead`),
`TauriMlsService` writes the live state with `persistState` directly, not through
`persistCheckpoint`. That write neither waits for the frames between their decrypt and their row
(`RowsOwedLedger.hold`) nor stores the buffered rows first (`holdRowsForCheckpoint`), so it can make an
advance durable whose row is only in memory - the loss the two holds exist to prevent.

**What closing it needs.** Route that write through `persistCheckpoint` (or through the same two holds
in the same order), keeping its refusal semantics; a test that a resume's live-ahead write waits for an
owed row. **Size: half a day**, Opus review (native).


**Built 2026-12-02 (#4375)** - the `live-ahead` write is `persistCheckpoint` (both holds, ledgers staged
in the same write), taken once the hand-off is released
([chat](../frontend/modules/chat.md#rows-before-ratchet-the-re-seal-and-the-resume-write-2026-12-02)).
**Owed: the reading** - on the Mi 9T, receive a burst, background the app, resume: a
`Resume reload SKIPPED` line is followed by a checkpoint that lands, with no `checkpoint not written`.
