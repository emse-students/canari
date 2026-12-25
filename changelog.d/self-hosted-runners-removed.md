### Removed - CI no longer uses the self-hosted test runners (they queued CI for over 3 hours)

Every CI job runs on a GitHub-hosted runner; the router, its queue reader, the box cleanup and their tests are gone, and a new test refuses any job naming a self-hosted test runner ([cicd](docs/wiki/cicd.md#self-hosted-runners-removed-2026-12-24)).
