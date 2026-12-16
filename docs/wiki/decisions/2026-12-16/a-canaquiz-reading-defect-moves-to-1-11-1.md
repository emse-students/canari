# A CanaQuiz defect found on the dev reading moves to 1.11.1 and does not block the 1.11.0 stable (owner, 2026-12-16)

**Decision (owner, 2026-12-16):** a CanaQuiz defect found on the dev reading moves to `1.11.1` and
does not block the `1.11.0` stable. The 2026-12-16 reading found five (standing gap, podium
headline, mid-game removal, member resync, host counter); the fix and the reading that follows it
are in [the reading entry](../../backlog.d/reading-owed-canaquiz-moderation-results.md) and
[canaquiz](../../frontend/modules/canaquiz.md). Charter principle 6 (kindness, nobody is shown
last) governs the podium headline fix ([principes](../../../principes.md)).

`plan.mjs` allows a reading only on the earliest tier, so that entry stays a reading at `1.11.0`
until the lead takes it on the next alpha or rules otherwise.
