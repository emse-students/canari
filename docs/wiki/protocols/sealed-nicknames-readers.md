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

## What N4 must still settle (found while building N3)

- **A device learns of a record only at a list read.** A nickname is sealed AFTER its plaintext write answered, and nothing announces the record (the names have `workspace.state.written`). While the plaintext is served this loses nothing; once it is not, N4 needs a record-written signal or a re-read on a revision the held records do not reach.
- **A reader-side authority check.** The device checks who minted a record only against the session's endorsement, never that this author MAY write that record at that revision (a self-write is a reset only, a moderator anything). While the plaintext is served that costs nothing; before N4 drops it, a reader must refuse a record whose minter was neither the member (reset) nor a moderator at that revision, or a stale demoted writer's record would name people.
- The two items already named in [the entry](../backlog.d/sealed-state-nicknames-second-step.md): `assertReportableNickname` and the nickname heal.

## Tests

`openedNicknames.test.ts` (the rule at, above and below the revision; no member id; no record; the reset; the identity note), `nicknameReader.test.ts` (opening, the swap, the `isReset` lie and the counter floor, a record of another community, forged and erased minters, ask once under its own key, bad rows, failed read, writer off), `nicknameActions.test.ts` (list, sealed reset, old server, missing record, tie release, event against held records, the comparison's four verdicts), `NicknamesPanel.svelte.test.ts` (the labelled lines). Mutations run: removing the `isReset` check, sharing the ask key, dropping the behind test, dropping the tie release and ignoring the erased marker each fail a named test.
