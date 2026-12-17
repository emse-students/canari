## P2 - sealed community state: the nicknames, as their own step after the names

target: 1.12.0

Owner, 2026-12-16 ([decision](../decisions/2026-12-16/the-sealed-state-hides-names-from-the-server-only.md)): nicknames are sealed too, in a second step, after the community, salon and roles names.

A nickname is edited by the member it names AND by a moderator, is dated by the server for ordering,
and a report makes a moderator read its text on the SERVER (`community-nicknames.service.ts`,
`ReportedNickname`). So the step must: seal the nickname as a state record on the community group; make a
REPORT CARRY the nickname concerned (the reporter's device opens it and sends the text with the report),
so moderation keeps working with the server holding only ciphertext; keep the server's ordering on a
clear revision column; and leave the plaintext in place until its readers moved, as the names do. It
starts only once the names' E2 readers have shipped. Design in
[sealed-names](../protocols/sealed-names.md#slice-e1---the-design-2026-12-16-revised-after-review-e1a-built-2026-12-16-e1b-waits).
