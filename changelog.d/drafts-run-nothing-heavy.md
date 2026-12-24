### Changed - a draft pull request no longer runs the suite

A draft skips every CI job (its `CI passed` is red on purpose, so it can never be armed) and `gh pr ready` starts the one full run on the head; the queue was over three hours with fifteen mostly-draft pull requests ([cicd](docs/wiki/cicd.md#a-draft-pull-request-runs-nothing-heavy-ready_for_review-starts-the-one-full-run-2026-12-24)).
