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
for every push to a ready pull request). It is made DURABLE by a CHECK RUN the approval step creates with the
App's token, named `Branch lineage`, on the head the event carries (its summary is): `v1;m=<1|0>;p=<pushers>`. A push extends its parent's marker
(the event's `before`): `m` stays 1 only if the sender is a maintainer by role AND the parent was `m=1`;
a parent without a marker, an unreadable one or a sender whose role cannot be read gives `m=0`. A maintainer's
own `opened`, `reopened` or `ready_for_review` VOUCHES for the head as it stands (their gesture, as when they
open any pull request). A maintainer author is exempt only when the head's marker, made by the App, says
`m=1`; otherwise `lineage_lost` is handed to the arming step, which DISARMS what was armed and sends the pull
request down the contributor path (label AND another maintainer's approval, or the maintainer taking it out of
draft and back, which vouches again).

**Why a check run made by the App**: a check run cannot be deleted or edited by a user, and only check runs
whose `app.slug` is the App's (read from the minted token, `app-slug`, not written in the file) are read. The App
has `checks: write` (measured with `GET /apps/<slug>`) and no `statuses` permission, which is why the marker is
a check run. The token asks for `checks: write` only and is used for the marker alone. The absence of a proof is
the safe state. Chain breaks fail closed: two pushes in the seconds one run takes can leave the middle head
unmarked (GitHub keeps only the newest pending run), after which the pull request is not exempt until a
maintainer vouches again. A pull request that existed before this rule has no marker and needs one vouch.

**What stays stated**: a maintainer's `ready_for_review` vouches for the head as it stands (including pushes made
during draft, whose runs are skipped); an existing pull request has no marker and needs one vouch after this
merges. A verified signature on every commit of an exempt pull request is NOT required: it would force every
maintainer and agent to sign, and is the owner's policy call.

**Availability coupling**: the marker is written and read with an App token, so a failed mint of that token
(the App uninstalled, its key expired) blocks `Maintainer approval` on EVERY pull request, Dependabot's included.
Fail closed is kept on purpose: an unreadable lineage never becomes an exemption.

**The App key lives in one environment (hardening)**: the two secrets `AUTOMERGE_APP_CLIENT_ID` and
`AUTOMERGE_APP_PRIVATE_KEY` are held by the `automerge-app` environment, whose deployment policy admits only
`main`, the `release/v*` branches and the `v*` tags. **The property holds only together with two rulesets**
that restrict who may create those refs: an environment policy matches names, so the names must be ones that only
admins and the App may create. Every job that mints the token (`arm`; `bump`, `land`, `notes`, `web-hashes`; `arming-bypass`,
`cargo-lock-refresh`) declares `environment: automerge-app`, and `app-token-environment.test.mjs` fails when a
job that uses `create-github-app-token` does not. Triggers: the `pull_request_target` and `schedule` events run
on `main`, a `release` event on its tag, a `workflow_dispatch` on the branch chosen (so only from `main` or a
release branch). A job with an environment records a deployment per run; that is the accepted cost of the policy
being enforced by GitHub itself. The existing ruleset (22152902) covers the default branch only, and tag
protection is not configured, hence the two rulesets.

**The two rulesets are asserted, not only described**: the scheduled `arming-bypass` job runs
`.github/scripts/release-ref-rulesets.sh` with the App token. It fails with an `::error::` naming what is missing when
no active ruleset covers `refs/heads/release/v*` (branch) or `refs/tags/v*` (tag) with creation, update and
deletion all restricted, or when a ruleset lists a bypass actor beyond the admin role and the App. **It fails whenever they are
missing, which is the reminder.** If the token cannot see `bypass_actors`, that half is
reported as not checked with a warning and the rule half still decides.

**Done 2026-12-19, by the lead on the owner's word**: ruleset 29979682 ("release refs", branch, `refs/heads/release/v*`)
and ruleset 29979683 ("release tags", tag, `refs/tags/v*`), each restricting creation, update and deletion, with the admin
role and the arming App as the only bypass actors; and the `automerge-app` environment, with custom deployment policies
branch `main`, branch `release/v*`, tag `v*`. The morning `arming-bypass` check asserts all of it. The environment half
needs the App's "Environments: read" permission: without it the check logs a warning naming that permission and skips
that half (the job does not request the permission itself, since a mint asking for one the App lacks would fail the job).
The App id used for the bypass comparison is a default in the script (an installation token cannot call `GET /app`).

Owner steps still to do, in this order:

a. Add `AUTOMERGE_APP_CLIENT_ID` and `AUTOMERGE_APP_PRIVATE_KEY` to the `automerge-app` environment. The PEM is not
   held anywhere readable: generate a new private key in the App's settings, or paste the existing one.
b. Merge this pull request. Before the merge, main's workflows read only the repository secrets.
c. THEN delete the two repository-level copies of the secrets: deleting them first breaks arming and releases.
d. Verify: a `workflow_dispatch` from a feature branch is refused at the environment; a write-role account cannot
   push `release/probe` or a tag `vprobe`.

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
