## P2 - sealed community state: the nicknames, as their own step after the names

target: 1.12.6

Owner, 2026-12-16 ([decision](../decisions/2026-12-16/the-sealed-state-hides-names-from-the-server-only.md)): nicknames are sealed too, in a second step, after the community, salon and roles names. Design and every decision: [sealed nicknames](../protocols/sealed-nicknames.md), [decision](../decisions/2026-12-27/sealed-nicknames-record-per-member-and-the-report-carries-the-text.md).

**Built (N1, 2026-12-27):** the device understands the record (`state1:nickname:<workspace>:<member>`, its body, `NameStateScope`), the clear revision column (`channel_members."nicknameRev"`, migration 258, served as `rev`), and a nickname REPORT carries the text its reporter's device shows (`content_reports."carriedText"`, served to a community's moderators and the platform queue only once the plaintext is gone, cleared with the report and with its version). Nothing sealed is written yet. The integration spec of the carry runs against PostgreSQL in CI only (not run on the builder's machine, whose Docker would not start).

**Left, in the names' order ([the steps](../protocols/sealed-nicknames.md#the-order-of-the-steps-the-names-order-the-same-reasons)):**

- **N2, the table and the writers, OFF:** `sealed_nickname_records` (own table, `memberId` cascade, `isReset` clear column, pending then confirm, counter floor, an erased minter anonymised), its switch `SEALED_NICKNAME_WRITER_ENABLED`, the device writers; on only once `minClientVersion` carries N1 (the first release holding this PR).
- **N3, the readers move to the device** (list, the `workspace.updated` event, the moderators' comparison of a carried text with the opened record); the plaintext stays written.
- **N4 with the names' E3 and E4:** the server stops serving the plaintext nickname, then a held migration nulls it, one stable later; counts read on dev first.
