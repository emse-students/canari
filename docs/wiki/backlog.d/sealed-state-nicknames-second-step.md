## P2 - sealed community state: the nicknames, as their own step after the names

target: 1.12.6

Owner, 2026-12-16 ([decision](../decisions/2026-12-16/the-sealed-state-hides-names-from-the-server-only.md)): nicknames are sealed too, in a second step, after the community, salon and roles names. Design and every decision: [sealed nicknames](../protocols/sealed-nicknames.md), [decision](../decisions/2026-12-27/sealed-nicknames-record-per-member-and-the-report-carries-the-text.md).

**Built (N1, 2026-12-27; N2 above):** the device understands the record (`state1:nickname:<workspace>:<member>`, its body, `NameStateScope`), the clear revision column (`channel_members."nicknameRev"`, migration 259, served as `rev`), and a nickname REPORT carries the text its reporter's device shows (`content_reports."carriedText"`, served to a community's moderators and the platform queue only once the plaintext is gone, cleared with the report and with its version). Nothing sealed is written yet. The integration spec of the carry runs against PostgreSQL in CI only (not run on the builder's machine, whose Docker would not start).

**Left, in the names' order ([the steps](../protocols/sealed-nicknames.md#the-order-of-the-steps-the-names-order-the-same-reasons)):**

- **N2 is built (server half 2026-12-30, device writers 2026-12-31, [as built](../protocols/sealed-nicknames.md#the-device-writers-as-built-n2-2026-12-31)); what remains of it is the switch.** `SEALED_NICKNAME_WRITER_ENABLED` is off until the lead flips it after a reading on dev (a moderator sets, the member clears, a record appears in `sealed_nickname_records` and opens on a second device). The floor carries N1 since 2026-12-29. The integration spec of the server half runs against PostgreSQL in CI only.
- **N3, the readers move to the device** (list, the `workspace.updated` event, the moderators' comparison of a carried text with the opened record); the plaintext stays written.
- **N4 with the names' E3 and E4:** the server stops serving the plaintext nickname, then a held migration nulls it, one stable later; counts read on dev first.

**Design point for N4 (found 2026-12-27):** `ModerationService.assertReportableNickname` keeps `m.nickname IS NOT NULL` in its WHERE. Once the server holds no plaintext that test is false for every version, so EVERY nickname report would be refused with the 404 `CONTENT_NOT_FOUND`. At that step it must become a check that tells a SEALED version (plaintext gone, a sealed record or a revision above zero stands) from a CLEARED one (a member's own clear also stamps `nicknameSetAt`, so a fabricated subject naming it must stay refused). The rest of the report path is already keyed on the version, not the plaintext (`nicknameReportVersionShownSql`). The community-nicknames integration spec files its second reporter while the plaintext is still shown for exactly this reason: extend it with a report filed after the plaintext is dropped when the check changes.
