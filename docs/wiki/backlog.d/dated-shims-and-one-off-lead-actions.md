## P3 - Dated shims and one-off lead actions

target: 1.12.1

### P3 - reset dev to the seed after the `1.9.0` stable, then re-enrol the bench devices

Decided by the owner on 2026-12-07 ("Remise à zéro après la 1.9.0"): dev holds months of test conversations and broken groups. `1.9.0` is out. Left, in order:

1. Run `scheduled.yml`'s `dev-reset` job on demand ([the reset](../infrastructure/dev-environment.md#the-reset-and-what-it-keeps)); it truncates dev back to the fictional seed. Dev holds no production data (since 2026-10-16), so nothing more is needed to approve it. Do it when no reading is in progress.
2. Re-enrol the bench: the Mi 9T, the iPhone 12 and the rig's web seats sign in again, set their PIN, and one DM per pair proves the MLS state is new.
3. Delete this entry in the pull request that records the reset.

### P3 - revisit the `DEVICE_REVOKED` refusal that carries no reason, on 2026-12-31

Once no server without migration 040 can answer, the accusing wording about an older server in `classifyRevokedDeviceRefusal` goes; the safe reading (an unexplained `DEVICE_REVOKED` is the owner's) stays. Measure first that every estate runs 040, then remove. Details: [legacy-compatibility](../legacy-compatibility.md#revisit-2026-12-31---a-device_revoked-refusal-that-does-not-say-who-revoked-the-device).

### P3 - give the silent `groupNamed` statement's notice an id, then drop the id-less notice shim

The date (2026-12-15) and the floor (`1.12.0`) have passed, but requiring `messageId` on `SystemEventContext` was tried on 2026-12-21 and REFUSED: a silent `groupNamed` statement (`mkSystem`, no id) that changes the name shown draws a rename notice with no id, in `systemMessageHandler.ts` and `historySystemEvents.ts`, and a required id would drop it. First derive that notice's id from the statement (as `channelInviteMessageId` does for an invitation card), with a test that live and replay write one row; then make `messageId` required and drop `parsed.messageId || undefined`. Details: [legacy-compatibility](../legacy-compatibility.md#2026-12-15---a-visible-system-notice-with-no-message_id).
