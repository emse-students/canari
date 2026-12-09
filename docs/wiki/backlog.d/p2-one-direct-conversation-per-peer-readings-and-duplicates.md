## P2 - One 1:1 per person: read the fix on the phone, and decide what to do with the duplicates already written

target: 1.10.0

Owner's Mi 9T, app 1.9.2, 2026-12-09: opening a conversation from a profile created two live 1:1s with the same person. The fix is in ([chat-delivery](../services/chat-delivery.md#one-live-11-per-creator-and-peer-2026-12-09)): client single-flight per peer, a server answer `409 DIRECT_CONVERSATION_EXISTS`, and `createGroup` parked during the MLS hand-off.

Still owed, in this order:

- **Reading on the Mi 9T** (taken by the lead the day the alpha is installed): open a profile on a slow link, tap "Message", background the app within seconds, return - exactly one 1:1 exists and no `epoch-regression` line follows the resume.
- **The duplicates already in production** are untouched on purpose (the server rule is a lock, not a unique index, because a unique index cannot be built over them, and nothing is deleted without a decision). Measure with one `GROUP BY` over live `dm_groups` (`isGroup = false`, `kind = 'conversation'`, names grouped by unordered pair) how many pairs hold two live rows, then decide per the repair conditions of the 2026-11-18 decisions.
- **The cross-creator race** (both people start a DM with each other at the same instant) is not closed by the server rule, which is scoped to the caller's own groups; measure whether it happens before building anything for it.
- **Measured 2026-12-09** (production, read-only): 228 of 479 live 1:1 groups have an unseated creator, 0 have no member. That is why the server rule counts only groups the caller holds a seat in. **Before the stable, the lead re-measures** with one read-only `GROUP BY` over live `isGroup = false` rows that have no seat for `createdBy`, and checks that no pair is locked out.
- **Known limit**: if the first start hangs, later taps join it until reload (single-flight, no timer); a request timeout is out of scope here.
