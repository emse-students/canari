### Changed - the account erasure tolerates the retired "voit les commentaires" table being absent

The erasure still clears `read_grant_readers` while it exists, but checks the catalogue first and skips it once it is dropped, so the later drop (a held migration, planned apart, shipped only once every stable that can be a rollback target carries this guard, so no earlier than the stable after 1.12.4) can never abort an erasure ([profiles and access](docs/wiki/profiles-and-access.md)).
