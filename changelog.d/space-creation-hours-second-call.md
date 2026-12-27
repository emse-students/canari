### Changed - a new space's opening hours are saved by a second call, so the creation body fits the edge limit

The creation wizard posts the space, then sets its hours on the new column; builds before this change keep working through a bounded legacy field ([the shim](docs/wiki/legacy-compatibility.md#the-first-hours-inside-the-space-creation-2026-12-26-removal-at-the-floor-carrying-the-two-call-creation), [request bodies](docs/wiki/infrastructure/request-body-ceiling.md)).
