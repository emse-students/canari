### Changed - the revoked-device check of a key group no longer uploads the whole tree

`GET /api/mls/groups/:groupId/revoked-leaves` answers the revoked devices among a group's members and the app intersects it with its own tree, instead of posting tens of kB of leaf identities per community at every cold start; an older server still gets the `POST` ([audit](docs/wiki/frontend/weak-network-audit-2026-11-10.md), [legacy-compatibility](docs/wiki/legacy-compatibility.md)).
