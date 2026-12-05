## P2 - the web message store retries the one operation a closing connection refused (2026-11-30)

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

`IndexedDbStorage` (the BROWSER's message store; the apps use SQLite) opens through `IdbConnection` since 2026-11-30, and every one of its `db.transaction()` calls goes through `IdbConnection.begin()`, which classifies a closing connection AT THE THROW and drops the cache ([offline-and-weak-network](../frontend/offline-and-weak-network.md#1310-a-connection-the-system-closed-is-reopened-2026-11-30)). So a connection the system closed costs ONE refused operation - the one that met the dead handle - and the next call reopens, whether or not the `close` event ever arrives (an iOS home-screen web app may never deliver it). Before `begin()` every call failed until that event, which is the 1.8.3 iPhone symptom on the web.

What is left is that one operation: it is refused (`IdbConnectionClosedError`, reason `closed`) rather than retried, because the store's 64 methods take the handle through `ensureDb()` and several span more than one transaction, so a retry cannot be added at the throw without re-running work that already committed.

**The work**: move each method onto `IdbConnection.transaction()`, one transaction per call (a multi-transaction method asks again for each), so the refused transaction is reopened once like every other store's; then delete `ensureDb()`. The tests: `idbConnection.test.ts`'s close-before-event case, repeated on one read and one write of `IndexedDbStorage`.
