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
   write of the SAME member ends `retry-later`; it is kept as the member's wanted nickname (the latest
   plaintext answer wins) and sealed when the resume ENDS the earlier write. No timer, no loop, no
   `mirrored` origin. Rejected: a heal from the plaintext (it would sign a word the server chose).
3. **A reader-side authority check, weaker than a roles history, accepted.** The device applies a
   record only when its minter is the member and the record is a reset, a CURRENT moderator
   (`channel.moderate`, `channel.manage` or `workspace.manage`), or the erased marker (endorsement
   alone). Moderators come from the community detail answer now served (members and role grants),
   because the sealed roles record carries labels, not grants. Why weaker is accepted: see
   [the readers page](../../protocols/sealed-nicknames-readers.md#n4-preparation-built-2027-01-01).
4. **E3 is scheduled one stable after the `1.12.5` floor, after the E2c production flip.** It does not
   ship before both.

All three code parts ship behind the existing nickname switch and change nothing while it is off.
