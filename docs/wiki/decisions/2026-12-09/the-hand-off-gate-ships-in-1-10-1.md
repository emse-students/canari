# The hand-off gate is fixed in 1.10.1, the one-1:1-per-person fix stays in 1.10.0

Owner, 2026-12-09, on the duplicate 1:1 found on the Mi 9T: the duplicate is closed by a client single-flight, a server pair lock answering `409 DIRECT_CONVERSATION_EXISTS`, and a five-line park of `createGroup` during the MLS hand-off, all in 1.10.0. The architectural gate (every ratchet-advancing op waits for the return reload, plus a native counter naming the op that advanced the ratchet while handed off) ships in 1.10.1 after a deep review, not in that pull request. Principle 2 (the essential is never lost): a ratchet advanced behind a hand-off loses messages.

Entry: [the hand-off gate](../../backlog.d/mls-commits-settlement-refusals-and-audit.md#p2---the-hand-off-gate-is-built-its-phone-reading-is-owed-not-a-separate-entry).

The 1.10.0 scope relies on the seat-based server rule (a live 1:1 counts only if its creator holds a seat), because production holds many unseated creator rows; `createRemoteGroup` is parked behind the hand-off too, in 1.10.0, so a start parked by the hand-off leaves no unseated row. It does NOT close the window between the remote create and the creator's seat (an app killed there still leaves an unseated orphan): the client repair `DELETE mls/groups/:id?only=unseated` stays the answer for that case, and the hand-off gate of 1.10.1 does not remove it.
