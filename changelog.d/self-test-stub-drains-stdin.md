### Fixed - a deploy self-test no longer fails when its stub exits before the writer

The `deploy-replace` self-test piped a dump into a stub that never read it, so under `pipefail` the writer could take SIGPIPE and fail the run at random; the stub now drains its input ([cicd](docs/wiki/cicd.md)).
