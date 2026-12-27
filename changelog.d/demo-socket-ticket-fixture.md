### Fixed - the demo answers the socket ticket mint

The demo build had no fixture for `POST /api/auth/socket-ticket`, so every visual-diff shot logged an unhandled request and failed. See [demo-mode](docs/wiki/frontend/demo-mode.md).
