## P2 - One 1:1 per person: the one locked-out pair, the unseated-creator rows and the duplicates

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

Owner's Mi 9T, app 1.9.2, 2026-12-09: opening a conversation from a profile created two live 1:1s with the same person. The fix is in ([chat-delivery](../services/chat-delivery.md#one-live-11-per-creator-and-peer-2026-12-09)): client single-flight per peer, a server answer `409 DIRECT_CONVERSATION_EXISTS`, and `createGroup` parked during the MLS hand-off.

Still owed, in this order:

- **The duplicates already in production** are untouched on purpose (the server rule is a lock, not a unique index, because a unique index cannot be built over them, and nothing is deleted without a decision). Measure with one `GROUP BY` over live `dm_groups` (`isGroup = false`, `kind = 'conversation'`, names grouped by unordered pair) how many pairs hold two live rows, then decide per the repair conditions of the 2026-11-18 decisions.
- **The cross-creator race** (both people start a DM with each other at the same instant) is not closed by the server rule, which is scoped to the caller's own groups; measure whether it happens before building anything for it.
- **Measured 2026-12-09** (production, read-only): 421 live 1:1 rows carry an `a::b` key; 228 have an unseated creator; 0 have no member; 0 pairs hold two or more live rows. ONE row has its creator seated and its peer NOT seated: that creator starting again answers `409` toward a room the peer is not in. Not a regression (the client lookup opened that room before #4683), but "no pair is locked out" is false by one. **Decide, then build** (recommended: ignore, in the server count and the client lookup, a group whose peer holds no seat, so a new start creates a seated room; re-admitting the peer is a write to a room the peer never accepted). **Second case to measure first:** the 228 unseated-creator rows will produce a second thread when that creator starts again; consider opening the peer-seated existing group instead (one read-only `GROUP BY`, then decide).
- **Known limit**: if the first start hangs, later taps join it until reload (single-flight, no timer); a request timeout is out of scope here.

_2026-12-10: the Mi 9T reading was TAKEN on `1.10.0-alpha.2` to `alpha.4` (profile "Message" twice, background and resume: one 1:1 reopened, no `epoch-regression`)._
