## P2 - The boot restore opens the frame pipeline before any conversation row exists: a queued frame for a stored conversation is refused (`absent-conversation`), not ACKed, and re-pulled (found by the 1.4.1 dev campaign)

target: 1.9.0

**BUILT - READINGS OWED.** The order itself was fixed on 2026-11-06 (#3073, shipped from `1.6.5`):
the login arms `holdInboundUntilRowsSeeded()` before the handshake, every socket frame and every
pull asked meanwhile waits for the restore's first phase, and `notifyConversationRowsSeeded` issues
ONE whole-mailbox boot pull and replays the held frames. That route was not the one this entry
proposed (a `historyAfter` promise threaded through the restore); it reorders nothing about Welcome
and commit handling relative to the restore's merges, so the risks it listed (welcomes and the duplicate merge running after phase 1) never arose. The
mechanism, why it cannot deadlock and the tests are in
[auth](../frontend/modules/auth.md#and-since-2026-11-06-nothing-is-handled-before-the-conversation-rows-exist).

**What remained, closed 2026-12-06**: the seeding still asked a per-group re-fetch of the
`absent-conversation` work list on top of the boot pull (a second pull of the same frames); it is now
asked only by a restore that released no hold (mid-session), a refusal made INSIDE the hold is
accused at `error`, and a sign-out drops the leaving account's work list. Pinned in
`BaseMlsService.bootDrainAfterSeeding.test.ts` (a frame of a stored conversation arriving during the
boot is handled once, with its row, one pull, nothing left on the work list; mutation-checked) and
`signOutDropsUnackedFrames.test.ts` (every sign-out and a revoked device drop the work list, a lost session keeps it; mutation-checked).

**Readings owed (the lead's, the day the `1.9.0` alpha is installed)**: one cold start with a backlog
waiting, on the Mi 9T and on the web - count, in the boot log, `Message for absent conversation`
(expected 0), `[QUEUE] conversation rows seeded: re-fetching` (expected 0), `[PENDING] boot pull
issued` (expected 1) and `INSIDE the row-seeding hold` (expected 0). Then delete this entry.

**Origin (production, 2026-10-30, `1.5.1`)**: one log of the owner's Pixel showed 425
absent-conversation refusals and up to 124 unacked frames in one boot, every one handled twice;
measured also in [startup-load-audit-2026-10-12](../frontend/startup-load-audit-2026-10-12.md) and
finding F12 of [notification-to-conversation-latency](../frontend/notification-to-conversation-latency.md).
