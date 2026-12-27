### Fixed - the server accepts a foreground Add's Welcome inside its commit (the client sends it from the next stable)

`POST mls/commit` stores the Welcome of the one device it admits in the same transaction, for a person not yet on the roster too, and answers a resubmission of an accepted commit as a duplicate even when its target was revoked since ([the foreground Add](docs/wiki/services/chat-delivery-mls-background-welcome.md#the-foreground-add-rides-the-same-door-1126)).
