### Fixed - a link coming back wakes the app once, when an answer proves it

The browser's `online` event ran every reconnect listener against a link still dead, then again 1.4 s later when the probe answered, so pictures and queues spent their wake for nothing. The hint now only owes the reconnect and the first answer emits it once ([the measurement](docs/wiki/frontend/offline-and-weak-network.md)).
