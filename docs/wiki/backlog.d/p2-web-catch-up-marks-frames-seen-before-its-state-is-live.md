## Reading owed - the web catch-up decrypt session marks frames seen before its state is installed in the live client

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: two dev web seats A and B and a DM
reading-procedure: A signed in, then A's tab closed; B posts ~300 messages into the DM; open A's tab and reload right after the first batch of the catch-up walk, then reload again once settled; PASS = all messages present after the second reload, no "frame never read here" line, no [ROWS_OWED] stuck at ERROR.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

Found while building KILL-2 (#2515, the ledgers carried inside the MLS state), not fixed there. The web
catch-up walk decrypts in a session of its own and stages "seen" marks for the frames it read BEFORE
that session's state is installed into the live client. A checkpoint taken in the middle of the walk
can therefore seal marks that are ahead of the ratchet it seals with them; a kill, then a reload,
restores marks for frames the restored ratchet never consumed, and those frames are skipped as read.
The `localStorage` design before #2515 had the same window. The fix is to stage a frame's mark only
once the state that consumed it is the live client's, the same order `persistCheckpoint` already
enforces for a send ([mls-desync-prevention](../protocols/mls-desync-prevention.md)).

A second door to the same window, found by the review of 2026-11-15: when the catch-up's install is
REFUSED (`installUnlessOvertaken` saw a live mutation, `swapClientMonotonic` saw a regression, or
`finalize` threw), the walk's marks stay pending in the shared seen set and the next checkpoint
stages them, while the advance they describe was discarded. The fix above covers it if the marks of
a session are staged only once ITS state was installed, and dropped when it was not.

**Built 2026-12-02 (#4382)** - both doors are closed. The walk's marks stay in its own set until its
rows are written and its session's install succeeded (`MlsDecryptSession.finish()` resolves the
verdict), and they are dropped when the install was refused ([chat](../frontend/modules/chat.md#rows-before-ratchet-the-redelivered-dispatch-the-walks-marks-and-the-rate-2026-12-02)). **Owed: the reading** - on
the web (dev), reload in the middle of the catch-up of a long conversation, then reload again: every message
of it is there, and no `frame never read here` line appears.

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Dev web, test account A signed in; from a second web seat B post about 300 messages into a DM with A while A's tab is closed.
2. Open A's tab and, while the catch-up walk runs (console `[CATCHUP]` or `Rows of applied frames`), reload the page right after the first batch; reload a second time once settled.
3. PASS: every one of the messages is in the conversation after the second reload, no `frame never read here` line, and no `[ROWS_OWED]` stuck at ERROR.
