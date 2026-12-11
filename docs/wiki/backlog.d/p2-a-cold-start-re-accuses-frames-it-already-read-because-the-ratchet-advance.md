## Reading owed - a cold start no longer re-accuses frames it already read, now that every writer of the MLS state carries its marks (TAB-3b `PASS-DIRTY`, 2026-09-08)

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: W1/W2 seats, the ghost "Canari Test Alpha" DM tiles on Beta/Gamma cleared first
reading-procedure: Run TAB-3b (archive/tab3b.mjs) 5 times; PASS = no cold start prints "[History] frame never read here and unreadable for good (secret-reuse)" for a frame decrypted before the kill, no [HISTORY_RECONCILE] after a reload; record the ~62 s delay before an offline device gets a message the server holds.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

The fingerprint mark had to be one write with the ratchet advance - **no smaller fix**: an eager
fingerprint mark is a silent real loss
([argument](../protocols/history-reconciliation.md#a-cold-start-re-accuses-frames-it-already-read-the-mark-must-be-one-write-with-the-advance-tab-3b-measured-2026-09-08)).
The ledger growth bounds shipped (#1592).

**Built.** Every writer of the MLS state now carries the staged ledgers in the write that holds their
advances:

- the checkpoint and the live marks (KILL-2, 2026-10-17);
- the Tauri resume's `live-ahead` persist and the device-key re-seal (#4375, 2026-12-02);
- **the two native key-package writers (2026-12-05)**: `generer_key_packages_et_persister` and
  `oublier_key_packages` are checkpoints now (`BaseMlsService.checkpointWithChange`). Each takes both
  rows-before-ratchet holds and gets the staged ledgers in the same command. The mint and its write
  stay one critical section. The round that mints nothing asks `last_resort_tenu` first and writes
  nothing ([chat](../frontend/modules/chat.md#rows-before-ratchet-the-re-seal-and-the-resume-write-2026-12-02)).

**The reading, on the rig with the first pre-release carrying it.** Run TAB-3b five times
([cross-client-testing](../cross-client-testing.md)). It passes when no cold start prints
`[History] frame never read here and unreadable for good (secret-reuse)` for a frame the device
decrypted before the kill, and no `[HISTORY_RECONCILE]` follows a reload. A re-accusation still seen
names a path not yet found. The reading must then say which path spent the generation: live delivery,
the queue drain, or the archive replay's own pages. It needs a reproduction that kills W1 between a
known send and a known decrypt.

**Also unmeasured, and read in the same runs**: the ~62 s before an offline device is handed a message
the server already holds (five cold starts, 61 863 to 62 019 ms).
