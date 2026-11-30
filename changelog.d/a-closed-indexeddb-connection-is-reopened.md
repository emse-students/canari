### Fixed - after a night in the background on iOS, nothing could be sent until the app was restarted

iOS closes the WebView's IndexedDB connections during a long suspension, and every store kept its dead handle: texts stayed "En attente" and media were refused. Every store now opens through one owner that drops a closed connection and reopens it once ([offline-and-weak-network](docs/wiki/frontend/offline-and-weak-network.md#1310-a-connection-the-system-closed-is-reopened-2026-11-30)).
