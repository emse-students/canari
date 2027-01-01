### Changed - the restore's history replay waits for its own conversation, not the whole mailbox

A walk with a new row used to wait for every other conversation's frames to be applied; it now waits for its group's own sessions, a listing of the mailbox on this link and its group's queue, and keeps the two refusals against a hang ([page](docs/wiki/frontend/restore-replay-group-barrier.md)).
