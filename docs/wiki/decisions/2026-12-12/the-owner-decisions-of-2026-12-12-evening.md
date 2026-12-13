# The owner's decisions of 2026-12-12, evening: owner-file pull requests, 1.10.2 as soon as it is ready, parallel agents, four drafts resumed

Charter principles 4 (independence) and 8 (durability), [principes](../../../principes.md). Given together, relayed by the lead.

1. **A pull request touching a file on the owner list of `arm-auto-merge.yml` is merged by the lead**, after an adversarial review and a green CI. The workflow's protection is UNCHANGED: it still never arms such a pull request, so the merge is a hand merge. First case: [#4806](https://github.com/emse-students/canari/pull/4806), see [cicd](../../cicd.md).
2. **`1.10.2` ships "dès que c'est prêt"**: an alpha as soon as the work in flight has merged, the stable as soon as its readings pass, without waiting a week. This supersedes the one-stable-a-week pacing for `1.10.2` only.
3. **The `1.10.2` backlog is worked by parallel agents, in the lead's order** ([plan](../../plan.md)).
4. **The dormant drafts #4701, #4698 and #4629 are resumed** and brought to merge in `1.10.2`.
