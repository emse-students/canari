# iPhone 12 readings for 1.10.1 (alpha.6 sitting, 2026-12-12)

Build `1.10.1-alpha.6` (build 101000106, taken from TestFlight over `alpha.3`) on the bench iPhone 12, dev estate, test accounts, web counterpart seats on free ports. Procedure and rules: [readings campaign](readings-campaign-1-10-1.md). A verdict here counts for the iPhone half only. Previous iPhone sitting: [batch 2](device-readings-1-10-1-iphone-b2.md).

| Reading | Verdict | Evidence |
| --- | --- | --- |
| [Every notice kind clears](backlog.d/reading-owed-every-notice-kind-clears.md), follow request kind | PASS (iPhone half of this kind) | Three requesters never asked before each drew a banner ("asks to follow you") with the app backgrounded, the push extension logging `outcome=server-content`. Opening the notifications list logged `[CanariPush] 2 notice banner(s) removed - their notice was seen`, the follow banner left the Notification Center, a post banner and a message banner kept as controls stayed. Opening the bell removes every notice banner at once, which is the designed mechanism ([notice-seen](notice-seen.md)); a banner TAP removes its own through iOS, with no log line. |
| The same entry, booking notice | NOT TAKEN | Needs a booking cancelled by its organiser for the phone account; the entry stays open with that item named. |

Pushes on alpha.6 were healthy: message banners decrypted (`outcome=decrypted`) and follow banners drawn from server content.

## Not taken in this sitting

The other iPhone halves (Mes notes steps 2-4, birthdays on the next Paris day, post audio, universal search, jump outline, form clear-answer, Minesweeper, hidden comment repeat, and the pure-E entries) were NOT taken: each needs a fixture or a second party that other sessions were holding on the shared estate during this sitting, and none was started, so their procedures are unchanged.

## Dev writes and their undo

Three follow requests to the phone account were written on dev and refused by that account through the product UI, then read back on `user_follows` (none left of mine). The harness ledger carries the line and its `UNDONE`.

No reading was closed, so `READING_CEILING` is unchanged.
