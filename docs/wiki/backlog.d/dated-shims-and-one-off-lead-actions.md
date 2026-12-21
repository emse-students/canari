## P3 - Dated shims and one-off lead actions

target: 1.12.1

### P3 - reset dev to the seed after the `1.9.0` stable, then re-enrol the bench devices

Decided by the owner on 2026-12-07 ("Remise à zéro après la 1.9.0"): dev holds months of test conversations and broken groups. `1.9.0` is out. Left, in order:

1. Run `scheduled.yml`'s `dev-reset` job on demand ([the reset](../infrastructure/dev-environment.md#the-reset-and-what-it-keeps)); it truncates dev back to the fictional seed. Dev holds no production data (since 2026-10-16), so nothing more is needed to approve it. Do it when no reading is in progress.
2. Re-enrol the bench: the Mi 9T, the iPhone 12 and the rig's web seats sign in again, set their PIN, and one DM per pair proves the MLS state is new.
3. Delete this entry in the pull request that records the reset.

### P3 - revisit the `DEVICE_REVOKED` refusal that carries no reason, on 2026-12-31

Once no server without migration 040 can answer, the accusing wording about an older server in `classifyRevokedDeviceRefusal` goes; the safe reading (an unexplained `DEVICE_REVOKED` is the owner's) stays. Measure first that every estate runs 040, then remove. Details: [legacy-compatibility](../legacy-compatibility.md#revisit-2026-12-31---a-device_revoked-refusal-that-does-not-say-who-revoked-the-device).

### P3 - retire the `formDrafts` and `oidcPkce` client capability branches

Both flags are `true` on both estates and older than the `1.12.0` floor (PR #5113 retired the six others). `formDrafts` threads through the form create and edit pages, `draftCopies`, the draft resend and the layout, with many page tests; `oidcPkce` is on the login path and wants its own review. `presencePost`, `publishQueue` and `queuedWrites` are server-version conditions to check the same way. Details: [legacy-compatibility](../legacy-compatibility.md#entries-1120-retires-the-floor-raise-of-both-estates-2026-12-21).
