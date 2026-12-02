### Changed - the group panel shows a member who holds no active device muted, with "Aucun appareil actif"

`GET mls/groups/:id/user-members` now answers `hasDevice` per seat; the panel greys a seat without one and still lists it and lets it be removed. Nothing reaps a seat: the person may come back ([backlog entry](docs/wiki/backlog.d/p2-the-group-panel-lists-22-roster-seats-that-hold-no-device.md)).
