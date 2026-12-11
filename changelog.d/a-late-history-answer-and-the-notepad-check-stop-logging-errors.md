### Fixed - a late history answer and the notepad check on a new device no longer log errors

A third answer to an already-closed history ask is classified `ask-already-closed` at debug instead of a REFUSED error, and a new device asks `GET /api/users/me/notepad-held` (always 200) instead of provoking the designed 410 on `me/notes` ([history addressing](docs/wiki/protocols/history-answer-addressing.md), [legacy shim](docs/wiki/legacy-compatibility.md)).
