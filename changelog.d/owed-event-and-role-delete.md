### Fixed - an event delete and a profile role delete made without a network are kept and sent when it comes back

They were told "could not delete" and lost; they now ride the durable owed-writes queue (idempotent by id, an already-gone target is a settled delete, a server refusal is told by name and the item comes back). See [offline](docs/wiki/offline.md).
