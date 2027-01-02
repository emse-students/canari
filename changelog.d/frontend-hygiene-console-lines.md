### Fixed - the device wipe no longer defers the in-app log's delete, and a signed-out session asks for no message pull

A connection's close now waits for its running writes, and the mailbox barrier of a released client pulls nothing ([offline](docs/wiki/frontend/offline-and-weak-network.md#1310-a-connection-the-system-closed-is-reopened-2026-11-30)).
