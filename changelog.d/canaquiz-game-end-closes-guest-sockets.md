### Fixed - a finished CanaQuiz game frees its guest sockets

The gateway now closes every guest socket of a game, with a normal 1000 close, after its `game.finished` frame (queued when the guest's queue had room; a full queue is logged and the client reads its state on the close), instead of leaving each to the heartbeat, so a game's guests no longer hold places in the guest pool ([canaquiz](docs/wiki/frontend/modules/canaquiz.md)).
