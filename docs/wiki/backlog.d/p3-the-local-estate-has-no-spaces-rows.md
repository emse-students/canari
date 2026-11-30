## P3 - the local database has no `spaces` rows: only migration 071 seeded them, and a later CHECK refuses its seed

target: 1.9.0

The local replay of the schema-only migration files ([development](../development.md#the-local-database-replays-the-schema-only-migration-files-2026-11-30)) replays only schema files, so 071's `INSERT INTO spaces` (ten rows) is a SKIPPED data file now (and its `FSSS` rows would be refused by the CHECK 187 narrowed), so `spaces` stays empty locally (measured 2026-11-30). Everything that reaches a reader through a space (an association's audience, a live's announcement) sees nobody on a local stack until `tools/dev-seed` runs. Owed: seed the current set of space pairs where the local bring-up can state it (the entities' own constants, not a copy of 071), and read the audience of a post locally.
