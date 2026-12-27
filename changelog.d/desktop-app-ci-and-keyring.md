### Added - the desktop app is built in CI for Windows, Linux and macOS, unsigned

Every release now builds the NSIS installer, the AppImage and `.deb`, and (best effort) a universal `.dmg`, and attaches them to the GitHub release; nothing waits for that job. The desktop key store was keyring's in-memory mock on Windows and Linux (the MLS key would have been lost at each launch); it now uses the Credential Manager and the Secret Service ([desktop-app](docs/wiki/desktop-app.md)).
