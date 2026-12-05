## P2 - rows before ratchet: the history catch-up decrypt sessions take no mark (review of #3851, 2026-11-19)

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

Outside the ledger the decrypt half built
([chat](../frontend/modules/chat.md#rows-before-ratchet-the-decrypt-half-and-the-ack-2026-11-19)): the
history catch-up decrypts whole pages through an `MlsDecryptSession` (`mlsDecryptSession.ts`, the
sequential one on Tauri and as the web fallback; the crypto-worker one in
`WebMlsService.createDecryptSession`, which installs the worker's state into the live client at
`finish`). Neither marks the rows of the frames it decrypts, so a checkpoint between a page's decrypt
(or the worker state's install) and the replay's write of those rows exports advances whose rows are
not stored. The replay's frames are archive copies, so a kill there costs what the archive replay
would read again only if no landed checkpoint marked them seen - which that very checkpoint did.

**What closing it needs.** Decide the unit: a mark per page (settled once the page's rows are stored
or buffered) or one for the session (settled at `finish`, after the rows) - and never across work that
awaits a checkpoint. A test per session kind. **Size: 1 day**, Opus review.

**2026-12-02 (#4382): the marks are closed, and the sequential advance is decided.** The walk's marks
join the shared set only after its rows are written and `finish()` says its advance is the live
client's, so no checkpoint seals a mark ahead of its rows. That closes the CRYPTO-WORKER session: its
advance is installed only at `finish`, after the rows.

The SEQUENTIAL session (Tauri, web fallback) advances in place at the decrypt. Two fixes were refused
([decision](../frontend/modules/chat.md#rows-before-ratchet-the-redelivered-dispatch-the-walks-marks-and-the-rate-2026-12-02)): a session-long row mark, which would hold every checkpoint and live decrypt behind
network page fetches; and refusing checkpoints during the walk, which refuses commits and joins. So a
kill after a mid-walk checkpoint now costs a re-accusation and a reconcile, not a silent loss.

**Left open:** writing the rows per page would close it. Owed first is a reading showing that it
happens: a `frame never read here` after a cold start on the Mi 9T, naming frames a walk had
decrypted.
