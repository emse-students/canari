# A maintainer arms their own pull request

Taken by a maintainer with the admin role on 2026-12-19, after their own fix sat blocked on a
`Maintainer approval` status that nobody but the owner's account could clear. Mechanism:
[cicd](../../cicd.md#who-arms-a-pull-request-the-maintainer-and-dependabot-by-themselves-everyone-else-by-label-and-a-maintainers-approval-2026-12-16).
It touches the charter's principle 7 (simplicity: one rule, read from the repository) and narrows the
2026-12-16 rule that a second pair of eyes approves everything but the owner's account.

1. **Whoever may approve may merge their own.** A pull request whose author's repository role is one of
   `MAINTAINER_ROLES` (admin, maintain) needs no label and no approval: the `approval` step posts
   `Not needed: a maintainer's own pull request`, hands the verdict `exempt` to the arming step, and the
   pull request arms itself on a green `CI passed`, like the owner's and Dependabot's.
2. **Never a fork, and unreadable means not exempt.** A fork's author is never exempt whatever their
   role; a role that cannot be read is no exemption, the pull request then asks for an approval like a
   contributor's (said in the log).
   No login is named in the workflow: the owner's account is exempt because it is an admin, like any other.
3. **A maintainer may approve a branch they pushed to.** The pushers of a branch are no longer read: the
   rule existed so a maintainer did not review their own work, and a maintainer's own pull request now
   merges by itself, so it protected nothing (the owner's account had an exception for it, 2026-12-17).
4. **What does not change.** A contributor with write access still needs the label AND a maintainer's
   approval of the last commit. A pull request that touches the owner's files (the migration approvals,
   their judge, this workflow) is still NEVER armed by automation, whoever opened it: such a change is
   merged by hand.
5. **Why it is acceptable.** The ruleset still requires `CI passed`, and the approval was a second pair
   of eyes on a contributor's change, not a control on the maintainers, who can already push to their
   own branches, press the merge button and approve each other.
