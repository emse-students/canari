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

## The exemption follows WHO PUSHED, not who the commits claim (review of #5041)

A write-role collaborator can push a commit to an admin's open pull request. Two designs were refused:

- **Reading the commits' author and committer logins** (the first fix): those logins come from the commit's
  e-mail addresses, which anyone can forge (a write user sets the admin's public noreply address as author and
  committer, or a GitHub noreply committer for `web-flow`). Metadata proves nothing about the pusher.
- **Reading the timeline after the fact**: measured on a real pull request, the `committed` events carry NO
  actor (only the commit's own author name), and `head_ref_force_pushed` has one only for force pushes. The
  repository events feed keeps 300 events for 90 days, lags and is not per pull request. No endpoint answers
  "who pushed this commit" later.

The one trusted signal is `github.event.sender.login` of the `synchronize` run the push raised (a run exists
for every push to a ready pull request). It is made DURABLE by a commit status the approval step posts, context
`Branch lineage`, on the head the event carries: `v1;m=<1|0>;p=<pushers>`. A push extends its parent's marker
(the event's `before`): `m` stays 1 only if the sender is a maintainer by role AND the parent was `m=1`;
a parent without a marker, an unreadable one or a sender whose role cannot be read gives `m=0`. A maintainer's
own `opened`, `reopened` or `ready_for_review` VOUCHES for the head as it stands (their gesture, as when they
open any pull request). A maintainer author is exempt only when the head's marker, made by the Actions bot, says
`m=1`; otherwise `lineage_lost` is handed to the arming step, which DISARMS what was armed and sends the pull
request down the contributor path (label AND another maintainer's approval, or the maintainer taking it out of
draft and back, which vouches again).

**Why a status survives what a label or a comment does not**: a commit status cannot be deleted or edited by
anyone, and only statuses whose creator is the Actions bot are read. A write user can post a status, but under
their own login, which is ignored. The absence of a proof is the safe state, so deleting something proves
nothing for the attacker. Chain breaks fail closed: two pushes in the seconds one run takes can leave the middle
head unmarked (GitHub keeps only the newest pending run), after which the pull request is not exempt until a
maintainer vouches again. A pull request that existed before this rule has no marker and needs one vouch.

**Stated limit**: a write-role user can still run a workflow from their own branch that posts a status as the
Actions bot, so a determined write user is not stopped by this (nor by the label and approval of 2026-12-16): the
trust granted with write access is the boundary, see [cicd](../../cicd.md). The alternative, requiring a verified
signature on every commit of an exempt pull request, would resist that too but would force every maintainer
and every agent to sign commits; it is NOT implemented and is the owner's policy call.

**The same flaw in the contributor path, fixed in the same way**: the rule "an approver who pushed to the branch
does not count" read the commits' logins too, so a maintainer could push under another name and approve their
own work. The pushers are now the senders recorded in the marker (union with the metadata as a floor), and a
marker or a commit list that cannot name them (more than 250 commits, which GitHub's list never returns; an
unreadable list; a marker that overflowed with `+`) excludes every non-admin approver.

**250-commit cap**: `pulls/<n>/commits` stops at 250 even paginated. The listed count is compared with
`pulls/<n>`'s own `commits`; a difference, or 250 and more, is overflow: the pushers are recorded as unknown, an
`::error::` is logged, and nothing is exempt on metadata. No other use of that endpoint exists in the workflow.

**The final arm and merge are bound to the judged head**: `enablePullRequestAutoMerge` carries
`expectedHeadOid` and the direct merge `--match-head-commit`, both the head the guard judged, so a commit pushed
after the verdict is never armed or merged by this run.

## Risk, stated

Any admin or maintain-role account now merges its own pull request on a green `CI passed`. That is the
owner's intent; the set of such accounts is the repository's role list, so granting `maintain` is now
also granting self-merge.

Charter: principle 7 (simplicity) - one rule read from the repository, no list to edit by hand.
