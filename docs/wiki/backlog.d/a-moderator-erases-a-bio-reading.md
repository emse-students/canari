## P2 - Reading owed - A moderator erases a bio, on dev

target: 1.10.1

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
