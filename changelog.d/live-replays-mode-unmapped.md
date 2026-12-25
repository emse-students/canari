### Changed - the dead `live_replays_mode` column is no longer mapped by core-service

First step of dropping the column: the entity stops naming it so the held drop migration can follow in a later release without breaking the image still serving ([live-replays](docs/wiki/live-replays.md#the-platform-switch-is-removed-2026-12-24)).
