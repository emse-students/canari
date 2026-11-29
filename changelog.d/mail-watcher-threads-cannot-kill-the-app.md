### Fixed - an error in the Android mail watcher's background threads no longer closes the whole app

Every thread the native mail watcher owns now runs guarded: what it throws is logged at error and the next operation runs, and a step the page waits on (taking the watch over, saving the password, forgetting it) always answers, even when it fails ([transport](docs/wiki/mail-client-transport.md#as-built---lot-4b-the-native-android-watcher)).
