## P2 - Cross-client rig and test tooling

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### The iOS rig adapter (#1284-#1286, #1290, #1291, #1303): no board row has a verdict on the iPhone yet


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

**What is built:** the iOS rig adapter (#1284-#1286, #1290, #1291, #1303)

**The reading that closes it:** **NO board row has a verdict on the iPhone yet**: each row needs its mechanical port; O3 and O6-O11 change phone state (airplane mode, force quit, reboot, reinstall) and wait for a dedicated session; the Return key was never pressed; `pymobiledevice3` is on no PATH (the env var `PYMOBILEDEVICE3` points to it). Order: [cross-client-ios](../cross-client-ios.md#what-is-owed)

### P2 - FIVE rows watch a responder heal a device that no longer needs one (HEAL-NEW-11/-12/-15, MULTI-9; 2026-09-06/07)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Open: the rung needs a fixture that puts the subject in "owed a Welcome" rather than "holds a seat"; the
window that returned once on 2026-09-08 is unexplained, so the entry stands
([measurements](../protocols/campaign-measured-defects.md#five-rows-watch-a-responder-heal-a-device-that-no-longer-needs-one-2026-09-06-2026-09-07)).

_Context, from the former backlog section "MLS state, device healing and delivery - the defects the campaign measured":_ Open entries only; each carries a title, what is left and a link. The measurements, recurrences and
refuted readings are on [campaign-measured-defects](../protocols/campaign-measured-defects.md), the
cold-start ledger on [history-reconciliation](../protocols/history-reconciliation.md).

### P2 - ONE NAMED STARTING POINT, reachable at every granularity (asked 2026-08-25)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Not built: one exported, idempotent entry point with an asserted postcondition (on `/chat`, unlocked, no
overlay, mounted, deployed bundle), PIN typed only if the gate is up, a logged reload repair on web, A1
excluded. Of 23 sampled runners 15 assert nothing at their start. Contract in
[the harness findings](../cross-client-harness-findings.md#one-named-starting-point-at-every-granularity-asked-2026-08-25).

_Context, from the former backlog section "The harness itself":_ Open findings about the instrument; the reasoning is on
[cross-client-harness-findings](../cross-client-harness-findings.md). **DECIDED 2026-10-18: the whole test tooling is reformed NOW, not after a wholesale rig change** (user: "on est a un nombre de test aberrant") - [WP-TEST-TOOLING-REFORM](../decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md); the "waits for a wholesale rig change" lines below are that reform's scope.

### P2 - Run the epoch-fork row MULTI-11 once on a build carrying `window.__canariMlsEpochs()`


**Run:** the rig of [tools/cross-client-harness](../../../tools/cross-client-harness/README.md) with W1 and A1 on dev and a build carrying the hook: `bun archive/multi.mjs --only 11` from the harness directory. PASS = both devices `observable` and `clean`; `VACUOUS` means the build has no hook; a `FAIL` names the forked device and its group. The reading is owed (needs the rig and the phone).

Built (2026-12-13): MULTI-11 in `tools/cross-client-harness/archive/multi.mjs`, a read-only row that calls `readEpochForks` on each device (conversations it is not using); its verdict is `epochForkVerdict` in `epochfork.mjs`, pinned by `archive/epochfork-selftest.mjs`; the MULTI phase lists it before MULTI-6 in `checks.mjs`. Background: [cross-client-harness-findings](../cross-client-harness-findings.md#no-row-can-tell-a-healthy-conversation-from-an-epoch-forked-one-2026-08-29). Delete this entry once the row has been run once.

### P3 - MULTI-9 cannot pass on a healthy estate: its precondition is a pending device, and none stays pending (2026-10-22)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

A new device reached `active` in 107 ms, so there was no window to send into, and the row recorded `VACUOUS`. That matches its only earlier verdict. The row needs a way to hold a device `pending` (a held Welcome or a stopped responder) before it can say anything. Until then it is a precondition the estate cannot create, not a verdict.

_Context, from the former backlog section "The harness itself":_ Open findings about the instrument; the reasoning is on
[cross-client-harness-findings](../cross-client-harness-findings.md). **DECIDED 2026-10-18: the whole test tooling is reformed NOW, not after a wholesale rig change** (user: "on est a un nombre de test aberrant") - [WP-TEST-TOOLING-REFORM](../decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md); the "waits for a wholesale rig change" lines below are that reform's scope.

### P3 - The checks-at-commit shape is carried to the four other repos, and the CI-only list shrinks (2026-11-15)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

The owner decided on 2026-11-15 that what a pull request checks is checked at commit and at push
([cicd](../cicd.md#checks-at-commit-at-push-and-in-ci-only)). Canari has it; three things are left:

1. **Sky, MiGallery, Portail-etu and Le Cercle** keep their own hooks. The same shape - one scope
   script and one command script that CI and the tracked hooks both call, a pre-push that merges
   `main` first, `core.hooksPath` on a tracked directory - is carried once it has run here for a
   release ([ecosystem-convergence](../ecosystem-convergence.md#6-the-gates-and-whether-anything-runs-them)).
2. **Three CI-only jobs could run on a workstation with Docker or an SDK, and were not measured
   there**: `test-miconnect-blueprints` (Authentik in Docker), `compile-android-app` (Android SDK
   and NDK) and the integration specs on PostgreSQL. Each moves to the push tier the day it is
   measured green on Windows and Linux, through `checks.sh`, or its reason stays in `JOB_TIERS`.
3. **`deploy-rolling.test.sh` does not run under Docker Desktop.** Two runs on the Windows
   workstation (2026-11-15) failed on two different cases - its DNS-name control saw no failure,
   then one `ConnectionRefused` in 44502 POSTs across 450 reloads - while CI's Linux engine is
   green. Whether the second is Docker Desktop's network or a gap a Linux run can also hit is
   unknown; the test runs again here the day that is answered.
   **The first of the two is a defect of the test, not of the machine.** The DNS-name control
   (`v3m -> v3d`) ASSERTS a failure, and gets one only when a call is queued on the old replica as
   its listener closes - ordered by a `sleep 2` before the release and the caller's fixed loop under
   Bun's 30 s address cache, nothing event-ordered. A quiet machine misses it as easily as a busy
   one, and one CI run already saw no failure (2026-11-13). The fix: make the witness event-ordered -
   a slow endpoint in `rolling-fixture/api.mjs` holds one call open on the old replica, the release
   then stops that replica, so the reset is certain. The failure line now prints the bad statuses and
   the call count. The second failure (one `ConnectionRefused` in 44502) is read after that.

### P3 - TWO out-of-tree directories are both called `canari-harness`, and a decoy `names.mjs` sits in the one the harness does not read (2026-09-04)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

**Lead work, on the lead's own workstation (the rig root is the lead's machine; reclassified 2026-12-07, no longer owed to the owner):** merge the directories or delete the decoy `names.mjs` (both hold credentials and Chrome profiles). The preflight prints `rig state: <STATE_DIR>` first ([table](../cross-client-harness-findings.md#two-out-of-tree-directories-are-both-called-canari-harness-2026-09-04)). **Re-read 2026-10-24 on the workstation:** the identity-provider database dumps are GONE (three 74-byte `.meta` stubs remain); the directory the rig does NOT read still holds the decoy `names.mjs`, two stale test-account files, those stubs, and the Play Console service-account key the play-vitals tooling DOES use (**MOVE it, never delete it**).

_Context, from the former backlog section "The harness itself":_ Open findings about the instrument; the reasoning is on
[cross-client-harness-findings](../cross-client-harness-findings.md). **DECIDED 2026-10-18: the whole test tooling is reformed NOW, not after a wholesale rig change** (user: "on est a un nombre de test aberrant") - [WP-TEST-TOOLING-REFORM](../decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md); the "waits for a wholesale rig change" lines below are that reform's scope.

### P3 - WP-T7, the test-tooling reform's last step: the rig change, one campaign session with its re-runs


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

The owner ordered the whole test tooling reformed ("on est a un nombre de test aberrant", 2026-10-18). Done: the inventory (#2129), the ten byte-identical spec copies deleted ([test-suite-reform 7.2](../test-suite-reform.md#72-the-declared-copies-deleted-2026-10-21)), the frontend desk items ([7.3](../test-suite-reform.md#73-the-frontend-desk-items-2026-10-21)). Left: WP-T7, the rig change, taken as one campaign session with its re-runs. Carried out of [the decision record](../decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md).

### P3 - three DM/salon contract pairs owed on the rig (user, 2026-09-27: one contract for a salon and a conversation; re-read 2026-11-11)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

The same row run on a DM and on a salon, plaintext asserted on both: right after a membership
change, a sender's first message, a new device. Only `NOTIF-2` / `NOTIF-19` exists as such a pair
([board](../cross-client-testing.md)). Rig work, part of the test-tooling reform
([WP-TEST-TOOLING-REFORM](../decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md)).
