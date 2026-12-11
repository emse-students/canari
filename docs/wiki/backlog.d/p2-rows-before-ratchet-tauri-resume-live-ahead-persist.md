## Reading owed - rows before ratchet: the Tauri resume's live-ahead persist bypasses both holds (review of #3851, 2026-11-19)

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T, dev test account, web peer seat
reading-procedure: A web seat sends a burst, the app is backgrounded and resumed so the resume reload is skipped, export the log; PASS = a "Resume reload SKIPPED" line is followed by a checkpoint that lands, no "checkpoint not written", every message there after a cold start. If no SKIPPED line is produced, record the control.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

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

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Mi 9T on the latest pre-release, dev test account: a web seat sends a burst of messages to it.
2. Background the app and resume it so that the resume reload is skipped (`Resume reload SKIPPED`, the live manager ahead of `mls.bin`).
3. Read the exported log after the resume.
4. PASS: a `Resume reload SKIPPED` line is followed by a checkpoint that lands, with no `checkpoint not written` line, and every message of the burst is still there after a cold start.
