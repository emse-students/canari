### Changed - the account erasure forgets the dropped `read_grant_readers` table

Social-service's account erasure no longer carries the two existence-guarded statements for the table migration 253 dropped, nor the `ifTable` mechanism they were the only users of ([audiences-and-read-grants](docs/wiki/audiences-and-read-grants.md)).
