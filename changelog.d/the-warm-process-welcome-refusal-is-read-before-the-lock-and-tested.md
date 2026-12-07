### Fixed - a background Welcome on a warm phone is refused before the lock, and a test now says so

The background Welcome already read the `warm-process` refusal before the add lock and the KeyPackage fetch; no test held it. One does now, and the backlog entry that still listed it is closed ([the rule](docs/wiki/services/chat-delivery.md)).
