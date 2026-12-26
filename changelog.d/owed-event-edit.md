### Fixed - an event edit saved without a network is kept and sent when it comes back

It was told "could not save" and lost; it now rides the durable owed-writes queue like a post edit (latest wins per event, the server's permission checks answer at the reconnect, a refusal names the event). The event create, the association forms and the avatar are still to do ([offline](docs/wiki/offline.md)).
