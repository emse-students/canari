### Changed - the mail relay socket takes the single-use ticket too

The web mail client now opens `/api/mail/relay` with a ticket good for one upgrade instead of the account's access token in the URL, and falls back to the token only when the mint failed ([socket ticket](docs/wiki/services/socket-ticket.md#the-mail-relay-takes-it-too-2026-12-27)). The call socket is the one left.
