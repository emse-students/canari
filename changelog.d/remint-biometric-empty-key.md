### Fixed - the legacy prekey remint now runs on Android and iOS

The one-time prekey remint refused to run when the device key was empty, which is always the case with biometric unlock, so native devices kept their legacy pool and logged a warning every connection. See [key-package-pool-remint](docs/wiki/protocols/key-package-pool-remint.md).
