### Fixed - a cold start no longer erases the remembered mail password's Android copy

The mailbox could resume before the device key was unlocked, read "device locked" and erase the native watcher's sealed copy; a state not yet known now leaves it, and the mailbox resumes when the key arrives ([mail-client-transport](docs/wiki/mail-client-transport.md#d6---the-remembered-password-sealed-under-the-device-key)).
