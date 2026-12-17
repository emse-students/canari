# A fork's pull request merges by itself, with the same two keys

Decision of 2026-12-17, requested by the lead after #4973: the ruleset of `main` requires the commit
status `Maintainer approval`, and the arming job skipped forks, so a student's fork pull request could
only be merged with an admin bypass. Charter: principle 5 (community: a newcomer's first contribution
must work) and principle 7 (simplicity: one function judges everybody). Mechanism and the truth table:
[cicd](../../cicd.md#a-forks-pull-request-merges-by-itself-with-the-same-two-keys-2026-12-17).

1. **A fork is judged, not skipped.** On `pull_request_target` (base context) the same steps run:
   a maintainer's approval of the current head and the `ready-to-merge` label put on by a login with
   write access. No checkout, nothing from the pull request interpolated.
2. **The gesture is the label, put on by a maintainer after approving.** A review event from a fork
   carries a read-only token and no secrets, so it cannot post a status or arm; the job stays skipped
   for it. Approval after the label: remove and add the label. No timer, no `workflow_run`.
3. **Nothing is exempt for a fork**, the owner's login included.
4. **A fork may have armed only an allowlist of paths** (lead, after the security review of #4986; first reading, `.github/` alone, was too narrow: `scripts/`, `tools/`, `infrastructure/`, the Makefile, hooks, Dockerfiles and build scripts run in trusted contexts). Anything else is not armed, never refused: the approval still posts its status and a maintainer merges with the button. The list and why each prefix is narrowed are in [cicd](../../cicd.md#a-forks-pull-request-merges-by-itself-with-the-same-two-keys-2026-12-17). The second security review (same day) closed the gates: tests only ADDED, `frontend/src/test/`, ratchet, allowlist and baseline files, `package.json`, tsconfig and oxlint config, decisions and durable rules, svg, and the files tools import are refused; exclusions are matched lowercased. `edited` is not listened to (argued there).
5. **Open and unproven without a real fork**: the status on a fork's head, the label payload, and the
   App's arming of a cross-repository pull request. The first real fork pull request settles them.
