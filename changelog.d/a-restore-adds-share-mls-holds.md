### Changed - a new device's restore is no longer paced by one Add per hold of the MLS mutex

The one-device Adds a member device answers a restore with now share holds: up to 16 groups per hold, one checkpoint for every stage, their first requests together, each answer read alone ([backlog entry](docs/wiki/backlog.d/p2-a-new-device-restore-is-paced-by-one-device-adding-it-group-by-group.md), [mls-protocol](docs/wiki/protocols/mls-protocol.md#adds-waiting-for-the-mutex-share-one-hold-2026-11-29)).
