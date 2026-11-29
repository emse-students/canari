### Fixed - a return queued before a sign-out no longer runs against the next session

A return still waiting in the screen sequence when its session ended now stops before its first step instead of preparing the next session's connection ([offline-and-weak-network](docs/wiki/frontend/offline-and-weak-network.md#the-pause-follows-the-screen-not-the-visibility-api-184-alpha1-2026-11-29)).
