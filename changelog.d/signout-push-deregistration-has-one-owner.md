### Fixed - signing out no longer logs a push deregistration `HTTP 401`

The sign-out sent its own push deregistration with a stale access token; the server already ends the device's push rows with the session, so the client call is gone ([sessions](docs/wiki/sessions.md)).
