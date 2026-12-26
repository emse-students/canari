### Fixed - a read stuck on a dead connection after the app was backgrounded is re-sent at once

A GET left on a pooled connection the OS had killed waited its whole 20 s deadline while other requests answered. When a request sent after it to the same origin has got its response head, the stuck GET/HEAD is now aborted and re-sent once (never a POST) ([weak network](docs/wiki/frontend/offline-and-weak-network.md#14-a-read-stuck-on-a-dead-pooled-connection-is-re-sent-on-proof-2026-12-26)).
