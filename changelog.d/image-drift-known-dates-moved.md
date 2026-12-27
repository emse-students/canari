### Changed - the `miconnect-test` drift rows move to 2027-01-31

Both rows (PostgreSQL 16 and the absent gate) are excused until 2027-01-31 instead of 2026-12-31: fixing them needs a data migration of the test stack and an owner-held deploy-script change, written in the file ([backlog](docs/wiki/backlog.d/authentik-and-identity-provider-operations.md)).
