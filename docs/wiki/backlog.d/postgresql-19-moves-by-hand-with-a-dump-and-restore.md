## P3 - PostgreSQL 19 moves by hand, with a dump and restore, in its own window

target: 1.10.0

**Why it is not a Dependabot merge.** Production's, dev's and the identity provider's data directories
are PostgreSQL 18. A major's on-disk format is not readable by the previous one, and nothing in CI
runs against a real data directory: `Dependency ceiling` refuses `postgres 18 -> 19`
([cicd](../cicd.md), the outage of 2026-09-01). Dependabot's `postgres` and `library/postgres` major
updates are ignored in `.github/dependabot.yml` for that reason; minors and digests keep arriving.

**What the move is, when it is taken.** A dump and restore per estate (or `pg_upgrade`), rehearsed on
dev first, with a rollback to the 18 volume kept until the 19 has served a release; the identity
provider's database is its own window ([authentik](../infrastructure/authentik.md)). Then the pins move
together (production, dev, local, the CI services, the identity provider's compose) and the ignore
is deleted.

**Owed.** The window, chosen by the owner, and the rehearsal on dev.
