# The merged alumnus is told by an in-app notice only (lead, 2026-12-11)

**Question.** When an admin's "Rattacher" (D48) completes, the alumnus whose old account was merged
into their Alumni account learned nothing: the old account simply stopped existing. The owner asked
for them to be told. The wiki did not say through which channel.

**Decision (reversible, recommended option taken).** One in-app bell row, type `alumni_merge_done`,
sent to the merge TARGET (the account that now holds the data), written by social-service when
core-service closes the merge row. No push: the native push tables have no sentence for it, and an
unknown content key would only log a warning per call; the push is a follow-up. Floor `1.10.1`
(`ALUMNI_MERGE_DONE_MIN_CLIENT_VERSION`), so no older build draws an unknown row
([legacy-compatibility](../../legacy-compatibility.md#the-client-floor-of-every-notification-type-owner-2026-11-10)).

**Why.** Charter principle 1 (your data is yours): a person whose accounts were merged is told that it
happened and what it means, in the app they use. Principle 7 (simple): it reuses the notification path
of the profile correction answers (`profile_correction_applied`), same table, same page, platform as
actor, so no new channel exists to maintain. The MiConnect side shows no page at that moment: the merge
runs at the duplicate's next Alumni sign-in, inside the flow.

**What it does not do.** It is not sent when the target has no Canari account (nobody to tell, logged),
nor twice (only the call that closes the row sends it), nor does its failure undo the merge (logged at
error). Mechanism: [miconnect-sign-in-paths](../../infrastructure/miconnect-sign-in-paths.md#telling-the-merged-alumnus-2026-12-11).
