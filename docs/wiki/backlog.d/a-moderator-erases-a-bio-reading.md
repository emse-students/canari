## P2 - Reading owed - a moderator erases a bio, on dev

target: 1.8.4

Built 2026-11-30 ([moderation-and-blocking](../moderation-and-blocking.md#a-moderator-erases-a-bio-decision-16-2026-11-30)):
`POST /api/users/:id/bio/erase` in core-service, asking social-service for a BDE moderator's scope, and the
"Effacer la bio" button on a `user` report of the moderation queue. The specs prove each side on fixtures; the
reading that closes this entry is the whole path on dev, once, on the first alpha carrying it:

1. A test account holding a bio is reported by another (a `user` report). As the platform admin, open
   `/admin/moderation`, press "Effacer la bio", confirm: the report becomes reviewed, and the test account's
   profile (web and a phone) shows no bio, the edit field empty.
2. The same as a BDE moderator (`MODERATE` in a BDE) of one of that account's spaces: PASS when the bio is erased.
3. The same as a BDE moderator of ANOTHER BDE's spaces: the button is not drawn; a direct call answers the typed
   403 `MODERATION_OUT_OF_SCOPE` and the bio stays.
4. A body carrying a `bio` field answers 400 `BIO_ERASURE_TAKES_NO_TEXT` and the bio stays.

Delete this file on PASS. The journal row and the notice are NOT part of this reading: they are
[the journal](p2-every-moderation-act-is-journaled-for-its-peers.md) (1.8.6) and
[the notice](p2-a-moderated-person-is-told-which-place-acted.md) (1.8.7).
