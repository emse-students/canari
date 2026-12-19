# An admin or maintainer arms their own pull requests, and no account is named in the workflow (owner, 2026-12-19)

**Owner, 2026-12-19:** *"il faudrait que les admins puissent avoir le droit ? Je n'aime pas le fait de
hardcoder des trucs"*; asked whether every admin of the repository, and not one named account, may
merge without another person's approval, the answer was *"Oui, tout admin comme moi"*.

## The rule

- **No account name is written in the arming workflow.** `MAINTAINER_LOGIN` is gone; a maintainer is a
  repository ROLE (`admin` or `maintain`, `MAINTAINER_ROLES`), read live from
  `collaborators/<author>/permission` (`role_name`).
- A pull request whose AUTHOR has one of those roles arms itself when it is ready (not a draft), with no
  label and no approval, exactly as the owner's always did. The `Maintainer approval` status the ruleset
  requires is posted green for it (`exempt`): the author's own role is the maintainer's approval.
- **Why no label for them.** Every lead and worker pull request in this repository is opened as a draft
  and armed by taking it out of draft; requiring the label of an admin would have broken that gesture
  for no gain. The label stays the gesture of everyone else (write role): label AND a maintainer's
  approval of the last commit.
- An approver who is an `admin` may have pushed to the branch (the 2026-12-17 exception, now by role
  and not by login); a `maintain` approver who pushed still does not count.
- Unchanged: Dependabot and the App's refresh arm themselves; a fork is never armed by the workflow;
  a pull request touching the owner's files is never armed; a write or triage author is judged as before.

## Fails closed

A role that cannot be read (API error) is treated as NOT a maintainer and logged at `::error::`: the
pull request then needs the label and an approval like any contributor, and the step never arms on a
guess. Pinned by `arm-auto-merge-app.test.sh` (B37, with a mutation) and `maintainer-approval.test.sh`.

## The exemption covers the branch, not only its author (review of #5041)

A write-role collaborator can push a commit to an admin's open pull request. An exemption read from the
author alone would bless that commit unseen: the `synchronize` run would post `Maintainer approval`
green on the new head and re-arm. So the exempt verdict also reads `pulls/<n>/commits` and requires the
author AND the committer of EVERY commit to be a maintainer by role (or `web-flow`, GitHub's own
commits); a commit with no linked login is foreign. Otherwise the pull request takes the contributor path
(label AND a maintainer's approval of the last commit). Any read error (commits, a role) is not exempt
and logged at `::error::`. The role and the branch are judged ONCE, by the approval step, which hands
`exempt` and the head it judged to the arming step, so the two cannot disagree.

## Risk, stated

Any admin or maintain-role account now merges its own pull request on a green `CI passed`. That is the
owner's intent; the set of such accounts is the repository's role list, so granting `maintain` is now
also granting self-merge.

Charter: principle 7 (simplicity) - one rule read from the repository, no list to edit by hand.
