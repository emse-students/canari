# Sealed nicknames, N3: the readers move to the device

Third step of [sealed nicknames](sealed-nicknames.md#the-order-of-the-steps-the-names-order-the-same-reasons) (built 2026-12-31), in the names' order ([E2](sealed-names-slice-e2.md)): the plaintext is still written and still the fallback, and only WHICH text a reader shows moves to the device. Charter principle 1 ([Nos principes](../../principes.md)): what names a member is part of the conversation. Nothing here changes what the server holds or serves, so it needs no server change and no floor.

## The one rule

`resolveNickname` (`utils/graine/openedNicknames.ts`, pure, import-free): the opened record names the member **only where its `basedOnPlainRev` is at or above the plaintext revision** of the entry being shown; otherwise the plaintext does. The plaintext stays without a member id or a revision (an older server omits both: unknown is never read as 0), without a record (seed not held, record not opened, writer off, read failed), and where the record is behind (a plaintext-only change passed it: the platform admin's clear, a departing member's row). A sealed reset (`null`) names the member as having no nickname. A record that wins with a text unlike the plaintext of its own revision is said once per member and revision (`diverges`): no honest writer makes one.

## The reader

`nicknameReader.ts` reads `GET workspaces/:id/nickname-records` and opens each row through `openSealedRow`, the names' own checks extracted from `stateReader.ts` (counter never backwards, one counter one session, session stored for this text and community, endorsed minter, record opens, then noted). What is specific, each proved in `nicknameReader.test.ts`:

- **The clear `isReset` must agree with the sealed text.** The server lets the member a record names write only a reset and decides it from the column it cannot compare with the sealed text, so a device refuses a disagreeing row, accuses it and does not note it (it never advances the counter floor).
- **An erased minter** (`[deleted]`, the erasure's marker) is vouched for by the session's endorsement alone; any other row minter must equal the endorsed sender.
- **Its own ask-once ledger key** (`nickname:<community>`): the names' read prunes the community's key by the sessions ITS answer names, which would free every nickname ask. `forgetStateAsks` clears both.
- **A bad row never stops the next**, and a failed or malformed read answers null and holds nothing: the plaintext stays. What opened is held per community (`holdOpenedNicknames`) and forgotten when the community leaves the device (`forgetWorkspaceRepairState`) or at sign-out.

## The three readers

1. **The member list** (`loadCommunityNicknames`): the records are read beside the list, in one wait; each entry goes through the rule. A record that differs from a plaintext this device already holds for the SAME version (same date and setter) releases that held text first, because the register ranks a tie by the text itself and the answer would otherwise depend on the order two devices saw them in.
2. **The `workspace.updated` event** (`applyCommunityNicknameEvent`): resolved against the records the last read held. A fresh plaintext write is ahead of any sealed record (the record is sealed after the answer), so its event shows the plaintext, which is the rule working, not a gap.
3. **The moderators' comparison** (`checkReportedNickname`, `NicknamesPanel`): only a text the REPORTER carried (`textSource: reporter`) is compared with the record this device opened for the member (the report is taken to name the version shown, which the member's current revision identifies). Three outcomes, each a labelled line, never silent: `confirmed` on this device, `differs` (the device's own copy is shown instead, a sealed reset reads as "already changed"), `unchecked` (no seed, no record, a record behind: the carried text is shown as the reporter's word). A text the server holds itself needs no check.

**A limit, stated:** the member id and revision the comparison uses come from the server's LAST statement (a list entry or an event), so "the report names the version shown" is assumed, not proved: a server that serves a stale or steered revision can make a record look current or behind. The check is evidence for a moderator, never a verdict; `unchecked` is the honest answer when the device cannot tell.

## N4 preparation (built 2027-01-01)

[Decision](../decisions/2027-01-01/n4-preparation-and-the-e3-schedule.md), taken by the lead during the owner's absence. Three parts, all inert while `SEALED_NICKNAME_WRITER_ENABLED` is off:

- **The record-written signal.** `SealedNicknameWriterService.confirm` publishes `workspace.state.written` with `{ workspaceId, kind: 'nickname', memberId }` (`announceNicknameRecordWritten`, ids only, every member, best effort after the commit). The client hands it to `refreshCommunityNicknames` (coalesced: one list read in flight, one queued), which re-reads the list and the records. **Old clients** log an unknown `kind` at error and drop the frame; that cannot happen before the switch is flipped, and the lead flips it past the floor.
- **The re-seal.** `sealNicknameState` keeps the latest plaintext answer per member as the wanted nickname; a `retry-later` leaves it wanted and `resumeStateWrites` tells the gesture when it ENDS an earlier nickname write (`setNicknameIntentEndedListener`), which seals the wanted one then. One seal per end, never a loop, never a timer; a wanted nickname of another account is dropped.
- **The authority check** (`nicknameAuthority.ts`, applied by `loadCommunityNicknames` before the records are held). A record is applied only if its minter is the member and the record is a reset, a current moderator, or the erased marker. **Weaker than a roles history, on purpose:** the sealed roles record carries labels, never grants, so moderators are read from the community detail answer served now, not as they stood at the record's revision. Costs, accepted: a moderator demoted after an honest write has that record refused (the member shows no nickname until a current moderator or the member rewrites it: a name is lost, never forged); a server lying about roles can make its chosen account look like a moderator, which it can already do today by serving the plaintext; an unreadable moderator list refuses every record a self-reset does not cover (fail closed). A roles history is the answer if either cost shows.

**Still for N4 itself:** `assertReportableNickname` and the journal's `hadNickname` (the entry), then the server stops serving the plaintext behind E3's floor.

## Tests

`openedNicknames.test.ts` (the rule at, above and below the revision; no member id; no record; the reset; the identity note), `nicknameReader.test.ts` (opening, the swap, the `isReset` lie and the counter floor, a record of another community, forged and erased minters, ask once under its own key, bad rows, failed read, writer off), `nicknameActions.test.ts` (list, sealed reset, old server, missing record, tie release, event against held records, the comparison's four verdicts), `NicknamesPanel.svelte.test.ts` (the labelled lines). Mutations run: removing the `isReset` check, sharing the ask key, dropping the behind test, dropping the tie release and ignoring the erased marker each fail a named test.
