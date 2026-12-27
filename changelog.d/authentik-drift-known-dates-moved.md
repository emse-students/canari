### Changed - the dev and test MiConnect drift warnings run to 2027-01-31

The two dated `KNOWN` rows of the daily drift job (test stack on PostgreSQL 16, gate absent) move from 2026-12-31 to 2027-01-31 with the reason written in [the entry](docs/wiki/backlog.d/authentik-and-identity-provider-operations.md): both need work on the live stacks, so the job stays a visible warning instead of going red on a known cause.
