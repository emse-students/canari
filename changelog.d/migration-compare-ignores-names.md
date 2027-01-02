### Changed - the live-schema comparison names only real drift

`migration-baseline compare` no longer reports a constraint or index that differs only in its generated name, or a default spelled two ways. The first read of both estates still finds real differences, [listed here](docs/wiki/infrastructure/migration-baseline.md#proof-2-read-2027-01-02-both-estates-differ-from-the-baselines-in-substance).
