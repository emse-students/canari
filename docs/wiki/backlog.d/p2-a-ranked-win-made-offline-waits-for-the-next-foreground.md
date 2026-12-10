## P2 - a ranked Minesweeper win made offline is resent on the `online` event, before the server answers, and then waits for the next foreground

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Read on the Mi 9T on `1.8.4-alpha.9` (2026-12-01,
[sitting](../device-verification.md#the-readings-of-2026-12-01-184-alpha9-build-100800409-the-extension-memory-the-quick-reply-the-notes-avatar-the-offline-writes-and-drafts)).
A ranked game was won in airplane mode, and the win was kept (`pending submit kept`).

**What happened when airplane mode was turned off:**
- 11:38:20.882: `[CONNECTIVITY] browser reports online`.
- 11:38:20.899: `startMinesweeperResend` (`frontend/src/lib/minesweeper/pendingResend.ts`, #4326) ran its pass on that `online` event. The submit got no answer.
- 11:38:22.018: `[CONNECTIVITY] server reachable again`. Nothing resent the win on that signal.
- The win stayed queued for 3 min 45 s and was sent (201, once) only at the next return to the foreground.

The `[OWED]` ledger, by contrast, flushes on the connectivity store's reconnect. Its three writes were delivered within 2 s at both reconnects of the same sitting.

`online` is a trigger to TRY, never proof of reachability: [durable rule](../durable-rules.md), "navigator.onLine never proves reachability". The web reading passed only because CDP's offline emulation lifts with no radio delay.

**Fix:** run the pass on the same reachability edge the owed-writes ledger uses ("server reachable again"), instead of the browser's `online` event, or in addition to it.

**Test:** a unit test where `online` fires while the probe still fails, then reachability returns. The pass must run after the reachability edge, and must fail on the current code.

**Then:** one airplane-mode reading on the Mi 9T, where the win must go within seconds of `server reachable again`.

Nothing is lost today. The win is kept and goes at the next foreground or the next game page, so this is not a data-loss defect.
