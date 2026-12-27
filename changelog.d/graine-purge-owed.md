### Fixed - a community purge that finds no Graine runtime, or whose seed delete fails, is now owed and run at the next session wiring instead of leaving its seeds behind

The community id is kept in a durable per-account record and settled only once the purge ran to its end ([Graine state machine](docs/wiki/protocols/channel-encryption.md)).
