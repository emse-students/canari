### Fixed - a long poster-map write and every API body now stay under the host firewall's 1000-value ceiling

The host firewall refuses a request body of more than 1000 values with a silent 403. A CI guard in each NestJS app now keeps every body DTO under it, the poster entries are capped and written in batches, and the legacy Minesweeper `moves` array is measured at info level for its removal ([request body ceiling](docs/wiki/infrastructure/request-body-ceiling.md)).
