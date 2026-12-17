# A fork's pull request is never armed; the approval status follows the last commit

Decision of 2026-12-17 (lead, on #4986), replacing the first design of that day (a fork armed by a
maintainer's label plus approval, then an allowlist of paths). Charter: principle 5 (community: a
student without write access contributes from a fork) and principle 7 (simplicity). Mechanism and the
read of the ruleset: [cicd](../../cicd.md#a-forks-pull-request-is-never-armed-the-approval-status-is-what-works-2026-12-17).

1. **Never armed.** A fork's pull request is never armed by the workflow, whatever its files or labels. A
   maintainer approves, then merges with GitHub's button or "Enable auto-merge".
2. **What the PR is for.** The required status `Maintainer approval` is posted for forks too (on their
   `pull_request_target` events, no checkout, nothing from the pull request interpolated), bound to the head
   it read. A push after an approval leaves the new head with no approving status, so an auto-merge
   enabled by hand waits for a new approval.
3. **Why the allowlist went.** Three reviews each found a path that weakens a gate through an allowed
   prefix (a guard helper, a shared snapshot); a list of safe paths is never complete. The label buys
   nothing on a fork: a maintainer approves anyway and the GitHub button is the same one click.
4. **The owner's-files guard stays for every author**; a maintainer's own auto-merge on a fork is left
   alone unless it refuses.
5. **The maintainer's duty**: approving means having read the tests and the scripts too, because they run
   in CI and later on our machines. **The gesture** (a fork's review event cannot post, the `labeled` event
   can): approve the last commit, THEN add the `ready-to-merge` label (off and on if present), wait for
   the status to turn green, merge with Squash or "Enable auto-merge". The label refreshes the status, it
   does not merge. Withdrawing: dismiss the review, then remove and re-add the label. The owner's own
   pull request from a fork needs another maintainer's approval.
6. **Unproven without a real fork**: the base token posting a status on a fork's head; the first fork pull
   request is the test.
