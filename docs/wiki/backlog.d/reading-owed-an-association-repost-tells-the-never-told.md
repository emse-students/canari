## Reading owed - an association's repost tells the readers never told about the post (owner, 2026-12-03)

target: 1.10.1
reading-bucket: C
reading-also: D
reading-when: now
reading-fixtures: 2 test accounts (X in both associations, Y already told), 3 associations; read-only schema_migrations
reading-procedure: Only what is left of the 2026-12-11 procedure: the push on the Mi 9T.

_2026-12-12: migration 196 is applied on dev (read-only `schema_migrations`, [verdicts](../device-readings-1-10-1-web-fixtures.md)); the announce-and-repost sitting is left._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

Built ([repost audience](../profiles-and-access.md#the-repost-audience-owner-2026-12-03-amending-d38)):
an association's repost tells the republisher's readers the ledger `post_told` (migration 196) does
not hold, once per person per post. The integration specs prove the audience, the announce window and
two concurrent reposts against PostgreSQL 18; nothing has pushed it to a phone. Owed, by the lead, on
the pre-release on dev, after migration 196 has run there: with two test accounts, one in both
associations (never told the original) and one already told, announce a post, repost it as the second
association and read that the first gets ONE "a relayé une publication" bell row and push, the second
none, and that a second repost by a third association adds none.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Confirm migration 196 ran on dev (read-only `schema_migrations`). Two dev test accounts: X in both associations (never told the original), Y already told.
2. Announce a post as the first association; repost it as the second. PASS: X gets ONE "a relaye une publication" bell row and push (read on the Mi 9T), Y none.
3. A third association reposts: PASS no new row for X or Y.

**Taken on dev, 2026-12-12.** Taken on dev: an announce told 23 readers (post_told via announce); with one reader never told, a repost as a second association told exactly that reader ONE association_repost row (via repost, newlyReached 1), an already told reader got none, a third association's repost reached 0. Verdicts: [device-readings-1-10-1-web-fixtures-2](../device-readings-1-10-1-web-fixtures-2.md).
