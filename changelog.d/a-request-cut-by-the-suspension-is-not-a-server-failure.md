### Fixed - work the Android suspension cut was logged as the server being unreachable

A request in flight when the app left the screen failed in transport and was reported as `server unreachable`, `UNDRAINED`, `got no answer` in one log. It is now told apart by a suspension epoch captured at the request's start, thrown as a typed `SuspendedRequestError` (still "no answer" for every retry), never fed to the connectivity store, and said once ([offline-and-weak-network](docs/wiki/frontend/offline-and-weak-network.md#a-request-the-suspension-cut-is-not-a-server-failure)).
