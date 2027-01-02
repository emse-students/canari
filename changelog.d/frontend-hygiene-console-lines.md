### Fixed - the device wipe no longer defers the in-app log's delete, and a signed-out session asks for no message pull

The wipe now aborts the log's running write before deleting it, and the mailbox barrier of a released client pulls nothing ([offline](docs/wiki/frontend/offline-and-weak-network.md#1310-a-connection-the-system-closed-is-reopened-2026-11-30)).
