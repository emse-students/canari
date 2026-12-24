### Changed - the retired "voit les commentaires" switch table is dropped

Migration 246 drops `read_grant_readers`, unused since the switch was retired on 2026-12-23, and the account erasure no longer names it. It is a held migration and ships only with the owner's approval line, once no rollback target older than 1.12.2 remains ([profiles and access](docs/wiki/profiles-and-access.md)).
