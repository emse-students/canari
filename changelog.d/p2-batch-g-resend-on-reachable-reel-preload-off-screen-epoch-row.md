### Fixed - A ranked win made offline is resent on "server reachable again", and a reel preload no longer starts off screen

The Minesweeper resend now also runs on the connectivity store's reconnect edge, not only on the browser's `online` event and the foreground, and the next reel's preload starts nothing while the app is off screen, see [offline-and-weak-network](docs/wiki/frontend/offline-and-weak-network.md). The rig gains MULTI-11, a read-only epoch-fork row, see [harness findings](docs/wiki/cross-client-harness-findings.md).
