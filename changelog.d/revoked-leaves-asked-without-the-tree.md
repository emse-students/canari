### Changed - the revoked-device check of a key group no longer uploads the whole tree

`GET /api/mls/groups/:groupId/revoked-leaves` answers the group's device keys and the revoked ones among them; the app intersects it with its tree and posts only the leaves no device row covers - usually none - instead of posting tens of kB of leaf identities per community at every cold start ([audit](docs/wiki/frontend/weak-network-audit-2026-11-10.md), [legacy-compatibility](docs/wiki/legacy-compatibility.md)).
