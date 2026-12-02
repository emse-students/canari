### Changed - the group panel mutes a member who has no device in the conversation, and labels one still being added

`GET mls/groups/:id/user-members` now answers `deviceState` (`active`, `joining`, `none`) per seat; the panel greys a seat with none ("Aucun appareil actif"), labels one whose Welcome is not opened yet ("En cours d'ajout"), and re-reads when a panel opens. Nothing reaps a seat ([backlog entry](docs/wiki/backlog.d/p2-the-group-panel-lists-22-roster-seats-that-hold-no-device.md)).
