### Fixed - a foreground Add of one device stores its Welcome in the same transaction as its commit

The Welcome (and its tree, read from the staged base) now travels inside `POST mls/commit`, so the admitted seat is never `pending` with no Welcome queued between the accept and a second request ([the foreground Add](docs/wiki/services/chat-delivery-mls-background-welcome.md#the-foreground-add-rides-the-same-door-1126)).
