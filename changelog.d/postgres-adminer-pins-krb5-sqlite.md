### Security - postgres and adminer move to the builds of 2026-12-16

Canari's `postgres:18-alpine` (still PostgreSQL 18.7) carries the fixed krb5; adminer's new build does not carry the sqlite fix yet, so that advisory is allowlisted with its reason ([cicd](docs/wiki/cicd.md#checks-at-commit-at-push-and-in-ci-only)).
