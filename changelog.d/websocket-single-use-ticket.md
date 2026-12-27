### Added - the chat socket can open with a single-use ticket instead of the access token in its URL

`POST /api/auth/socket-ticket` mints a 30-second ticket bound to the account and the device; the gateway redeems it once (Redis), so a URL read from a log opens nothing else. The query token stays as the fallback until the version floor covers it ([socket ticket](docs/wiki/services/socket-ticket.md), [the shim](docs/wiki/legacy-compatibility.md#the-websocket-query-token-2026-12-26-refused-once-the-floor-covers-tickets)).
