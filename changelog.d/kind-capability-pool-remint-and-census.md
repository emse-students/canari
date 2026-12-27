### Changed - a device renews its one-time key package pool once, and a read-only count measures the served ones

A device whose published one-time key packages predate the conversation-kind capability now purges and re-mints that pool on its next connection, instead of waiting 84 days for it to expire; `tools/key-package-kind-census/` counts the served packages still lacking the type, the measured zero that gates marked groups. No behaviour changes for a user ([design](docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md)).
