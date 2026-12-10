## P2 - inbound drains and checkpoints stall while the web tab is hidden, and notifications come late (owner web log `1.8.3`, 2026-11-27/28)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

In the owner's web log `1.8.3` (Firefox), the inbound drains of a HIDDEN leading tab took 50-100 s
(`[QUEUE] Drain complete: ... in 49902 / 51245 / 65934 / 81719 / 101249 ms`) and its encrypted
checkpoints 27-116 s (`Encrypted state checkpoint persisted. (26946 / 51951 / 85471 / 87503 /
116186 ms)`). The notifications those drains raise came 23-50 s after the frame, and
`[ROWS_OWED] A decrypt waits for 1 checkpoint(s) to take their export first` appears 5 times: a
decrypt queued behind one of those checkpoints.

**What was fixed beside it, and what was not.** The `[QUEUE] STUCK` alarm no longer counts hidden
time (`mlsPerGroupScheduler.ts`, `guarded`, on `utils/visibleClock.ts`), so a hidden tab no longer
accuses a phase of being stuck for the time it was away. That removed a false E line. It did not make
hidden work any faster, and that is this entry.

**Owed:** name the awaits a hidden tab throttles (a `setTimeout` yield, the encrypt worker's round
trip, an IndexedDB transaction). The drain's summary already carries its time, and a STUCK line now
carries `(+Ns hidden)`. Then take those awaits off the hidden path. A notification is the essential
(charter principle 2) and must not wait for a checkpoint. Related, older:
the STUCK line of the 2026-11-28 web log, now counted on screen (`startVisibleStopwatch`).
