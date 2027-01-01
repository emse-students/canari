### Fixed - device-local notices are never relayed to other members, and a frame older than this device's join is no longer a WARN loss

The send-failure, edge-blocked, removal and contact lines carry a `deviceLocal` property and stay out of every history digest, state key, diff and bundle; `mls-core` keeps the first join epoch per group and logs a past-epoch frame sealed before it at INFO ([history-reconciliation](docs/wiki/protocols/history-reconciliation.md#a-device-local-row-is-never-described-pulled-or-relayed-2026-12-31)).
