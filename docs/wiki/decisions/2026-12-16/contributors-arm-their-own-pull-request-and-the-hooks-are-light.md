# Contributors arm their own pull request with a label, and the local hooks are light for everyone

Owner decisions of 2026-12-16, taken so that people other than the maintainer can contribute (a
colleague with write access had an AI-written visual change and asked how to stop it from being merged
before anyone looked). They touch the charter's principle 5 (community: a newcomer's first push must
work) and principle 7 (simplicity: one behaviour, no switch). Mechanism: [cicd](../../cicd.md#who-arms-a-pull-request-the-maintainer-and-dependabot-by-themselves-everyone-else-by-label-and-a-maintainers-approval-2026-12-16)
and [cicd](../../cicd.md#checks-at-commit-at-push-and-in-ci-only); the path of a change for a
contributor is [CONTRIBUTING](../../../../CONTRIBUTING.md).

1. **Arming (owner, 2026-12-16).** A pull request whose author is neither the repository owner's
   account nor Dependabot is NOT armed automatically. Its AUTHOR triggers the merge, when happy with
   the result, with the `ready-to-merge` label (item 6 adds the maintainer's approval, which is also
   required). The owner's and Dependabot's pull requests stay automatic. A label counts only when put
   by an account with write access, so a triage user arms nothing. The label is a standing yes; the
   approval belongs to one commit.
2. **Before/after screenshots and a demo mode** (owner, 2026-12-16): screenshots will be posted on
   pull requests, and a demo mode will run the interface without Docker or Rust. Another worker builds
   both; the guide says "coming" and gives no command.
3. **Review on demand** (owner, 2026-12-16): the lead (the maintainer's Claude session) reviews a
   contributor's pull request when asked, with a plain French summary of what it changes.
4. **Issues** (owner, 2026-12-16, *"Issues Github, comme des dev classiques"*): three French forms
   (bug, idea, question), no blank issue, security reports sent to a private advisory, never a public
   issue. A contributor picks `good first issue` or `help wanted` and says in a comment that they take it.
5. **Local checks** (owner, 2026-12-16, *"Le minimum, la CI fait le reste"*, then *"Nos machines ne
   sont meme pas obligees de garder les controles complets si c'est inutile"*): ONE light behaviour for
   everyone, no maintainer opt-in and no second mode. The commit formats and lints the staged files;
   the push runs the seconds-long checks and merges nothing; the complete plan is the command
   `local-ci.sh all`, run by hand. `local-ci.sh ready`, the draft/ready weights, the stamps per weight
   are deleted; the denylist requirement is kept ONLY on a machine that holds the private notes folder
   (`../../canari-private-docs`, a fact read locally that only a maintainer has): unset is refused there
   with the exact `none` line, and told, not refused, anywhere else. This supersedes the weights of
   [the push is light on a draft](the-push-is-light-on-a-draft-and-the-machine-caches-and-shares.md).
6. **Approval: "Toujours"** (owner, 2026-12-16). A contributor's pull request always needs a
   maintainer's approval before it merges: the author's `ready-to-merge` label, AND an approval by a
   maintainer other than the author on the CURRENT head commit, AND `CI passed`. The owner's and
   Dependabot's pull requests keep today's behaviour. It is a required STATUS ("Maintainer approval",
   posted by a job of `arm-auto-merge.yml`), not only a condition of the arming, so it holds against a
   person with write access pressing the merge button; a global "1 approval" in the ruleset would block
   the owner's own pull requests. **The arming and the direct merge of an already mergeable pull request
   (the App bypasses the ruleset) read the same verdict**, judged once by the first step of the arming
   job from the reviews themselves (never from the status, which a writer could post), failing closed on
   an unreadable answer; approval-then-label arms (a review raises no run since 2026-12-17: `pull_request_review` always ended in `startup_failure`, so after label-then-approval the label is put on again), and a push after the approval withdraws it. A DISMISSED approval or a requested change raises no run, so it does not disarm: the maintainer takes the label off (which disarms and posts `pending`). A maintainer who pushed to the branch is not its
   approver. Write access is a trust the maintainers grant one person at a time; the status guards
   against an accident, not against somebody they trusted. "Maintainer" is read from the repository role (`admin` or
   `maintain`), not from a list of logins, so the yearly handover is a settings change.
7. **Audience** (owner, 2026-12-16): students first, open to everybody. CONTRIBUTING is in French
   and covers the fork path; a fork's CI waits for a maintainer's go, as today.
8. **Code of conduct** (owner, 2026-12-16): yes, half a page, in French, the contact being the
   association's public bureau address already published in the repository and the app.
9. **The unused `.pre-commit-config.yaml` is deleted**: nothing reads it (the hooks are the tracked
   `.husky/` scripts).
