### Removed - the shims the `1.8.3` client floor retires

`minClientVersion` reads `1.8.3` on both estates (2026-11-29): the `admin-queues-1` capability gate, the restore options' `originsDigest` and four floor-only entries are gone, while every entry that also waits on a silence, a date or rows at rest stays ([legacy-compatibility](docs/wiki/legacy-compatibility.md#entries-183-retires-the-floor-raise-of-both-estates-2026-11-29)).
