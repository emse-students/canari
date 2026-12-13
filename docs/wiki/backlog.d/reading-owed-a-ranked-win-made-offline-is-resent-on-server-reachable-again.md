## P2 - Reading owed - A ranked Minesweeper win made offline is resent on "server reachable again"

target: 1.10.2
reading-bucket: D
reading-when: next-alpha
reading-fixtures: the Mi 9T signed in on dev, a ranked Minesweeper challenge ready to win
reading-procedure: Mi 9T: turn airplane mode on, win a ranked game (`pending submit kept`), turn airplane mode off; PASS = the win is sent (201, once) within seconds of `[CONNECTIVITY] server reachable again` and `[minesweeper] server reachable again: resend pass` is logged, with no wait for the next foreground (it waited 3 min 45 s on 1.8.4-alpha.9).

Built (2026-12-13): `startMinesweeperResend` (`frontend/src/lib/minesweeper/pendingResend.ts`) also runs its pass on the connectivity store's reconnect edge, the PROOF of reachability, besides `online` (a trigger to try) and the foreground; `pendingResend.test.ts` pins it. Origin: the Mi 9T reading of 2026-12-01 ([sitting](../device-verification.md#the-readings-of-2026-12-01-184-alpha9-build-100800409-the-extension-memory-the-quick-reply-the-notes-avatar-the-offline-writes-and-drafts)). Delete this entry once the reading passes.
