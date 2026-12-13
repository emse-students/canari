### Fixed - Local: the stack's `spaces` table is seeded with every formation x campus pair

The local replay skips data files, so `spaces` stayed empty and nothing reached a reader through a space. `local-stack-up` now seeds the pairs from the entity's own constants, see [development](docs/wiki/development.md#the-local-database-replays-the-schema-only-migration-files-2026-11-30).
