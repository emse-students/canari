## P2 - Test rig: re-run several scenarios to confirm fixes, and bring the iPhone and the other repos to the same tooling

target: 1.12.6

Open findings about the instrument ([cross-client-harness-findings](../cross-client-harness-findings.md)); the whole test tooling is being reformed (owner, 2026-10-18, [WP-TEST-TOOLING-REFORM](../decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md)).

### P3 - ADM-11 and ADM-12: run again to confirm the classifier now reads them PASS (built 2026-12-27)

The web seat's startup decisions (`[BatchGate]` rounds, `[STATE] reading the opened state`, `[GROUP_LABEL] first sight`, `[MLS-HOST] capability=`) are named in `STARTUP_DECISION_NARRATION`, the new person's `externalJoin ... not built` line in the fresh-device list, and ADM-11/12's W9 window now reads that list (`classify-selftest.mjs` pins each line and its controls). Owed: one run of `bun archive/admitcard.mjs` against dev; if a line is still unexplained, name it the same way. Delete this entry when the verdict reads PASS.

### P3 - RM-5: one run to confirm the classifier and the server partition (built 2026-12-31)

The salon rows' seats now name their own overlay-stack and startup decision lines (`SEAT_BOOT_NARRATION`, pinned in `classify-selftest.mjs` with controls), and the row's server window is partitioned by the row's own users (`serverWindowSubjects`: a line naming only other users is reported under `foreign`, never gating). Owed: one run of `bun archive/salon.mjs --row RM-5` against dev; a line still unexplained is named the same way (a server line naming NO user, for example a mail round, is infrastructure and still has to be classified by shape). GRP-8's own lines were not touched. **Blocked on an alpha:** the closing check compares a leaf COUNT with the server's seats; once an alpha carries `window.__canariMlsLeaves`, compare the leaf identities one by one (the group's 23 rows were 12 of the subject, 11 stale pending among them, and 11 of the other accounts). Delete this entry when RM-5 reads PASS and the identity comparison is built.

### P3 - The GRP rows moved onto the standing bystanders: one run to confirm (built 2026-12-27)

`archive/grp.mjs` (GRP-1 to GRP-10; every roster count reads `BYST` above its old value), `del.mjs`, `del1.mjs`, `read.mjs` READ-10 and `notif17b.mjs` now create their groups from the two standing bystanders, as GRP-8 and `healrevoke.mjs` already did. Syntax and import checks pass; no row was run. Owed: one run of `bun archive/grp.mjs`, `del1.mjs`, `read.mjs --only 10` and `notif17b.mjs` against dev; fix a count that is off by the bystanders, then delete this entry.

### The iOS rig adapter (#1284-#1286, #1290, #1291, #1303): no board row has a verdict on the iPhone yet

Each board row needs its mechanical port to the iPhone. O3 and O6-O11 change phone state (airplane mode, force quit, reboot, reinstall) and wait for a dedicated session; the Return key was never pressed; `pymobiledevice3` is on no PATH (the env var `PYMOBILEDEVICE3` points to it). Order: [cross-client-ios](../cross-client-ios.md#the-observables).

### P2 - The "owed a Welcome" fixture and the starting point are built: runs and the runner adoption are left (built 2026-12-31)

- **Fixture** (`pendingfixture.mjs`, [README](../../../tools/cross-client-harness/README.md)): `bun archive/healnew.mjs --row 11|12|15 --owed` holds the fresh device's own commits through the amber-alone window; `bun archive/roster.mjs --row 9 --hold-pending` holds the owner client's commits so MULTI-9 has a pending device to send into (in that mode it no longer waits for the group or the activation before the peer sends). Pure parts pinned by `pendingfixture-selftest.mjs`. **Owed: one run of each of the four rows with its flag, against dev.** Readings to take: whether holding the device's own commits stalls a heal that needs one (the HEAL-NEW rows release the hold when the late responder is in place, to bound that), and whether `confirmEnrolment` under a hold still reports `enrolled` (MULTI-9).
- **Starting point** (`startpoint.mjs`, `bun startpoint.mjs --device W1`): the entry point with an asserted postcondition. **Left, by rule 33:** every runner calling it (15 of 23 sampled assert nothing at their start) and `run.mjs`'s preflight becoming that contract per device change what each row's start reads, so they are taken as one campaign session with the re-runs (WP-T7 below). Contract: [the harness findings](../cross-client-harness-findings.md#one-named-starting-point-at-every-granularity).

### P2 - Run the epoch-fork row MULTI-11 on the phone half (A1), the web half is read

The row is built (`tools/cross-client-harness/archive/multi.mjs`, verdict `epochForkVerdict` in `epochfork.mjs`). **Web half PASSED 2026-12-23** on `1.12.3-alpha.2`, which carries `window.__canariMlsEpochs()` (W1, W2, W3: 48, 50 and 48 groups, none behind, ahead or unknown; [campaign page](../cross-client-campaign-1-4-1.md#multi-11-2026-12-23-web-half-pass-the-phone-half-still-owed)). The row pairs W1 with A1 (the Mi 9T) and A1 was not available: run `bun archive/multi.mjs --only 11` from the harness directory once the phone is free and an alpha is installed on it. PASS = both devices `observable` and `clean`; `VACUOUS` means the build has no hook; a `FAIL` names the forked device and its group. Delete this entry then.

### P3 - The checks-at-commit shape is carried to the four other repos, and the CI-only list shrinks (2026-11-15)

Canari has the shape ([cicd](../cicd.md#checks-at-commit-at-push-and-in-ci-only)); three things are left:

1. **Sky, MiGallery, Portail-etu and Le Cercle** keep their own hooks. Carry the same shape (one scope script and one command script that CI and the tracked hooks both call, a pre-push that merges `main` first, `core.hooksPath` on a tracked directory) once it has run here for a release ([ecosystem-convergence](../ecosystem-convergence.md#6-the-gates-and-whether-anything-runs-them)).
2. **Three CI-only jobs** (`test-miconnect-blueprints`, `compile-android-app`, the PostgreSQL integration specs; `JOB_TIERS` in `.github/scripts/local-ci.sh`) move to the push tier the day each is measured green on Windows and Linux, or keep their reason in `JOB_TIERS`.
3. **`deploy-rolling.test.sh` does not run under Docker Desktop** (one `ConnectionRefused` in 44502 POSTs across 450 reloads). Its DNS-name control (`v3m -> v3d`) asserts a failure ordered only by `sleep 2` and a fixed caller loop, so a quiet machine can miss it (one CI run did, 2026-11-13). Fix: make the witness event-ordered (hold one call open on the old replica through `rolling-fixture/api.mjs`, then stop that replica). Then read the `ConnectionRefused` case.

### P3 - TWO out-of-tree directories are both called `canari-harness`, and a decoy `names.mjs` sits in the one the harness does not read (2026-09-04)

Lead work on the lead's workstation: merge the directories or delete the decoy `names.mjs` (both hold credentials and Chrome profiles). The directory the rig does NOT read still holds the decoy, two stale test-account files, three `.meta` stubs and the Play Console service-account key the play-vitals tooling DOES use (**MOVE it, never delete it**). The preflight prints `rig state: <STATE_DIR>` first ([table](../cross-client-harness-findings.md#two-out-of-tree-directories-are-both-called-canari-harness)).

### P3 - WP-T7, the test-tooling reform's last step: the rig change, one campaign session with its re-runs

Done: the inventory (#2129), the ten byte-identical spec copies ([7.2](../test-suite-reform.md#72-the-declared-copies-deleted-2026-10-21)), the frontend desk items ([7.3](../test-suite-reform.md#73-the-frontend-desk-items-2026-10-21)). Left: WP-T7, the rig change, taken as one campaign session with its re-runs.

### P3 - three DM/salon contract pairs owed on the rig (user, 2026-09-27: one contract for a salon and a conversation; re-read 2026-11-11)

The same row run on a DM and on a salon, plaintext asserted on both: right after a membership change, a sender's first message, a new device. Only `NOTIF-2` / `NOTIF-19` exists as such a pair ([board](../cross-client-testing.md)). Part of the test-tooling reform.
