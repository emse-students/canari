### Fixed - an approval no longer leaves a red run on the pull request

The `pull_request_review` trigger of the arming workflow is removed: every run it raised ended in `startup_failure`. After an approval that came second, put the `ready-to-merge` label on again to re-judge the arming ([cicd](docs/wiki/cicd.md)).
