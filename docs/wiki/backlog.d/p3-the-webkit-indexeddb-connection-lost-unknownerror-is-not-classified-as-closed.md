## P3 - WebKit's `UnknownError` "Connection to Indexed Database server lost" is not classified as a closed connection (review of #4488, 2026-12-06)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

`IdbConnection` classifies a closed connection at the throw from the DOMException NAME `InvalidStateError` (`isClosedConnectionThrow`). WebKit has a second shape for a database process that died under a page: an `UnknownError` whose message is "Connection to Indexed Database server lost. Refer to the Safari Web Inspector for more information", raised by `db.transaction()` or by a request. It is NOT classified, so it is neither dropped from the cache nor retried: every later call meets the same dead handle until a cold start.

**It was never seen in a log of ours.** The 1.8.3 iPhone log showed only `InvalidStateError`. So nothing here is confirmed, and the name must not be widened to `UnknownError` on a guess (it also covers unrelated storage failures). What would show it: an `IdbConnectionClosedError`-less failure line from an `IndexedDbStorage` method, on iOS Safari or an iOS home-screen web app, whose cause is an `UnknownError` DOMException, in the in-app log after a long suspension. A reading on the bench iPhone in the web app (background overnight, then a send) would catch it; until one does, nothing changes.
