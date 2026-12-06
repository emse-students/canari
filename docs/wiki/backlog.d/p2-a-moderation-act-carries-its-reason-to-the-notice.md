## P2 - a hide and a delete carry no reason, so their notice names the place alone

target: 1.9.0

Found building [the notice](../moderation-and-blocking.md#the-notice-of-a-moderation-act-decision-14-built-2026-12-06)
(2026-12-06). Owner decision 14 says the person is told the REASON when one was given: the journal row
holds it (`reason`) and the notice draws the code and the moderator's words, but only a mute reaches it -
`POST /api/posts/:id/hide`, `DELETE /api/posts/:id` and `DELETE /api/moderation/comments/:id` take no
reason, so those notices say which place acted and nothing more.

**The change.** An optional `reason` (one of the code list of `frontend/src/lib/moderation/reasons.ts`,
plus optional free text) on those three routes, validated like the mute's, passed to
`journalModerationAct` as `reason: '<code>: <text>'` (the shape `splitReason` reads); the moderation
page's hide, delete and comment-delete controls ask for it with the same reason dialog the report uses
(`ReportReasonDialog`), the reason staying optional so an urgent removal is never blocked on a form. The
journal tab shows it for its peers already.

**Proof.** A spec per route that a given reason lands on the journal row and on the notice, and an absent
one leaves both empty; a client test that the dialog's choice is sent.
