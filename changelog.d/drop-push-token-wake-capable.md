### Changed - the legacy `push_token.wakeCapable` column is dropped

No server reads or writes the wake boolean since `1.12.4`; a held migration drops it, and no server older than `1.12.4` may serve after it ([legacy-compatibility](docs/wiki/legacy-compatibility.md)).
