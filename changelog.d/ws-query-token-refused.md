### Removed - the WebSocket `?token=` credential is refused

`/api/ws`, `/api/mail/relay` and `/api/call` open on a single-use ticket or the cookie only; a bare `?token=` is a 401, `socketCredentialsOf` stops reading it and the sockets' nginx error log returns to its default level. Production serves `minClientVersion` 1.12.4 and the owner's standing order of 2026-12-30 ("supprimer tout ce qui est vieux") waives the census ([socket-ticket](docs/wiki/services/socket-ticket.md#the-token-refusal-2026-12-31)).
