### Fixed - an Alumni duplicate's owed top-ups are no longer moved onto an account erased while the call was in flight

The erasure call that names a successor now holds the successor's erasure lock and tells social when the successor is already erased, so the moved rows are closed as an erased account's are ([account-erasure](docs/wiki/account-erasure.md)).
