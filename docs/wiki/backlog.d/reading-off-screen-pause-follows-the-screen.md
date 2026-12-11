## Reading owed - an Android pause whose page stays visible pauses the socket, and its return leaves no zombie line

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T with a dev test account and an enrolled peer seat
reading-procedure: (4) FIRST LOGIN on a fresh install (data clear and re-enrolment) whose POST_NOTIFICATIONS dialog lands mid-catch-up; PASS = "[OUTBOX] Flush held" if queued, the reload, "[OUTBOX] The MLS state is back in this process", no SecretReuseError on any peer for that minute. (5) A read made just before a dialog reaches the account's other devices once, no SecretReuseError. Plus a leave inside a return ("[RESUME] Stopped after the <step> step"). Never uninstall (standing yes): use pm clear only if the lead confirms.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built 2026-11-29 (PR #4249): the socket pause, the return sequence and every pausable interval follow
the screen edge (`onAppScreenChange`) rather than `visibilitychange`, and a return interrupted by a new
leave stops at its next step and never lifts the pause
([offline-and-weak-network](../frontend/offline-and-weak-network.md#the-pause-follows-the-screen-not-the-visibility-api-184-alpha1-2026-11-29)).

**Closing reading.** On the Mi 9T, on the build carrying it: (1) a spell whose `onPause` keeps the page
`visible` (or the activity's own `canari:foreground {foreground:false}` dispatched over CDP) writes
`[LIFECYCLE] App in background - connection paused` at once, no `[API] -> POST /api/presence` follows
until the return, and the return writes one `[LIFECYCLE] App in foreground ... resume prepared` and no
`pings without server response`; (2) a permission dialog opened from a call or the camera pauses and
resumes the socket the same way, and the call or the capture goes on; (3) HOME pressed twice within
half a second of a return writes `[RESUME] Stopped after the <step> step` and no reconnect off screen;
(4) the FIRST LOGIN on a fresh install, whose `POST_NOTIFICATIONS` dialog lands in the middle of the first catch-up: the log shows the leave's `[OUTBOX] Flush held` (if anything was
queued), the reload and `[OUTBOX] The MLS state is back in this process`, and no peer reports
`SecretReuseError` for a message or read mark of that minute; (5) a read made just before a dialog
reaches the account's other devices once, with no `SecretReuseError` on the peer; (6) across the whole reading, no
`[MLS][Tauri] Resume reload SKIPPED ... an UNGATED path advanced the ratchet` line (the hand-off holds
every MLS operation from the export to the reload), and a leave that waits on a slow POST still writes
its `[MLS] state handed off` before the release.

Built by #4249. Mi 9T 2026-11-30: items 1, 2, 6 PASS, 3 PARTIAL. Owed (LEAD): items 4 and 5 on a fresh install, and a leave inside a return.
