### Fixed - Android: a new school mail is notified while the app is in the background

A mail watch left running in the backgrounded page hung on its delta until the app came back. With
the password remembered the native watcher now owns the watch at all times, and without it the page
watches only on screen and says so ([mail-client-transport](docs/wiki/mail-client-transport.md#android-the-sealed-copy-decides-who-watches-184-alpha6)).
