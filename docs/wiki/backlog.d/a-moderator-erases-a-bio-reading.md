## P2 - Reading owed - a moderator erases a bio, on dev

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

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
[the notice](../moderation-and-blocking.md#the-person-is-told-of-an-erased-bio-decision-16-built-2026-12-06) (built 2026-12-06).

**2026-12-02, `1.8.5-alpha.3`, web seats on dev ([sitting](../device-verification.md#the-web-and-dev-readings-of-2026-12-02-185-alpha3-seats-on-dev-and-read-only-production)): items 1 to 3 PASS, item 4 PARTIAL, item 5 not taken.** (1) As the platform admin, `Effacer la bio` on a `user` report: the confirm button stays disabled with no reason, with one the bio is emptied (`bio: null`), the report leaves the pending list, and the database holds one `bio_erasures` row (role `platform-admin`, the reason and the erased text). (2) As a non-admin MODERATE holder of the BDE: 204, a row with role `bde-moderator`. (3) The same moderator on an account outside the BDE's spaces: the typed 403 `MODERATION_OUT_OF_SCOPE`, nothing erased; an account with no moderation right gets `MODERATOR_REQUIRED`. (4) A body with no `reason` answers 400. **A body `{ reason, bio }` answers 204 and erases: the typed 400 `BIO_ERASURE_TAKES_NO_TEXT` never answers** - the global pipe strips the field first; a defect, since fixed and read PASS on dev (see below). **Left:** item 5 (an account erasure, destructive on a shared dev), and the phone view of an erased bio; the defect above is fixed (the global pipe now skips this route's body); this entry stays until item 5 is read.

**2026-12-06, `1.9.0-alpha.5`, dev: item 4 PASSES.** `{reason, bio}` and `{reason, foo}` answer 400 `BIO_ERASURE_TAKES_NO_TEXT` and the bio stays. **Left:** item 5 and the phone view of an erased bio.
