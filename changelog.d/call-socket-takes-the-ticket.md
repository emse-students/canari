### Changed - the call socket takes the single-use ticket too

`/api/call` now redeems a single-use ticket (`sock: "call"`) instead of the account's access token in its URL, so no socket carries a query credential any more; the query token stays as the fallback until the floor covers it ([socket-ticket](docs/wiki/services/socket-ticket.md)).
