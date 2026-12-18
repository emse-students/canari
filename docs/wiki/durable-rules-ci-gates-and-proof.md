# Gates: proving a check can say no

A gate is a CI step, test, scanner or nginx rule that is supposed to refuse something. This page is for anyone adding or changing one, or trusting a green result. A gate that cannot see what it guards reports the same green as one that checked it, so every rule here is about proving the gate can fail, over the real population, on the real machine.

## Where the code is

- `.github/workflows/ci.yml`, `code-analysis.yml`, `ios.yml`, `android.yml`, `scheduled.yml`
- `.github/scripts/android-unit-tests.sh`, `.github/scripts/cargo-blocked-update-report.sh`, `.github/scripts/tests/`
- `frontend/src/lib/patchedDependencies.test.ts`, `frontend/src/lib/associations/serverProse.test.ts`
- `infrastructure/edge/mesh.conf` (the `auth_request` locations), `infrastructure/dev/version-gap.yml`

## Rules

### A gate must be able to say no

- **A gate is only a gate if it can say no: `auth_request` in front of an always-200 verifier cannot.** Because nginx treats any 2xx as permission granted, and the session verifier answers 200 with `x-logged-in: false` for a logged-out caller so pages can render signed out. Ask of every `auth_request` what its verifier returns for nobody, and check the endpoint's own guard. A bare-path probe settles nothing (a 404 on `GET /api/<thing>` only says no route sits there). Enforced by: `auth-request-coverage.test.mjs` fails CI on a route behind such a location with no guard and no declared reason.
- **A coverage map is only coverage if every entry yields something.** Because a scan that cannot see a tree (an Axum crate has no `*.controller.ts`; a location with no NestJS directory) returns an empty list and reads as covered. Assert that every declared source yields at least one item, as `serverProse.test.ts` does for each tree it walks.
- **A scanner that over-credits is worse than no scanner.** Because an under-credit is a noisy false alarm someone fixes, while an over-credit is a green run over an open route. Bound what you read by the thing you read (a handler ends where the next one's decorators begin; prose and comments are not code; a method's own name is not evidence of a check), and check the gate against a case you know is open before believing a pass.
- **A test command that matches no test exits 0, so "the suite runs" is proved by results, never by the exit code.** Because Gradle with no matching task (Tauri gives the Android module ABI flavours) reports `BUILD SUCCESSFUL` after running nothing. `android-unit-tests.sh` deletes the results directory first, then reads the JUnit XML and fails on no report or zero tests. A gate nothing reaches is not a weak gate, it is an absence that looks like one (same shape as `recipe-covers-tests`).
- **A test file nobody executes reads as coverage on every review.** Because a green suite says only that the files it found passed. Check the file count, not the colour.

### A gate is proved by running it for real

- **A gate proved on your own machine is not proved.** Because a local run can depend on files, paths or modes that only exist there (a generated file holding absolute paths into one machine's cargo registry; a script committed at mode `100644` which Windows cannot show). A new gate's first green must be a CI green, and until a real change has triggered it, `if:` path filters mean its tick may report nothing. Enforced by: `executable-bit.test.mjs` derives the set from the tree and requires every script invoked as `./x` to be recorded `100755`. It matches by name, not by chasing a working directory through variables, because a half-written shell interpreter answers "clean" when it loses track.
- **A gate is tested by running it over the real population, never by reading it.** Because only real inputs expose quoting and shape differences: run the gate's own unmodified loop body over every open pull request behind a `gh` shim that intercepts writes. Dependabot YAML-quotes a dependency name starting with `@` (so a `case` on `@nestjs/*` matches nothing), and an "update the requirement to permit the latest version" pull request carries no `update-type` trailer at all (so type-keyed logic reads an empty string). A retyped copy of the logic proves nothing about the file that runs.
- **A rehearsal is evidence only for the path it exercised.** Because a second environment loaded by dump-and-restore builds its cluster from empty, so it can never fail the way an in-place major upgrade fails. Before a rehearsal retires a gate, name the mechanism the incident used and show the rehearsal traversing it. `infrastructure/dev/version-gap.yml` declares each gap with the question it answers; only one of four kinds of evidence lifts a refusal. Enforced by: `dev-gap.test.sh`.
- **"I cannot observe it" is a claim about the interfaces you tried.** Because a mechanism that runs leaves evidence in places nobody thinks of as an interface (refs, journal lines, a running process). Enumerate what the mechanism writes before concluding one refused endpoint was the only way to look, and note that a hidden ref namespace answers empty, which proves nothing.

### Native builds and releases

- **A green run is not proof your file compiled.** Because the iOS project file is hand-maintained and a missing target membership still builds. Grep the log for `SwiftCompile` / `CompileC` on the file.
- **Bypassing `tauri ios build` means re-supplying what it does silently.** Because a raw `cargo build --release` of the static lib does not enable Tauri's `custom-protocol` feature, so `tauri-build` bakes `dev=true` and the app points at the Vite dev server (a black screen on any device). Pass `--features tauri/custom-protocol` explicitly (`.github/scripts/ios-libapp.sh`).
- **A manual `workflow_dispatch` run is the only way to compile native code from Windows, but "it ships nothing" is a property of the file today, not a law.** Because `ios.yml` and `android.yml` dispatch builds default to `publish: false` and gate every publishing step on it, and anyone can widen that gate. Re-read the `if:` on the publish steps before dispatching any release workflow.
- **A deferral written in a note is not a lock.** Because another session can cut the release you parked. Before repeating that something has not shipped, read `gh release list` and the run's log; the discriminator is the log line naming `tracks:` and `status:`, since a gated step that skips also reports a conclusion.

### Alerts and reports

- **A report's severity is a design decision, and red is only right for an anomaly.** Because a line its reader learns to skip hides the next defect: an open security alert is not supposed to exist, a Rust tree a patch behind is normal. `cargo-blocked-update-report.sh` splits the meanings: the issue says there is work, a red run says the reporter is broken, and nothing else turns it red. The issue is found by exact title and updated, never duplicated, and closed once the work is gone.
- **Changing a CodeQL `category` orphans every alert raised under the old one.** Because nothing re-analyses the old configuration, so those alerts can never auto-close and the alert list half-fills with entries that cannot clear. An explicit `category:` is right (`"/language:${{ matrix.language }}"` in `code-analysis.yml`: it is the identity of the analysis), but a category change owes a sweep of the alerts and dead analyses it orphaned, in the same change.
- **A patched dependency is keyed to one version, and any other version installs unpatched without a word.** Because bun's `patchedDependencies` applies nothing once the installed version moves, drops the entry from `bun.lock`, and `--frozen-lockfile` still passes. Every patch ships with `frontend/src/lib/patchedDependencies.test.ts` (key = installed version), a behavioural test of what it fixes, and `frontend/bun.lock` plus `frontend/patches/` in `ci.yml`'s frontend filter, since a gate whose trigger misses the lockfile is skipped by exactly the bump it guards.

## See also

- [cicd](cicd.md)
- [nginx](infrastructure/nginx.md#auth-subrequest)
- [testing-methodology](testing-methodology.md)
- [ecosystem-convergence](ecosystem-convergence.md#proving-a-pipeline-runs-without-the-api-that-would-have-said-so)
- [design-reference](frontend/design-reference.md#the-mechanism-two-clicks-per-tap-on-the-salon-list-and-the-first-one-disarmed-the-guard-2026-10-13)
- [backlog](backlog.md)
