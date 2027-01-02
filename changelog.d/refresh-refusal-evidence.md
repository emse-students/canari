### Added - a refused refresh and a socket ticket now say what is needed to explain them

The server's refusal of a session that is gone names the account, the token's age and its newest sessions;
a signed-in browser arriving with no cookie is a warning; the app logs each ticket round trip
([sessions](docs/wiki/sessions.md#rotation-replay-and-the-race), [socket-ticket](docs/wiki/services/socket-ticket.md)).
