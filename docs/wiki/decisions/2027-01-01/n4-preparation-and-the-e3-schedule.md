# Sealed nicknames: the N4 preparation, and when E3 comes (2027-01-01)

Taken by the lead during the owner's absence, reversible, on the builder's recommendation. Charter
principle 1 ([Nos principes](../../../principes.md)): what names a member is part of the
conversation, so nothing may stop serving the plaintext before the device can do without it.

## What is decided

1. **A record-written signal for nicknames.** `workspace.state.written` carries `kind: 'nickname'`
   and the member row id (`memberId`), ids only, to every member of the community, published after the
   nickname confirm commits (so only while `SEALED_NICKNAME_WRITER_ENABLED` is on). Rejected: a
   re-read at list time only (a device would learn of a record at its next list, which is the gap N4
   may not have).
2. **A re-seal from the latest answer, not a heal.** A nickname edit that meets an unended earlier
   write of the SAME member ends `earlier-unended` (as amended in 3b; `retry-later` is this write's own
   kept intent and keeps nothing); it is kept as the member's wanted nickname (the latest plaintext
   answer wins) and sealed when the resume ENDS the earlier write. No timer, no loop, no
   `mirrored` origin. Rejected: a heal from the plaintext (it would sign a word the server chose).
3. **A reader-side authority check, weaker than a roles history, accepted.** The device applies a
   record only when its ENDORSED sender is the member and the record is a reset, a CURRENT moderator
   (`channel.moderate`, `channel.manage` or `workspace.manage`), or no longer a member of the
   community (as amended in 3b; the erased marker skips nothing). Moderators come from the community detail answer now served (members and role grants),
   because the sealed roles record carries labels, not grants. Why weaker is accepted: see
   [the readers page](../../protocols/sealed-nicknames-readers.md#n4-preparation-built-2027-01-01).
3b. **Amended the same day after the deep review (lead, reversible):**
   - A record whose writer is NO LONGER A MEMBER of the community stands (logged at info with that reason), like an erased one; a writer who is a CURRENT member with no grant, not resetting themselves, is the real contradiction (refused; how it is said is in the points below). The check uses the ENDORSED sender (the session's `senderId`), never the server's clear minter column, and the erased marker skips nothing.
   - An unreadable or unknown roster is a transport failure: nothing but a self-reset is applied THIS read, logged at WARN, retried at the next read (no timer).
   - The re-seal follows the WRITER's own word: a distinct outcome `earlier-unended` (an earlier write of this member is journaled, this one was not started) keeps the wanted nickname; `retry-later` (this write's own intent is kept) keeps nothing, the resume owns it. One write per entry at a time, with an end heard meanwhile acted on once.
   - No verdict is final against a HELD roster (an unknown roster, a writer it does not list, one it lists without a grant: each may be stale): nothing is said, nothing is merged (a null merge would erase a record), and ONE coalesced list-level read fetches a fresh roster to judge. This is the one exception to "no roster fetch per signalled write". Against a fresh roster it is a WARN, not an error, because the reader cannot tell a demoted moderator from a member who never held a grant.
   - A one-member merge made after a list read's records request started survives that read's hold (merge marks taken before the request).
   - The signal path reads ONE member's record (`GET .../nickname-records?memberId=`) and judges its writer against the roster the device ALREADY HOLDS; with none held it applies nothing (warned), never fetching. **No store of members and their role grants existed on the client**, so one was made (`communityRoster.ts`) and is filled by the list-level read (from the community detail answer), reset at sign-out.
3c. **The wanted nickname is durable (built the same day, reversible).** The in-memory entry of 2 and
   3b left a follower tab's edit, a killed app and a write that failed before journaling unsealed. It
   is now kept per account with the text sealed under the device key, and the resume seals it; the
   end-of-intent listener is gone. Not a heal: it holds only this account's own answered edits.
4. **E3 is scheduled one stable after the `1.12.5` floor, after the E2c production flip.** It does not
   ship before both.

All three code parts ship behind the existing nickname switch and change nothing while it is off.
