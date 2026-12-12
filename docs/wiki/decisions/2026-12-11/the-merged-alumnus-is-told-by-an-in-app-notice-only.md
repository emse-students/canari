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

**What it does not do.** It is not sent when the target has no Canari account or was erased (nobody to tell, logged),
nor twice (only the call that closes the row sends it), nor does its failure undo the merge (logged at
error). Mechanism: [miconnect-sign-in-paths](../../infrastructure/miconnect-sign-in-paths.md#telling-the-merged-alumnus-2026-12-11).

**Not sent when the target was erased meanwhile** (read from the closing UPDATE, as the site jobs are):
nobody is left to tell, and it is logged with the reason.

**A crash between the commit and the POST loses the notice, and that is accepted.** The notice is sent
best effort, once, right after the transaction that closes the row, with no retry and no outbox: the
closing UPDATE is the only thing that makes the call "the closer", so a retry would need a second
durable flag for a courtesy message. What is lost is a sentence, never data: the merge, the erasure of
the duplicate and the site jobs are already committed and are the part that is replayed by their own
paths. The alumnus still finds the merged data on the account they signed in with. If this ever
proves to hurt, the fix is a nullable `notifiedAt` on the row written by the notifier, not a timer.
