## P2 - Reading owed - A moderator erases a bio, on dev

target: 1.10.1
reading-bucket: C
reading-also: D
reading-when: now
reading-fixtures: W1 admin, W5 BDE moderator, 2 throwaway dev accounts, read-only dev SQL
reading-procedure: Only item 5 is left: account erasure of an actor and target pair (needs two throwaway accounts that can be erased; sign-in is production MiConnect only, so the owner's yes is needed to create them).

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built 2026-11-30 ([moderation-and-blocking](../moderation-and-blocking.md#a-moderator-erases-a-bio-decision-16-2026-11-30)): `POST /api/users/:id/bio/erase`, the `bio_erasures` record (migration 035) and the "Effacer la bio" dialog. Read on dev 2026-12-02 and 2026-12-06: items 1 to 4 PASS ([device-verification](../device-verification.md)). Left, the closing readings:

5. Erase a test account (account erasure, on dev): its `bio_erasures` rows are gone, and those it made as an actor read `[deleted]`.
6. The phone view of an erased bio (web shows none; a phone shows none).

**Procedure for the lead (2026-12-10: the bench, the web and dev).** Items 5 and 6 on dev with test accounts, web then Mi 9T via adb.

1. On dev, give a test account an erased bio (the "Effacer la bio" dialog as a moderator), and let a second test account act as the actor of another erasure. Read-only SQL on dev: note the `bio_erasures` rows of both.
2. Erase the first test account (account erasure, on dev). PASS: its `bio_erasures` rows are gone, and the rows it made as an actor now read `[deleted]`.
3. Open the erased bio on the web, then on the Mi 9T (`adb install -r` of the alpha first). PASS: neither shows a bio.
4. Record the result in device-verification and delete the entry.

**Taken on dev, 2026-12-12.** Taken on dev: the BDE moderator's erasure wrote a bio_erasures row (actorRole bde-moderator, place BDE, toldAt set), the erased bio reads null for others. Verdicts: [device-readings-1-10-1-web-fixtures-2](../device-readings-1-10-1-web-fixtures-2.md).

_2026-12-12: the phone view of item 6 PASSED on the Mi 9T (alpha.6, [page](../device-readings-1-10-1-mi9t-alpha6-b2.md)); owed: item 5 only._
