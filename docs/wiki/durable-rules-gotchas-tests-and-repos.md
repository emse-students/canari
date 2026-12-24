# Tooling, CI and test traps (second set)

This page lists traps that make a build, a lint run, a push or a test report something untrue about the code. Read it before you change a lockfile, a linter setup, an install script, an integration test that waits on the database, or a cross-client check. The first set of traps is on a sibling page; the rules here are the shell, package, lint and test ones.

## Where the code is

- Lint and format: `oxfmt.json`, `frontend/oxvelte.config.json`, `scripts/install-oxvelte.sh`, `scripts/run-oxvelte.sh`, `frontend/package.json` (`lint`).
- Lockfile checks and dependency updates: `.github/scripts/checks.sh` (`lockfile-version`), `.github/dependabot.yml`.
- Shell tests: `.github/scripts/tests/deploy-env.test.sh`, `.github/scripts/tests/canari-prune-scope.test.mjs`.
- Lock-wait helpers: `apps/social-service/src/common/lock-wait.it-fixture.ts`, `apps/chat-delivery-service/src/testing/lockWait.ts`.
- Cross-client rig: `tools/cross-client-harness/launch.mjs` (`killBrowser`, `closeBrowser`), `tools/cross-client-harness/chat.mjs` (`openSite`).

## Rules

### Data, secrets and pushes

- **Never use a live credential as a debugging input; reach for the observable instead.** Because a secret pasted into a probe leaks through its output and logs.
- **Read a push's exit status from a redirected log, never from a pipe or a background wrapper.** Because `git push ... | sed; echo $?` reports the last stage, and a background wrapper reports its own exit, so a rejected push looks like success. Write `echo "PUSH_EXIT=$?"` into the log after redirecting.
- **Fetch and check divergence before every push.** Because other agents push the same `main`, and a backgrounded push (the hooks make it slow) hides a non-fast-forward rejection.
- **Treat `http.version=HTTP/1.1` and a larger `http.postBuffer` as things to try on `Empty reply from server`, never as the known fix.** Because one success without a control run does not say which setting, or whether either, helped.
- **Write a commit message through a heredoc or `git commit -F file` in Bash, never a PowerShell here-string.** Because the quoting differs and the message arrives mangled.
- **Keep commit signing on (SSH, globally).** Because every commit is shown as Verified; do not disable it.
- **Anything copied verbatim into the repository goes into `oxfmt.json` `ignorePatterns` in the same commit that copies it.** Because the pre-commit hook formats every `.json`, and it re-printed the two emoji datasets (`static/emoji-data-*.json`, `emojiSvgNames.json`) larger, which broke the byte-identity gate and grew a file every user downloads. Enforced by: the byte-identity check in `frontend/src/lib/utils/emojiCatalog.test.ts` or `emojiData.test.ts` (not confirmed which).

### Detached and privileged work

- **Put the redirection inside the `sh -c` when detaching privileged work: `sudo -S -p "" -- sh -c "setsid --fork script </dev/null >/dev/null 2>&1"`.** Because `sudo -S` reads the password from stdin, so a `</dev/null` on the `sudo` call itself defeats the authentication.
- **A launcher must report whether the thing launched.** Because `;` after a failed `sudo` still prints the success line; a missing log file was the only true signal.
- **Run work that restarts the transport you are connected through detached (`setsid --fork`) and leave a verdict behind.** Because the restart kills the command mid-way, and the verdict is evidence, not an exit code: for a tunnel host that is `Registered tunnel connection` in the journal, then an HTTP code from the front door, since a daemon being up is not the site being up.
- **Exercise the fallback route before the operation.** Because an untested fallback is not one.

### Time, timezones and Windows

- **A database timestamp is two hours behind the wall clock a test wrote down: convert, never change the server clock.** Because Postgres stores UTC and the production host runs `Europe/Paris`. See [testing-methodology](testing-methodology-environment-traps.md#environment-traps-that-read-as-application-bugs).
- **Pass `newline='\n'` (or write bytes) when a Python script writes a file on Windows.** Because text mode rewrites every line ending and the diff hides it. See [development](development.md#editing-files-from-a-script-on-windows).
- **Compile Android Rust from Windows as the only local check of `#[cfg(android)]` code, and read it as proof of compilation only.** See [development](development.md#compiling-android-rust-from-windows).
- **Git Bash rewrites a leading-slash argument into a Windows path: pass `MSYS_NO_PATHCONV=1 bun ... --route /posts`, or run from PowerShell.** Because the program receives `C:/Program Files/Git/posts` and cannot tell; the malformed URL aborted a Rust WebView app. When a tool behaves impossibly under Git Bash, print the argument it actually received first. A boundary that cannot unwind owes a `Result`, not an `unwrap`.
- **Check `git ls-files -s` after adding any script, and invoke scripts as `sh path/to/script`, never relying on the executable bit.** Because `core.fileMode` is false on Windows, so a local `chmod +x` is never recorded (`100644`), the gate passes locally and fails in CI with exit 126. A bind-mounted Windows container reports every file as executable, so a local container run does not catch it.
- **`oxfmt` has no `endOfLine: "auto"`: pin `eol=lf` in `.gitattributes`.** Because otherwise `format:check` fails on Windows for files nobody touched. Enforced by: `.gitattributes` (`* text=auto eol=lf`) and `oxfmt.json` (`endOfLine: "lf"`).
- **Fence an example that must stay unformatted as `text`.** Because `oxfmt` also formats code inside markdown fences, and rewrites a `ts` block into the form the prose says it replaces.

### Lockfiles, packages and versions

- **A caret is a range; only the lockfile says which binary a tool is. Ask every lockfile.** Because a tool whose version varies by directory is a gate whose verdict varies by directory.
- **Hold the `lockfileVersion: 1` invariant by pinning the writer, not by never writing the lockfile.** Because Dependabot cannot read v2, and bun 1.4 or later writes v2 for a lockfile created from nothing. `bunx --bun bun@1.3.14 install` regenerates v1 (and `configVersion: 1`), the version Dependabot bundles, and a newer bun then accepts it under `--frozen-lockfile`. Enforced by: the `lockfile-version` check in `.github/scripts/checks.sh`.
- **Before recording that something cannot be done, name the tool you would need and go look for it.** Because two failed attempts are two tools tried, not an impossibility.
- **Regenerating a lockfile is paid deliberately, with every gate re-run, never as a side effect of an unrelated install.** Because it re-resolves the whole dependency tree.
- **What a build uses, the manifest declares.** Because a package present only as an optional peer (for example `@types/node` via vite) typechecks by accident until an update resolves it away, giving a red pull request unrelated to the failing update. The mirror also holds: delete a dependency that nothing imports, since it only generates update pull requests.
- **Pin a tool installed from a branch to a commit sha, and read the installed revision back from cargo's own `.crates2.json`.** Because `cargo install --git` without `--rev` tracks the default branch, so two machines hold different binaries and disagree about the same file. oxvelte has no registry release and no usable tag. Enforced by: `scripts/install-oxvelte.sh` (`OXVELTE_REV`).
- **A CI cache of a cargo-installed tool carries the record (`~/.cargo/.crates2.json`) with the binary, and its key names the revision.** Because a key naming only a version restores whichever binary was built first, and a cache without the record rebuilds the tool every job. See `.github/workflows/ci.yml`.
- **Let a tool's own build fail and name its requirement instead of copying its requirement into an install-script guard.** Because the copy goes stale once: a `MIN_RUST_VERSION` guard refused a toolchain that built fine.

### Lint, config and build output

- **Prove a lint rule fires in every file kind it is meant to cover, or use another mechanism.** Because oxlint's `no-restricted-imports` fires on `.ts` but oxvelte does not apply it inside a `.svelte` `<script>`, where almost every icon import lives, so a rule on the minority of files reads as a guarantee.
- **Prove a lint scope by planting a violation (an unused variable, a `debugger`, an `eval`) in the directory.** Because a clean run looks identical whether a directory is clean or not read at all. Lint and format deliberately do not take the same scope: `oxfmt` at `.` inside a NestJS package fails on markdown code blocks.
- **Measure a tool's config by moving the file aside, never by dropping its `--config` flag, and check the file count in the summary line.** Because oxvelte, oxlint and oxfmt auto-discover the config in the working directory, so with and without the flag read the same file.
- **Establish that a config changes no verdict before deleting it, and keep one that does.** Because a config copied from a previous linter can disable a recommended rule that the new linter really enforces; the disabled rule's findings are logged as their own item, not swept into a cleanup.
- **Before deleting a build or asset-pipeline step, diff its output declaration by declaration and check the replacement on the platform that runs it.** Because removing the PostCSS wrapper also removed autoprefixer, which was writing most of the `-webkit-backdrop-filter` declarations, so glass surfaces would lose their blur on Safari with a green suite.
- **A green typecheck dates from the last time the types were re-derived.** Because a type can stay true only through a compatibility shim (a Svelte 4 class-shaped `icon` prop type kept compiling against a deprecated package's shim), and fails when the shim leaves.
- **Delete the dead thing, then read the compiler: what it reports newly dead is the true extent of the deletion.** Because a dead symbol has callers (itself), so no caller search finds what only it used; a warning that surfaces afterwards is part of the same task. The same holds for a deleted route, entity or feature flag.
- **When you grep for a tool, include the form it takes as an argument.** Because a tool is named wherever a process is spawned (`spawn('npm', [...])`), not only at the head of a shell line, and the empty result looks like a clean repository.

### Shell and test hygiene

- **Feed `grep -q` a here-string (`grep -q PATTERN <<<"$text"`), never a pipe, under `set -o pipefail`.** Because `grep -q` exits at its first match, the writer takes SIGPIPE, and `pipefail` fails the pipeline on some runs only. `grep -c` or `|| true` hide the signal instead of removing the cause. A test that fails on some runs and not others is reporting its own shape. Enforced by: `.github/scripts/tests/deploy-env.test.sh`.
- **A teardown is not an assertion: report and step over a cleanup the platform refuses (EBUSY), re-throw any other errno.** Because Windows can hold a closed sqlite file, and a failure after all tests passed blocked every push.
- **Establish a precondition where it is used, not once at import.** Because a directory that vanishes under a running process is never recreated, so every write then fails for the rest of the process's life. When the operation is idempotent and cheap, `mkdir -p` next to the write.
- **Mock a fire-and-forget call (`void f().catch(log)`) and assert it.** Because it swallows its own rejection, so an unmocked module reaches the real host and nothing fails.
- **Never assert a wall clock in a test; two isolated browser contexts are two devices.**
- **Never write a literal date where it must out-rank a sliding window; write the relation, derived from the moving bound (`Date.now() - 60_000`).** Because a hard-coded floor is true until a day nobody chose and then goes red on an unrelated commit. See [chat](frontend/modules/chat.md).

### Integration tests that wait on a lock

- **A server-side proof must be about your own sessions: name the pool (`extra.application_name`, on the pool and on every raw client that may wait) and probe `application_name = $1`, never the whole database.** Because suites share one database (a schema each), so another suite's waiting session satisfies your probe when run in parallel.
- **Every lock-wait probe goes through the one helper (`lock-wait.it-fixture.ts` in social-service, `testing/lockWait.ts` in chat-delivery) and keeps only its own scoping.** Because a hand-written loop is how unbounded ones came back. The two copies are compared as code.
- **A wait ends on what the server says, each round a real query, never a sleep, and a wait that never comes fails with a message, never a jest timeout.** Because a pause "long enough" is a clock; the message says the operation settled first (an event) or what the bounded reads saw.
- **A test that needs the count itself, or must release a lock first, passes `onAbsent: 'return'` and must assert the result (`outcome: 'waiting'`).** Because an ignored result lets a wait that never came pass.
- **Keep the read bound (`LOCK_WAIT_READS`, 2,000) below jest's 60 s integration budget.** Because at 30 ms per read it still ends first; a longer bound brings the bare timeout back.
- **Probe an advisory lock key that is unique to the run (a fresh uuid for the workspace or association id).** Because advisory locks are database-wide, so a fixed id is safe only while no other suite reuses it.

### Cross-client rig

- **A check asking what survives a restart uses `closeBrowser` (a user quitting), never `killBrowser` (a crash).** Because a forced kill loses `localStorage` and IndexedDB writes still waiting for the asynchronous commit to disk, so the check measures the flush interval. `killBrowser` stays the right instrument for crash checks. Enforced by: `tools/cross-client-harness/launch.mjs`.
- **A navigation helper relative to the current document must refuse a document that has none.** Because `location.origin` is the string `null` on `about:blank`, so `goto` navigated to `null/chat` and every later assertion read a page the check never opened; use `openSite`, which spells the site. Enforced by: `tools/cross-client-harness/chat.mjs`.
- **State which backend a client is talking to, measured from its own requests, before believing a result about absence.** Because the test accounts and history live on the local estate; a client pointed at dev legitimately shows no conversations. A release APK carries the dev origin, a debug one `localhost:8081` through the reverse tunnel.

### Docker cache and cleanup

- **Bound a cache that is rewritten on every run by SIZE (`--max-used-space`), never by age, and sweep tagged images with an allowlist that keeps the rollbacks.** Because an `until=168h` prune matches nothing when every record is younger, and `image prune` removes only dangling images, so a pipeline that tags every build never has any. Related: `.github/scripts/tests/canari-prune-scope.test.mjs`.
- **Read `RECLAIMABLE` in `docker system df`, never the sum of `SIZE`, and re-measure `df` after each step.** Because images share layers, so the sizes are not additive.
- **Execute the shipped fix block itself rather than an equivalent one-off command.** Because a one-off that works leaves the shipped block unproven.

### Other repositories

- **Backend lint needs `bun install` in the app directory.** Because bare `oxlint` and `oxfmt` read the repo-level configs from there.
- **MiConnect 2FA remembers the device for 8 hours; if the CAS page stalls after Esup Auth accepts, go back and reload instead of looping.**
- **Portail is an SPA (`ssr = false`); `data-export/` holds personal data and is never committed; Sky's French UI keeps its accents and straight apostrophes.**

## See also

- [testing-methodology](testing-methodology-environment-traps.md#environment-traps-that-read-as-application-bugs)
- [development](development.md)
- [cicd](cicd.md#checks-at-commit-at-push-and-in-ci-only)
- [ecosystem-convergence](ecosystem-convergence.md#11-the-cross-repo-convergence-plan-repo-by-repo)
- [cross-client-testing](cross-client-testing.md)
- [cross-client-harness-findings](cross-client-harness-findings.md#do-not-change-the-instrument-that-found-the-abort)
- [frontend/architecture](frontend/architecture.md)
