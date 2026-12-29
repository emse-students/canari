### Added - the server key-package filter and the typed refusal of the conversation-kind marker, both shut

The delivery service can stop serving a key package that lacks the conversation-kind capability (`KEY_PACKAGE_KIND_FILTER`, `false` everywhere), and a marked group's Add skips such a device with a typed reason instead of failing whole; nothing changes until the marker gate opens ([design](docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md)).
