# iPhone 12 readings for 1.10.1 (batch 2, 2026-12-11)

Build `1.10.1-alpha.3` on the bench iPhone 12 (TestFlight offered no newer build), dev estate, test accounts, web counterpart seat w4 only. Procedure and rules: [readings campaign](readings-campaign-1-10-1.md). A verdict here counts for the iPhone half only. The phone ended signed in as the owner test account.

| Reading | Verdict | Evidence |
| --- | --- | --- |
| Communication notifications, the sign-out row | FAIL (now a P2 defect) | Signed out offline, network back, a DM and a group message sent from w4: plain banners drawn ("New message" and "New message from <sender>"); extension NOTICE lines `push_context invalid: baseUrl missing ... fallback` and `communication style skipped reason=no-account-context`. But the extension also logs an ERROR `a message notification with no push context names no recipient` on EVERY push in this expected state: the noise criterion fails. The restart-before-first-unlock half was not taken (needs a temporary passcode). |
| [A shared iPhone rings only the signed-in account](backlog.d/reading-owed-shared-iphone-rings-only-the-signed-in-account.md) | PARTIAL (open) | Takeover PASS: dev chat-delivery log `[PUSH_REGISTER] ... took over a destination still listed for user=<A>` at B's registration; a w4 call to A did not ring. Control inconclusive: calls to B (1:1 and group) did not ring either and left no push line, so "does not ring" is not yet distinguishable from "never rings". |
| [Share sheet after a sign-out](backlog.d/p2-the-share-sheet-still-offers-the-previous-account-s-sender-after-a-sign-out.md) | FAIL (still open) | The extension logged `the donations of an account no longer signed in are erased`, yet the Safari share sheet at 30 s and 2 min still offered the previous account's contact. The pre-sign-out sender was never itself offered, so the origin of the offered contact is not pinned. |
| [Every notice kind clears](backlog.d/reading-owed-every-notice-kind-clears.md) | NOT TAKEN (open) | No banner could be produced: the web seat's follow request to the phone's account had already been told, and a withdraw plus re-send raised nothing (syslog and shade). Needs a fresh requester account. |

No reading was closed, so no campaign row beyond the first was removed and `READING_CEILING` drops by the one reading turned into a defect (109 to 108).
