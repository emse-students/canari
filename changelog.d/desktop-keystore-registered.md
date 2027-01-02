### Fixed - the desktop app no longer closes when a PIN is validated

The key store was registered for the phones only, so the Windows app aborted the moment a PIN was confirmed (1.12.5). It is now registered on every platform, and a test keeps it there ([desktop-app](docs/wiki/desktop-app.md)).
