## P2 - Reading owed - a moderator erases a bio, on dev

target: 1.8.6

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built 2026-11-30 ([moderation-and-blocking](../moderation-and-blocking.md#a-moderator-erases-a-bio-decision-16-2026-11-30)):
`POST /api/users/:id/bio/erase` in core-service, asking social-service for a BDE moderator's scope, the REQUIRED
reason, the `bio_erasures` record (migration 035) and the "Effacer la bio" dialog on a `user` report of the
moderation queue. The specs prove each side on fixtures; the reading that closes this entry is the whole path
on dev, once, on the first alpha carrying it (migration 035 applied):

1. A test account holding a bio is reported by another (a `user` report). As the platform admin, open
   `/admin/moderation`, press "Effacer la bio": the dialog refuses to confirm with no reason; with one, the report
   becomes reviewed and the test account's profile (web and a phone) shows no bio. One `bio_erasures` row exists
   with the erased text, role `platform-admin` and the reason (read from dev's database, by id, no text in any log).
2. The same as a BDE moderator (`MODERATE` in a BDE) of one of that account's spaces: PASS when the bio is erased
   and the row says `bde-moderator`.
3. The same as a BDE moderator of ANOTHER BDE's spaces: the button is not drawn; a direct call answers the typed
   403 `MODERATION_OUT_OF_SCOPE` and the bio stays.
4. A body carrying a `bio` field answers 400 `BIO_ERASURE_TAKES_NO_TEXT`; a body with no reason answers 400.
5. Erase the test account (account erasure): its `bio_erasures` rows are gone, and those it made as an actor read `[deleted]`.

Delete this file on PASS. The journal view and the notice are NOT part of this reading: they are
[the journal](p2-every-moderation-act-is-journaled-for-its-peers.md) (1.8.6) and
[the notice](p2-a-moderated-person-is-told-which-place-acted.md) (1.8.7).
