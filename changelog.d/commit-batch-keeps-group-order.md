### Fixed - a batch of Adds no longer overtakes a Remove of its group, nor spends a waiting answer's budget on a rebuild

A batched Add waits behind a commit of its group that asked for the MLS mutex first; answers in hand are resolved before any seat-claim rebuild; a stage left with no record whose clear fails is logged and indexed for settlement ([mls-protocol](docs/wiki/protocols/mls-protocol.md#adds-waiting-for-the-mutex-share-one-hold-2026-11-29)).
