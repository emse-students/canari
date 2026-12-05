### Fixed - `bun run check` no longer runs out of memory at Node's default heap

The type graph grew about 0.5 GB in two weeks (peak between 3.5 and 4 GB against a default limit of about 4.2 GB, so the check aborted on some machines and passed on others); the `check` scripts now pin a 6 GB heap in ONE place, used by the push hook and CI alike, and the hook names a V8 abort as an out-of-memory failure ([cicd](docs/wiki/cicd.md#checks-at-commit-at-push-and-in-ci-only)).
