### Changed - the group names a server still held at rest are nulled (held migration)

Migration `064` nulls `dm_groups.name` for groups only, sparing a DM's key and any key-shaped name, and logs its before and after counts. It shipped one stable after the server that serves no group name, and waits for its approval line ([sealed names, slice D](docs/wiki/protocols/sealed-names.md#slice-d---built-2026-12-07-the-held-migration-that-nulls-the-names-at-rest)).
