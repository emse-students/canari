### Changed - a named send runs on one database connection, with no gate and no `send_busy`

The send's queries now run on the connection holding its message's lock, so a burst of sends can no longer take the pool whole, whatever its size; the `NamedSendGate`, `NAMED_SEND_QUEUE_TIMEOUT_MS` and the 503 `send_busy` are deleted ([sealed group pictures](docs/wiki/protocols/sealed-group-pictures.md)).
