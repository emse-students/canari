### Fixed - every API body is now kept under the host firewall's 1000-value ceiling by a CI guard

The host firewall refuses a request body of more than 1000 values with a silent 403. A CI guard in each NestJS app now keeps every body DTO under it and records the existing debts in a baseline that may only shrink. The Minesweeper wire format is the `packedMoves` string of #4661, the poster batching is #4674's, and the legacy `moves` array is measured at info level for its removal ([request body ceiling](docs/wiki/infrastructure/request-body-ceiling.md)).
