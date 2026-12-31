### Changed - a named send runs on one database connection, with no gate and no `send_busy`

The send's queries now run on the connection holding its message's lock, so a burst of sends can no longer deadlock the pool, whatever its size, and they take their connections from a pool of their own (a third of `DB_POOL_MAX`), never the main one; the `NamedSendGate`, `NAMED_SEND_QUEUE_TIMEOUT_MS` and the 503 `send_busy` are deleted ([sealed group pictures](docs/wiki/protocols/sealed-group-pictures.md)).
