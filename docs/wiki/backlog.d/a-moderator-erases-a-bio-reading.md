## P2 - Reading owed - A moderator erases a bio, on dev

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built 2026-11-30 ([moderation-and-blocking](../moderation-and-blocking.md#a-moderator-erases-a-bio-decision-16-2026-11-30)): `POST /api/users/:id/bio/erase`, the `bio_erasures` record (migration 035) and the "Effacer la bio" dialog. Read on dev 2026-12-02 and 2026-12-06: items 1 to 4 PASS ([device-verification](../device-verification.md)). Left, the closing readings:

5. Erase a test account (account erasure, on dev): its `bio_erasures` rows are gone, and those it made as an actor read `[deleted]`.
6. The phone view of an erased bio (web shows none; a phone shows none).
