# The hand-off gate is fixed in 1.10.1, the one-1:1-per-person fix stays in 1.10.0

Owner, 2026-12-09, on the duplicate 1:1 found on the Mi 9T: the duplicate is closed by a client single-flight, a server pair lock answering `409 DIRECT_CONVERSATION_EXISTS`, and a five-line park of `createGroup` during the MLS hand-off, all in 1.10.0. The architectural gate (every ratchet-advancing op waits for the return reload, plus a native counter naming the op that advanced the ratchet while handed off) ships in 1.10.1 after a deep review, not in that pull request. Principle 2 (the essential is never lost): a ratchet advanced behind a hand-off loses messages.

Entry: [the hand-off gate](../../backlog.d/p2-hand-off-gate-leaves-ratchet-advancing-ops-ungated.md).
