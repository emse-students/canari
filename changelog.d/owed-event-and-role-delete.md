### Fixed - an event delete and a profile role delete made without a network are kept and sent when it comes back

They were told "could not delete" and lost; they now ride the durable owed-writes queue (idempotent by id, a server refusal is told by name). A delete replayed later names the event as it was confirmed and a marker the server issued: the server refuses it (409) if the event, its registrations or its sessions changed meanwhile, so nothing made in between is destroyed. See [offline](docs/wiki/offline.md).
