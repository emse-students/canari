### A lost IndexedDB server during a transaction reopens the store

WebKit's "server lost" error on a request or a commit now drops the cached connection and is typed, like the one at `db.transaction()` ([offline](docs/wiki/frontend/offline-and-weak-network.md#1310-a-connection-the-system-closed-is-reopened-2026-11-30)).
