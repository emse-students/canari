### Added - the desktop app updates itself from the stable release, once its signing key exists

Desktop builds now create signed update files, a stable publishes the `latest.json` manifest after its installers, and the app downloads a verified update and offers it from the tray ([desktop-app](docs/wiki/desktop-app.md#updates)). Desktop builds fail, naming the missing half, until the updater key pair is set.
