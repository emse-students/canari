## Reading owed - an Android pause whose page stays visible pauses the socket, and its return leaves no zombie line

target: 1.9.0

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

**2026-11-30, `1.8.4-alpha.6`, Mi 9T ([sitting](../device-verification.md#the-readings-of-2026-11-30-184-alpha6-the-mi-9t-and-the-iphone-12-the-arrow-the-catch-up-writes-an-open-at-the-end)): items 1 and 6 PASS; item 3 PARTIAL.** Real Home presses keep the page visible and wrote `connection paused` at once with no presence POST and no `pings without server response`; no `Resume reload SKIPPED` in nine leaves. Item 3 produced `Gateway connection abandoned - paused` and no off-screen reconnect, but never the `[RESUME] Stopped after the <step> step` line. **Still owed:** items 2, 4, 5 and a leave that lands inside a return's steps.

**Item 2, camera permission dialog (Mi 9T, `1.8.4-alpha.6`, 2026-11-30):** the camera dialog opened from the post composer wrote `App in background - connection paused` at 15:00:37 and one `App in foreground ... resume prepared` at 15:01:12 after the answer; the camera then armed and recorded; no `Resume reload SKIPPED`. Items 4 and 5 are still owed (they need a fresh install and a read before a dialog).
