### Changed - CI: a newer push to a pull request cancels the run of its old head

`ci.yml` groups `pull_request` runs by pull request number and cancels the superseded one; runs on `main` and manual runs are never cancelled, since a release reads their verdict ([cicd](docs/wiki/cicd.md#a-pull-request-has-one-ci-run-a-newer-push-replaces-the-old-heads)).
