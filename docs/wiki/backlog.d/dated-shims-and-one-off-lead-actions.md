## P3 - Dated shims and one-off lead actions

target: 1.12.4

### P3 - reset dev to the seed after the `1.9.0` stable, then re-enrol the bench devices

Decided by the owner on 2026-12-07 ("Remise à zéro après la 1.9.0"): dev holds months of test conversations and broken groups. `1.9.0` is out. Left, in order:

1. Run `scheduled.yml`'s `dev-reset` job on demand ([the reset](../infrastructure/dev-environment.md#the-reset-and-what-it-keeps)); it truncates dev back to the fictional seed. Dev holds no production data (since 2026-10-16), so nothing more is needed to approve it. Do it when no reading is in progress.
2. Re-enrol the bench: the Mi 9T and the rig's web seats sign in again (the iPhone 12 re-enrolment is dropped, 2026-12-24: not detected), set their PIN, and one DM per pair proves the MLS state is new.
3. Delete this entry in the pull request that records the reset.

### P3 - revisit the `DEVICE_REVOKED` refusal that carries no reason, on 2026-12-31

Once no server without migration 040 can answer, the accusing wording about an older server in `classifyRevokedDeviceRefusal` goes; the safe reading (an unexplained `DEVICE_REVOKED` is the owner's) stays. Measure first that every estate runs 040, then remove. Details: [legacy-compatibility](../legacy-compatibility.md#revisit-2026-12-31---a-device_revoked-refusal-that-does-not-say-who-revoked-the-device).

Done 2026-12-24: the LIVE branches of the four archive shims dated 2026-11-13 and 2026-11-15 ([legacy-compatibility](../legacy-compatibility.md#2026-12-24---the-live-branches-of-four-shims-removed-the-replay-branches-stand-until-2027-02-14)). Their REPLAY branches (`remove_reaction`, `read_receipt` ids, an undated `pin`/`unpin`, a row with no `sender_device_id`) wait for 2027-02-14: the history trim runs per write and a quiet key lives up to 90 days past its last write.
