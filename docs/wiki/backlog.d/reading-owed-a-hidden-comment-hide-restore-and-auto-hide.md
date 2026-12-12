## P2 - Reading owed - A hidden comment: the post owner's hide, its restore, and the five-report auto-hide

target: 1.10.1
reading-bucket: C
reading-also: D
reading-when: now
reading-fixtures: accounts A (author), B (writer), C (reader) on a seat each, a notified account for the bell, the Mi 9T and iPhone
reading-procedure: Only what is left: the phone repeat of items 1 and 3 (the owner's hide and its restore) on the Mi 9T.

_2026-12-12: owner rule (a) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the fifth-report auto-hide restored by a non-author moderator is dropped (only four non-author test accounts exist, five distinct reporters cannot be produced); rule (b): the iPhone repeat is dropped._

_2026-12-12: items 1 to 4 PASS on the web at the server and seat level, including item 4 with four inserted reporter rows and the fifth through a seat, and the publisher's refusal on an auto-hide ([verdicts](../device-readings-1-10-1-web-fixtures.md)). Left: item 5 (the bell) and the phone repeat of items 1 and 3._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built ([moderation-and-blocking](../moderation-and-blocking.md#a-hidden-comment),
decisions 5, 15 and 17 of [moderation-authority](../moderation-authority.md)): the author of a post, or a
`POST_AS_ASSO` holder for an association's post, hides another person's comment under it from the comment
row ("Masquer ce commentaire"); readers see "Commentaire masqué par l'auteur du post", its writer sees
nothing change, and the publisher (or a moderator) shows it again from the same row. Five pending reports
hide a comment the same way ("après plusieurs signalements").

Read on dev with three test accounts, on the web, then on a phone on a pre-release:

1. Account A posts; B comments (also once anonymously, if the post allows it). As A, hide B's comment: it
   becomes a grey line for a third reader C and for A's own other devices; A sees it whole, dimmed, marked
   "Masqué pour les lecteurs", with the show-again control. As B, the comment looks unchanged.
2. As C, the hidden anonymous comment shows no name; replies under a hidden comment stay.
3. A shows it again: C reads it normally. A has no hide control on A's own comments.
4. Five accounts report one comment: the fifth makes it a grey line "après plusieurs signalements"; A and a
   moderator may show it again.
5. A hidden comment's words are absent from the bell of whoever was notified of it (comment, reply,
   mention), and back after a restore. A fifth report's auto-hide is restored by a moderator, not by A.

**2026-12-02, `1.8.5-alpha.3`, web seats on dev ([sitting](../device-verification.md#the-web-and-dev-readings-of-2026-12-02-185-alpha3-seats-on-dev-and-read-only-production)): items 1 to 3 PASS, items 4 and 5 not producible, the phone owed.** A (platform admin, the post's author) hid the comments of two other accounts. The server serves a plain reader (a non-admin, non-moderator seat) the hidden comment with `hidden: true`, an EMPTY text and no name, and the page draws "Commentaire masque par l'auteur du post"; A's own second browser draws it dimmed with "Masque pour les lecteurs (par l'auteur du post)" and the writer's whole text; the comment's own writer sees it unchanged; a reply under a hidden comment stays shown. `restore` by A makes it read normally for the plain reader. A `hide` of A's own comment answers the typed 403 `COMMENT_HIDE_FORBIDDEN`. Seen on the way: a BDE moderator whose scope covers the comment reads it like the author (dimmed, with the label), as designed. **Not producible:** item 4 needs five distinct reporters who are not the author (the bench holds five test accounts, one of them the author); item 5's bell check and the anonymous-comment case were not taken. The phone reading is owed.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Web, dev, three test accounts A, B, C: re-read items 1 to 3 on the current alpha, adding B's ANONYMOUS comment (if the post allows). PASS: C sees a grey line with no name for the hidden anonymous comment, replies stay.
2. Item 4: seed five distinct reporter accounts on dev (create test accounts or reports through the API) none being the author. PASS: the fifth report makes a grey line "apres plusieurs signalements", A and a moderator can show it again.
3. Item 5: read the bell of a notified account: PASS the hidden comment's words are absent, back after a restore; a fifth-report auto-hide is restored by a moderator, not by A.
4. Phone: repeat items 1 and 3 on the Mi 9T (adb) and the iPhone 12; PASS the same lines and controls.

**Taken on dev, 2026-12-12.** Item 5 taken on dev: the bell row of the notified author carries the comment words, empty after hide, back after restore. Verdicts: [device-readings-1-10-1-web-fixtures-2](../device-readings-1-10-1-web-fixtures-2.md).
