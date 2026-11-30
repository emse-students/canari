## P2 - the web message store retries a transaction refused by a closing connection, at the throw (2026-11-30)

target: 1.8.5

`IndexedDbStorage` (the BROWSER's message store; the apps use SQLite) opens through `IdbConnection` since 2026-11-30, so a connection the system closed is dropped on its `close` event and the next call reopens it ([offline-and-weak-network](../frontend/offline-and-weak-network.md#1310-a-connection-the-system-closed-is-reopened-2026-11-30)). What it does NOT have is the at-the-throw retry the other stores get from `IdbConnection.transaction()`: its 64 call sites take the handle through `ensureDb()` and call `db.transaction()` themselves, several spanning more than one transaction, so a transaction asked between the close-pending flag and the `close` event fails once.

**The work**: move every `ensureDb()` site onto `IdbConnection.transaction()` (one transaction per call: a multi-transaction method asks again for each), then delete `ensureDb()`. The tests: `idbConnection.test.ts`'s close-before-event case, repeated on one read and one write of `IndexedDbStorage`.
