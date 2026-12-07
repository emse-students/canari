### Added - a poll created in a community with the link down is queued, not refused

The poll is drawn at once as a pending card, sent when the link returns under its own message id (so a retry never makes two polls), kept across an app kill, and a refusal shows the same failed row and Retry as a message ([the rule](docs/wiki/frontend/offline-and-weak-network.md#a-community-poll-created-offline-is-queued-2026-12-07)).
