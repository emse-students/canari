### Fixed - the web message store carries out the operation a closing connection refused

Every `IndexedDbStorage` method now begins through `IdbConnection.transaction()`, so the one operation that met a connection the system had closed is retried on the reopened one instead of being refused ([offline-and-weak-network](docs/wiki/frontend/offline-and-weak-network.md#1310-a-connection-the-system-closed-is-reopened-2026-11-30)).
