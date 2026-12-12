## P2 - Reading owed - a person whose bio was erased reads the notice, on a phone

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: platform-admin seat, BDE-moderator seat, a test account whose bio is erased, read-only DB
reading-procedure: Only what is left of the 2026-12-11 procedure: the phone view of item 1, on the Mi 9T.

_2026-12-12: owner rule (b) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the phone view is the Mi 9T alone (Android validates a web screen)._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built 2026-12-06 ([the notice of an erased bio](../moderation-and-blocking.md#the-person-is-told-of-an-erased-bio-decision-16-built-2026-12-06)):
core-service asks social-service, after an erasure commits, for a `moderation_notice` bell row naming the
place that acted and the reason, never who; migrations core `042` and social `200`. The specs prove each side;
the reading that closes this entry is the whole path on dev, once, on the first alpha carrying both, taken the
day it is installed:

1. As the platform admin, erase the bio of a test account (the erase dialog says the person is told the place
   and this reason, never who), with a reason. On that account's phone, within a minute: a bell row saying the
   bio was erased by the administration of Canari, the reason line, and the row is inert (no link, no avatar of
   a person). No push.
2. The same as a BDE moderator of one of that account's spaces: the row names the BDE, not the moderator.
3. `bio_erasures."toldAt"` is set for both rows, and one bell row exists per erasure (no duplicate after the
   hourly pass).
4. With the "Moderation" notification category switched off on the test account, an erasure writes no row, and
   the dev row is still closed.

Delete this file on PASS.

**Read 2026-12-06, `1.9.0-alpha.5`, web: item 1 PASSES.** The notice is shown with the reason about a second after the erasure; a self-erasure tells nobody, by design. **Still owed:** the phone view of item 1, item 2 (a BDE moderator) and item 4 (the category off). The bench limit: no phone account can be erased by a different admin.

**Taken on dev, 2026-12-12.** Taken on dev: item 2 the bell row names the BDE, not the moderator; item 3 toldAt set, one row per erasure (an erase of an empty bio is a 204 no-op, no row); item 4 with the moderation category disabled no bell row is written while the ledger row is told. Verdicts: [device-readings-1-10-1-web-fixtures-2](../device-readings-1-10-1-web-fixtures-2.md).
