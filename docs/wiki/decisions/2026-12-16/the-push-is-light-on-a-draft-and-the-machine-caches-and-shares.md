# The push is light on a draft, the machine caches what it generates and runs two heavy checks, and work goes in fewer pull requests (owner, 2026-12-16)

**Context.** Every `git push` ran `local-ci.sh` (13 to 17 locally runnable jobs) and the heavy ones
queue behind ONE machine-wide slot. With about ten worktrees pushing, a push waited up to two
hours. Measured per push: `frontend-generated` (WASM and protobuf generation) about 360 s, redone in
every worktree. This revises the push-tier decisions of 2026-11-15 and 2026-11-16 ([checks at
commit, at push, and in CI only](../../cicd.md#checks-at-commit-at-push-and-in-ci-only)): those
decided WHAT a push runs; this decides it by the pull request's state, and makes the expensive part
shared. Four choices were asked (AskUserQuestion) and a fifth ("Des PR moins souvent ?") agreed.

1. **A shared cache for generated artefacts.** The WASM is built once per machine and copied into
   every worktree that asks for the same inputs: keyed by a content hash of EXACTLY its inputs (the
   three crates, the toolchain pin, the installed rustc, wasm-pack, wasm-bindgen and wasm-opt versions, the text of the
   build recipe, the platform). No clock, no TTL; a store is a temp directory atomically renamed,
   every entry carries a manifest of file hashes that a restore verifies, so a partial or corrupt
   entry cannot be served and a key mismatch cannot serve stale output. Located outside every
   repository. The protobuf bindings are not cached (seconds, and they depend on the installed
   `node_modules`); bun's own install cache is already machine-wide, so `node_modules` is not
   linked here.
2. **A draft pushes light.** A branch with an open DRAFT pull request, or none yet, runs the checks
   that take seconds (path rules, whole-tree scans, ratchet, lockfile and Tauri guards, the
   services' typecheck, the linter and formatter). The full tier (WASM, svelte-check, the vitest the
   range reaches) is owed ONCE, before the pull request is marked ready, and a ready pull request
   (or a state that cannot be read) pushes full. The enforcement is `local-ci.sh ready`, which runs
   the full tier on the exact commit then runs `gh pr ready`, and `local-ci.sh ready-check`, which
   exits 0 only when the full tier passed on HEAD. GitHub CI still runs every job on every pull
   request, and the commit tier is untouched. Never `--no-verify`.
3. **Two heavy checks at once, if the machine can take it.** The slot capacity is derived from the
   hardware (one slot per 8 logical cores and 12 GiB, at most 2), measured here at 16 logical cores
   (8 physical, Ryzen 7 7800X3D) and 31 GiB, so 2. `CANARI_MACHINE_SLOT_CAPACITY` overrides it.
4. **Fewer pull requests (owner, 2026-12-16, "Des PR moins souvent ?", agreed).** Batch work into
   fewer pull requests: one branch per area (for example one for the mail client) instead of one per
   small fix, and make the review fixes of one review round in ONE push. Each push has a fixed
   local-CI cost, and parallel pull requests on one file conflict (`MailCompose.svelte` was edited
   by seven at once).

Mechanism and numbers: [cicd](../../cicd.md#the-push-is-light-on-a-draft-and-the-wasm-is-built-once-per-machine-2026-12-16).
