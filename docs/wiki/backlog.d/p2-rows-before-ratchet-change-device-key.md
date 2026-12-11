## Reading owed - rows before ratchet: a device-key change re-seals the state without the holds (review of #3851, 2026-11-19)

target: 1.10.1
reading-bucket: C
reading-also: D
reading-when: now
reading-fixtures: dev test account with a web seat + the Mi 9T on the same account, a peer seat
reading-procedure: The peer sends a burst of ~20 messages while the PIN is changed on the web (Settings > Security), then W1 reloads; repeat with the PIN change on the Mi 9T. PASS = every burst message present after the reload, no "interrupted at the mls step" and no "checkpoint not written" in console or logcat; look for [ROW_HEALTH] in the dev chat-delivery log.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

Outside the ledger the decrypt half built
([chat](../frontend/modules/chat.md#rows-before-ratchet-the-decrypt-half-and-the-ack-2026-11-19)):
`BaseMlsService.changeDeviceKey` re-seals the current state under the new key
(`changeDeviceKeyImpl`), which exports it, without the two holds `persistCheckpoint` takes - the owed
rows (`RowsOwedLedger.hold`) and the buffered rows (`holdRowsForCheckpoint`). A key change during a
drain can therefore make durable an advance whose row is only in memory.

**What closing it needs.** Take both holds around the re-seal, in `persistCheckpoint`'s order, and
refuse the change while a row stands unstored (as a checkpoint is refused); a test that a re-seal
asked while a row is owed waits for it. **Size: half a day**, Opus review.


**Built 2026-12-02 (#4375)** - `changeDeviceKey` runs the checkpoint body under the new key (both
holds, ledgers in the same write, refused at `rows` while a row stands unstored), in an exclusive turn
so no checkpoint holding the old key lands after it
([chat](../frontend/modules/chat.md#rows-before-ratchet-the-re-seal-and-the-resume-write-2026-12-02)).
**Owed: the reading** - a PIN change on the web and on the Mi 9T while a conversation is receiving, then
a reload: every message of the burst is there, and the log shows no `interrupted at the mls step`.

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Dev web W1 in a DM with a peer seat ready to send; the Mi 9T holds the same account as a second device.
2. Have the peer send a burst of about 20 messages; while it runs change the PIN on the web (Settings > Security) and reload W1; repeat once with the PIN change done on the Mi 9T while receiving.
3. PASS: every message of the burst is present after the reload, and there is no `interrupted at the mls step` and no `checkpoint not written` in the console or logcat after the change.
4. Same window: look for `[ROW_HEALTH]` lines (reporter and platform) in the dev chat-delivery log.
