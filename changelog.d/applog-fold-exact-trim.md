### Fixed - the iOS log fold trims a record with holes exactly

A hand-off record whose lines have holes now carries their numbers, so the boot fold stores each line once instead of duplicating the overlap ([wiki](docs/wiki/frontend/mobile.md#the-in-app-log)).
