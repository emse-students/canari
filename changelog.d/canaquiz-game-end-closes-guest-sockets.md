### Fixed - a finished CanaQuiz game frees its guest sockets

The gateway now closes every guest socket of a game when its `game.finished` frame goes out, instead of leaving each to the heartbeat, so a game's guests no longer hold places in the guest pool ([canaquiz](docs/wiki/frontend/modules/canaquiz.md)).
