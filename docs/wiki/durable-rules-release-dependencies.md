# Dependency update and advisory rules

Dependabot opens the update pull requests and a ceiling table (`.github/scripts/lib/ceiling.sh`) decides which ones this repository has a gate for. The hazards here are absences: a datastore major that CI cannot see, an update job that stops silently, an advisory nobody acts on. Read this page before you pin, override, suppress or auto-merge a dependency.

## Where the code is

- `.github/dependabot.yml` (ecosystems, groups, `update-types`).
- `.github/scripts/lib/ceiling.sh` and its tests `ceiling.test.sh`, `dependency-ceiling.test.sh`.
- `.github/scripts/lib/audit-trees.sh`, `.github/workflows/code-analysis.yml` (the audit and its scoped ignores).
- `.github/scripts/tests/dependabot-cargo-reach.test.sh`, `.github/scripts/lib/cargo-dirs.sh`.
- `infrastructure/docker-compose.prod.yml` (the image pins and named volumes the ceiling reads).

## Rules

### Datastores and the ceiling

- **A datastore major is the one failure CI structurally cannot see.** Because every gate (`make run-ci`, the boot probe, every compose stack) starts from an EMPTY volume, so green proves the new major can create a fresh cluster and says nothing about the cluster production HAS (PostgreSQL 18 refuses a 15 data directory). The ceiling refuses a major bump of every third-party image that mounts a named volume, and compares against the major production runs, read from the compose file.
- **The ceiling's list is derived from the population it guards, not typed.** Because a name-based allowlist fails by an absence that no review sees. `ceiling.test.sh` reads `docker-compose.prod.yml` and demands an arm for every third-party image mounting a named volume, so the next stateful service is covered by whoever declares it.
- **For a Docker tag the NAME is the only reliable discriminator.** Because `15-alpine -> 18-alpine` is not a semver comparison, so Dependabot reports an empty `update-type`, and a "refuse every major" rule would call it unclassified and let it through.
- **Keep the arm as narrow as the hazard.** An on-disk format is stable within a major, so `redis 8.8 -> 8.10` cannot meet the failure and must not be frozen (that turns "silently moving" into "silently ageing"). Fail closed when either major is unreadable, and let a stateless image through even across a major (it mounts no volume, so no old data can be refused).
- **A comment asserting a rule is not the rule.** Because the ceiling's comments claimed "refuses any major" while `update-type` was parsed and used for nothing but a log line. Test the behaviour.

### Overrides, advisories and what holds them

- **Write an `overrides` pin as `^x.y.z`, a floor, never a bare version.** Because an exact pin is also a ceiling: it blocked the fix for the next advisory in the same package while both transitive ranges admitted the fixed release. When an advisory names a package you already override, read the override FIRST; it is likelier the cause than the manifest that merely mentions the package.
- **CodeQL alerts are the lead's to fix, or to dismiss with a written reason (owner, 2026-11-02).** Because an alert nobody answers is noise that hides the next real one, and a dismissal without a reason cannot be audited.
- **An alert is not an actor, and Dependabot's two halves are separate switches.** Because vulnerability alerts can be on (they print the line on push) while `automated-security-fixes` is off, so no security pull request is ever opened and the advisory looks handled. Check both, per ecosystem, with one `gh api` call; the answer is not in `dependabot.yml`.
- **The `update-types` restriction quietly becomes the security policy.** Because security updates ignore it only when the feature that issues them is enabled; until then a conservative version-update rule (for example the `cargo` production group limited to `patch`) decides which security fixes may arrive.
- **Do not hand-patch a lock file in place of fixing the mechanism.** Because `cargo update -p <crate> --precise` also adds and drops unrelated crates, a resolver-wide change on a target only compilation can verify. Fix the mechanism and let the gated update ship the bump.
- **A dependency graph that stops moving looks exactly like one with nothing to update, so its reach is asserted.** Because Dependabot materialises a temp checkout of manifests and lockfiles only, with no build script, so a manifest that declares `links` (the Tauri mobile plugin `tauri-plugin-customtabs` does) is refused and every cargo update in that directory dies silently, security ones included. The test derives the blocked set (declared directories, every `path =` dependency, manifests declaring `links`) and compares it to a pinned one. Enforced by: `dependabot-cargo-reach.test.sh`. See [cicd](cicd.md#and-a-manifest-can-make-a-whole-directory-invisible-to-dependabot).
- **Do not remove a `links` key to unblock Dependabot.** Because `links` is what exposes a build script's metadata to dependents, so removing it can drop a plugin's native half in a build that stays green.
- **An advisory with no in-range fix is a reachability question, and a suppression asserts its own premise.** Check the module shape before an override: the fixed `decode-uri-component` 0.5.0 is ESM-only while `query-string@7` is CommonJS, so forcing it would trade a theoretical denial of service for a certain `ERR_REQUIRE_ESM` at boot. The question is whether the vulnerable code is reached at all (the same one `cargo tree -i` asks of a crate).
- **Scope an ignore to the ONE service and the ONE advisory, and assert the premise in the same step.** Because an ignore applied to the whole audit loop hides the same finding in services nobody examined, and an ignore on a premise nothing checks is a hole with a comment over it. The `minio` ignores live in `audit-trees.sh`, and `code-analysis.yml` fails the day `minio` starts parsing a query string or the measured call site disappears. Enforced by: `audit-trees.test.sh`.

## See also

- [cicd](cicd.md#dependency-updates-and-the-auto-merge-that-ships-them) - the update flow and the auto-merge.
- [cicd](cicd.md#the-table-is-derived-because-its-failure-mode-is-an-absence-2026-09-01) - why the ceiling table is derived.
- [backlog](backlog.md).
