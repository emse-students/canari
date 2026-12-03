## P2 - Reading owed - a hidden comment: the post owner's hide, its restore, and the five-report auto-hide

target: 1.8.6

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
