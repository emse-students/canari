### Fixed - a fresh database now has the schema production and dev have

A database built from the migrations lacked 21 foreign keys, 11 checks and several column types, and carried 35 duplicate indexes; new guarded migrations repair it and change nothing on the existing estates, and an old backup table of account profiles is dropped ([migration-baseline](docs/wiki/infrastructure/migration-baseline.md#proof-2-read-2027-01-02-and-the-repair-migrations)).
