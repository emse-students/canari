### Fixed - a test no longer writes into the tracked tree

`dev-reset-guards.test.sh` wrote a synthetic held migration into `apps/core-service/src/migrations` and could leave it behind when interrupted, so a later `git add -A` committed it. The case now runs against a temporary mirror of the tree and asserts the real migrations folders stay untouched.
