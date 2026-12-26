### Fixed - a read stuck on a dead connection after the app was backgrounded is re-sent at once

A GET left on a pooled connection the OS had killed waited its whole 20 s deadline while other requests answered. In the window after a return to the app, a GET sent before any answer and still headless when a later request to the same origin answers is now aborted and re-sent once (never a POST, never outside that window) ([weak network](docs/wiki/frontend/offline-and-weak-network.md#14-a-read-stuck-on-a-dead-pooled-connection-is-re-sent-on-proof-2026-12-26)).
