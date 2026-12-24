### Fixed - a recovery that throws for a group missing on the device is logged, and the sweep goes on

The catch-up sweep swallowed a throw of the re-add recovery without a line; it now leaves a `[SYNC]` warning naming the group ([backlog entry](docs/wiki/backlog.d/browser-storage-and-frontend-hygiene.md)).
