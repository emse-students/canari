### Changed - the feed's "Suivre" chips draw with the posts, one request fewer per page

`GET /api/posts` now says, on each row, where the reader stands with its author, and the app hands that to the follow chips instead of asking `follow-statuses` one round trip after the posts. On a weak link the chips no longer trail the cards ([audit](docs/wiki/frontend/weak-network-audit-2026-11-10.md)).
