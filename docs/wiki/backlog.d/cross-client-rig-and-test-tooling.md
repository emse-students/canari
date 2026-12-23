## P2 - Cross-client rig and test tooling

target: 1.12.4

Open findings about the instrument ([cross-client-harness-findings](../cross-client-harness-findings.md)); the whole test tooling is being reformed (owner, 2026-10-18, [WP-TEST-TOOLING-REFORM](../decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md)).

### P3 - ADM-11 and ADM-12 still end PASS-DIRTY on a web seat's startup lines (read 2026-12-22, `1.12.2-alpha.4`)

Run again against dev after the classifier change of #5185: both rows' assertions PASS (the card for the seat that is not an ask, the new device reading a message after the Accept), but the verdict is PASS-DIRTY for W6 (176 unexplained debug and log lines of a seat starting up: `[BatchGate]`, `[GROUP_LABEL] first sight`, `[STATE] reading the opened state`, `[MLS-HOST] capability=...`) and for W9's discovery lines (`[DISCOVERY] Placeholder ... created`, `[MLS] externalJoin ... not built: a new person enters a group conversation by a member's Add`). The classifier has to name these startup decisions, or the row has to read a clean window; until then the verdict is a hand read.

### P3 - RM-5 still ends PASS-DIRTY on lines that are not its own (read 2026-12-23, `1.12.2-alpha.7`)

Its assertions PASS in all three orders (`together`, `kick-first`, `between`) since the closing step counts only the devices the run loaded and one leaf per recorded seat, and the key-group `admit_refused` lines are named. The verdict is still PASS-DIRTY: the seats' own startup debug lines, and the server debug lines of whatever else runs on the shared dev in the same window (mail rounds, key-package peeks, profile batches), are read as unexplained. The classifier has to name them, or the row has to read a window narrowed to its own communities; same shape as the ADM-11 and ADM-12 entry above. **Next step for the closing check:** it compares a leaf COUNT with the server's seats; once an alpha carries `window.__canariMlsLeaves`, compare the leaf identities with those seats one by one (the group's 23 rows were 12 of the subject, 11 stale pending among them, and 11 of the other accounts).

### The iOS rig adapter (#1284-#1286, #1290, #1291, #1303): no board row has a verdict on the iPhone yet

Each board row needs its mechanical port to the iPhone. O3 and O6-O11 change phone state (airplane mode, force quit, reboot, reinstall) and wait for a dedicated session; the Return key was never pressed; `pymobiledevice3` is on no PATH (the env var `PYMOBILEDEVICE3` points to it). Order: [cross-client-ios](../cross-client-ios.md#what-is-owed).

### P2 - FIVE rows watch a responder heal a device that no longer needs one (HEAL-NEW-11/-12/-15, MULTI-9; 2026-09-06/07)

The rung needs a fixture that puts the subject in "owed a Welcome" rather than "holds a seat"; the window that returned once on 2026-09-08 is unexplained ([measurements](../protocols/campaign-measured-defects.md#five-rows-watch-a-responder-heal-a-device-that-no-longer-needs-one-2026-09-06-2026-09-07)).

### P2 - ONE NAMED STARTING POINT, reachable at every granularity (asked 2026-08-25)

Not built: one exported, idempotent entry point with an asserted postcondition (on `/chat`, unlocked, no overlay, mounted, deployed bundle), PIN typed only if the gate is up, a logged reload repair on web, A1 excluded. Of 23 sampled runners 15 assert nothing at their start. Contract: [the harness findings](../cross-client-harness-findings.md#one-named-starting-point-at-every-granularity-asked-2026-08-25).

### P2 - Run the epoch-fork row MULTI-11 once on a build carrying `window.__canariMlsEpochs()`

The row is built (`tools/cross-client-harness/archive/multi.mjs`, verdict `epochForkVerdict` in `epochfork.mjs`). Run it with W1 and A1 on dev and a build carrying the hook: `bun archive/multi.mjs --only 11` from the harness directory. PASS = both devices `observable` and `clean`; `VACUOUS` means the build has no hook; a `FAIL` names the forked device and its group. Delete this entry once the row has been run once.

### P3 - MULTI-9 cannot pass on a healthy estate: its precondition is a pending device, and none stays pending (2026-10-22)

A new device reached `active` in 107 ms, so there was no window to send into and the row recorded `VACUOUS`. The row needs a way to hold a device `pending` (a held Welcome or a stopped responder) before it can say anything.

### P3 - The checks-at-commit shape is carried to the four other repos, and the CI-only list shrinks (2026-11-15)

Canari has the shape ([cicd](../cicd.md#checks-at-commit-at-push-and-in-ci-only)); three things are left:

1. **Sky, MiGallery, Portail-etu and Le Cercle** keep their own hooks. Carry the same shape (one scope script and one command script that CI and the tracked hooks both call, a pre-push that merges `main` first, `core.hooksPath` on a tracked directory) once it has run here for a release ([ecosystem-convergence](../ecosystem-convergence.md#6-the-gates-and-whether-anything-runs-them)).
2. **Three CI-only jobs** (`test-miconnect-blueprints`, `compile-android-app`, the PostgreSQL integration specs; `JOB_TIERS` in `.github/scripts/local-ci.sh`) move to the push tier the day each is measured green on Windows and Linux, or keep their reason in `JOB_TIERS`.
3. **`deploy-rolling.test.sh` does not run under Docker Desktop** (one `ConnectionRefused` in 44502 POSTs across 450 reloads). Its DNS-name control (`v3m -> v3d`) asserts a failure ordered only by `sleep 2` and a fixed caller loop, so a quiet machine can miss it (one CI run did, 2026-11-13). Fix: make the witness event-ordered (hold one call open on the old replica through `rolling-fixture/api.mjs`, then stop that replica). Then read the `ConnectionRefused` case.

### P3 - TWO out-of-tree directories are both called `canari-harness`, and a decoy `names.mjs` sits in the one the harness does not read (2026-09-04)

Lead work on the lead's workstation: merge the directories or delete the decoy `names.mjs` (both hold credentials and Chrome profiles). The directory the rig does NOT read still holds the decoy, two stale test-account files, three `.meta` stubs and the Play Console service-account key the play-vitals tooling DOES use (**MOVE it, never delete it**). The preflight prints `rig state: <STATE_DIR>` first ([table](../cross-client-harness-findings.md#two-out-of-tree-directories-are-both-called-canari-harness-2026-09-04)).

### P3 - WP-T7, the test-tooling reform's last step: the rig change, one campaign session with its re-runs

Done: the inventory (#2129), the ten byte-identical spec copies ([7.2](../test-suite-reform.md#72-the-declared-copies-deleted-2026-10-21)), the frontend desk items ([7.3](../test-suite-reform.md#73-the-frontend-desk-items-2026-10-21)). Left: WP-T7, the rig change, taken as one campaign session with its re-runs.

### P3 - three DM/salon contract pairs owed on the rig (user, 2026-09-27: one contract for a salon and a conversation; re-read 2026-11-11)

The same row run on a DM and on a salon, plaintext asserted on both: right after a membership change, a sender's first message, a new device. Only `NOTIF-2` / `NOTIF-19` exists as such a pair ([board](../cross-client-testing.md)). Part of the test-tooling reform.
