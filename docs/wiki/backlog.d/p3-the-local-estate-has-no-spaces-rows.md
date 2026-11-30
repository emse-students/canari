## P3 - the local database has no `spaces` rows: only migration 071 seeded them, and a later CHECK refuses its seed

target: 1.9.0

The local replay of the migration files ([development](../development.md#the-local-database-replays-the-migration-files-2026-11-30)) runs over the FINAL schema, so 071's `INSERT INTO spaces` (ten rows, `FSSS` among them) is refused by the CHECK migration 187 narrowed, and `spaces` stays empty locally (measured 2026-11-30). Everything that reaches a reader through a space (an association's audience, a live's announcement) sees nobody on a local stack until `tools/dev-seed` runs. Owed: seed the current set of space pairs where the local bring-up can state it (the entities' own constants, not a copy of 071), and read the audience of a post locally.
