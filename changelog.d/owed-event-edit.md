### Fixed - an event edit saved without a network is kept and sent when it comes back

It was told "could not save" and lost; it now rides the durable owed-writes queue like a post edit (only the changed title, text, dates or kind, with their previous values: an event that changed meanwhile refuses it and the toast names the event). The event create, the association forms and the avatar are still to do ([offline](docs/wiki/offline.md)).
