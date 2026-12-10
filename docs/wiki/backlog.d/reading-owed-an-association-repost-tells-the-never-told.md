## Reading owed - an association's repost tells the readers never told about the post (owner, 2026-12-03)

target: 1.10.1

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
