### Fixed - a long ranked Minesweeper game reaches the leaderboard again

The host firewall refuses a request body of more than 1000 values, which silently dropped every game of 250 moves or more; the move log now travels as one compact string, a CI guard keeps every API body under that ceiling, and the poster entries are capped ([request body ceiling](docs/wiki/infrastructure/request-body-ceiling.md)).
