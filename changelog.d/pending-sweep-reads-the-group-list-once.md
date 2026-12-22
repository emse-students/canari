### Fixed - the invitation sweep reads the server's group list once, not once per absent group

A device holding few of its groups read the whole `users/:id/groups` list again for each absent group in one pass (about 6 reads per client a day, the heaviest answer of the delivery service). One reader per pass now asks once ([group lifecycle](docs/wiki/frontend/modules/chat-group-lifecycle.md)).
