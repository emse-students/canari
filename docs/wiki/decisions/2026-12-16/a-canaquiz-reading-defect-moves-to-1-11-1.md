# A CanaQuiz defect found on the dev reading moves to 1.11.1 and does not block the 1.11.0 stable (owner, 2026-12-16)

**Decision (owner, 2026-12-16):** a CanaQuiz defect found on the dev reading moves to `1.11.1` and
does not block the `1.11.0` stable. The 2026-12-16 reading found five (standing gap, podium
headline, mid-game removal, member resync, host counter); the fix and the reading that follows it
are recorded in [canaquiz](../../frontend/modules/canaquiz.md#the-dev-readings-2026-12-16). Charter principle 6 (kindness, nobody is shown
last) governs the podium headline fix ([principes](../../../principes.md)).

`plan.mjs` allows a reading only on the earliest tier, so the reading stayed at `1.11.0` and was
taken again on `1.11.0-alpha.4`: four of its five steps passed, the fifth (a member's network lost
and restored) found one more defect, which this decision moves to `1.11.1` as a defect entry whose
own reading is owed when it is fixed; the reading entry was closed with that result recorded.
