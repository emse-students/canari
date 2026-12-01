### Fixed - an Android school-mail notice is taken down once the mail is read, deleted or moved elsewhere

The native mail watch keeps the notices it shows in a durable list and rechecks exactly those, in one request, at the start of every run and at every wake-up the mailbox sends; a notice the reader dismissed or tapped leaves the list by its own event ([mail-client-transport](docs/wiki/mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01)).
