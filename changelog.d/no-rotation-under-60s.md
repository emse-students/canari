### Fixed - a browser killed right after a token rotation is no longer signed out

A refresh presenting the current token no longer rotates it when the last rotation is under 60 s old (the same token is answered), so an unclean kill cannot leave a client two generations behind. A reuse of an older rotated-out token is still a replay ([sessions](docs/wiki/sessions.md#rotation-replay-and-the-race)).
