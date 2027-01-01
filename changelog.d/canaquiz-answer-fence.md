### Fixed - a CanaQuiz answer no longer locks the game row

The answer path took a share lock on the one game row and its foreign key locked it again, so a room's answers queued (p95 16 s at 100 players). A shared advisory fence replaces both (held migration 274 drops the foreign key), and the load tool now tells a socket that never opened from a lost frame ([measurement](docs/wiki/frontend/modules/canaquiz-load-run.md)).
